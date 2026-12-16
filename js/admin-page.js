// Admin console (super_admin only): onboard doctors.
// Flow per doctor: fix profile + PMDC number → attach a clinic (fee, slot length)
// → set weekly hours → tick "PMDC checked" → Verify & list.
// Every save goes through the API, which validates again and audit-logs it.

import { authed, getReference, session } from './api.js';
import { $, clear, formatFee, h, setupMobileMenu, toast, watchConnectivity } from './dom.js';
import { parsePkPhone } from './phone.js';
import { staffSignIn } from './staff-auth.js';

setupMobileMenu();
watchConnectivity();
const root = $('#adminRoot');
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Pakistan week starts Monday
let ref = { sectors: [], hospitals: [], specialties: [] };
let listState = { q: '', status: 'unlisted', page: 1 };

// ───────────────────────────────────────────── small form helpers ──
const field = (label, input, hint) => h('label', { class: 'form-group' }, h('span', {}, label), input, hint ? h('small', { class: 'field-hint' }, hint) : null);
const input = (attrs) => h('input', { maxlength: 200, ...attrs });
const select = (options, value, attrs = {}) => {
  const el = h('select', attrs, options.map(([v, label]) => h('option', { value: v }, label)));
  el.value = value ?? '';
  return el;
};
const sectorOptions = () => ref.sectors.map((s) => [s.code, s.name]);
const hospitalOptions = () => [['', 'Not in a hospital'], ...ref.hospitals.map((x) => [x.slug, `${x.name} (${x.sector ?? ''})`])];

async function save(btn, fn, okMsg) {
  btn.disabled = true;
  try {
    await fn();
    toast(okMsg, 'success');
    return true;
  } catch (err) {
    const detail = err.fields?.length ? ` (${err.fields.map((f) => `${f.path}: ${f.message}`).join('; ')})` : '';
    toast(err.message + detail, 'error');
    return false;
  } finally {
    btn.disabled = false;
  }
}

// ──────────────────────────────────────────────────── doctor list ──
async function showList() {
  const user = session.user();
  const q = input({ type: 'search', placeholder: 'Name or PMDC number', value: listState.q });
  const status = select([['unlisted', 'Not listed yet'], ['listed', 'Listed (public)'], ['all', 'All doctors']], listState.status);
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  clear(root,
    h('div', { class: 'account-bar' }, h('span', {}, `${user.fullName} · platform admin`),
      h('button', { type: 'button', class: 'btn-link', onclick: async () => { await session.logout(); start(); } }, 'Sign out')),
    h('form', { class: 'admin-toolbar', onsubmit: (e) => { e.preventDefault(); listState = { q: q.value.trim(), status: status.value, page: 1 }; showList(); } },
      q, status, h('button', { type: 'submit', class: 'btn-outline' }, 'Search'),
      h('button', { type: 'button', class: 'btn-primary', onclick: () => showNewDoctor() }, '+ New doctor')),
    body);
  status.addEventListener('change', () => { listState = { q: q.value.trim(), status: status.value, page: 1 }; showList(); });

  try {
    const qs = new URLSearchParams({ status: listState.status, page: String(listState.page), ...(listState.q ? { q: listState.q } : {}) });
    const res = await authed.get(`/v1/manage/doctors?${qs}`);
    if (!res.doctors.length) { clear(body, h('p', { class: 'muted' }, 'No doctors match.')); return; }
    clear(body,
      h('p', { class: 'muted' }, `${res.total} doctor${res.total === 1 ? '' : 's'}`),
      h('div', { class: 'admin-table-wrap' }, h('table', { class: 'admin-table' },
        h('thead', {}, h('tr', {}, ['Doctor', 'Specialty', 'PMDC no.', 'Clinics / hours', 'Status', ''].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, res.doctors.map((d) => {
          const bookable = d.isListed && d.activePractices > 0 && d.hourRanges > 0;
          return h('tr', {},
            h('td', {}, d.fullName, d.legacySource ? h('small', { class: 'muted' }, ` · imported from ${d.legacySource}`) : null),
            h('td', {}, d.specialtyName),
            h('td', {}, d.pmdcNumber || h('span', { class: 'warn' }, 'missing')),
            h('td', {}, `${d.activePractices} clinic${d.activePractices === 1 ? '' : 's'} · `,
              d.hourRanges ? `${d.hourRanges} time range${d.hourRanges === 1 ? '' : 's'}` : h('span', { class: 'warn' }, 'no hours')),
            h('td', {}, h('span', { class: `status-badge ${bookable ? 'status-confirmed' : d.isListed ? 'status-pending' : ''}` },
              bookable ? 'Live & bookable' : d.isListed ? 'Listed, no slots' : 'Not listed')),
            h('td', {}, h('button', { type: 'button', class: 'btn-outline', onclick: () => showDoctor(d.id) }, 'Open')));
        })))),
      h('div', { class: 'admin-pager' },
        listState.page > 1 ? h('button', { type: 'button', class: 'btn-link', onclick: () => { listState.page -= 1; showList(); } }, '← Previous') : null,
        listState.page * 50 < res.total ? h('button', { type: 'button', class: 'btn-link', onclick: () => { listState.page += 1; showList(); } }, 'Next →') : null));
  } catch (err) {
    clear(body, h('div', { class: 'error-box' }, err.message));
  }
}

// ───────────────────────────────────────────────── doctor profile form ──
function profileForm(d, onSaved) {
  const f = {
    fullName: input({ value: d?.fullName ?? '', required: true, maxlength: 120, placeholder: 'Dr. Full Name' }),
    gender: select([['female', 'Female'], ['male', 'Male']], d?.gender ?? 'female'),
    specialty: select(ref.specialties.map((s) => [s.slug, s.name]), d?.specialty ?? 'general-physician'),
    pmdcNumber: input({ value: d?.pmdcNumber ?? '', maxlength: 20, placeholder: 'e.g. 12345-P' }),
    qualifications: input({ value: d?.qualifications ?? '', placeholder: 'MBBS, FCPS (Gynae)' }),
    experienceYears: input({ type: 'number', min: 0, max: 70, value: d?.experienceYears ?? '' }),
    about: h('textarea', { rows: 4, maxlength: 2000, placeholder: 'Short bio patients will read (plain text)' }),
  };
  f.about.value = d?.about ?? '';
  const btn = h('button', { type: 'submit', class: 'btn-primary' }, d ? 'Save profile' : 'Create doctor');
  return h('form', {
    class: 'admin-card',
    onsubmit: async (e) => {
      e.preventDefault();
      const body = {
        fullName: f.fullName.value.trim(), gender: f.gender.value, specialty: f.specialty.value,
        qualifications: f.qualifications.value.trim() || (d ? null : undefined),
        experienceYears: f.experienceYears.value === '' ? (d ? null : undefined) : Number(f.experienceYears.value),
        about: f.about.value.trim() || (d ? null : undefined),
        pmdcNumber: f.pmdcNumber.value.trim() || (d ? null : undefined),
      };
      let created;
      const ok = await save(btn, async () => {
        if (d) await authed.patch(`/v1/manage/doctors/${d.id}`, body);
        else created = await authed.post('/v1/manage/doctors', body);
      }, d ? 'Profile saved' : 'Doctor created');
      if (ok) onSaved(created?.id ?? d.id);
    },
  },
  h('h3', {}, 'Profile'),
  h('div', { class: 'form-grid' },
    field('Full name', f.fullName), field('Gender', f.gender), field('Specialty', f.specialty),
    field('PMDC registration no.', f.pmdcNumber, h('span', {}, 'Check it on the ', h('a', { href: 'https://pmdc.pk/', target: '_blank', rel: 'noopener' }, 'PMDC register'), ' (search by number or name).')),
    field('Qualifications', f.qualifications), field('Experience (years)', f.experienceYears)),
  field('About', f.about), btn);
}

function showNewDoctor() {
  clear(root,
    h('button', { type: 'button', class: 'btn-link', onclick: showList }, '← All doctors'),
    h('h2', {}, 'New doctor'),
    profileForm(null, (id) => showDoctor(id)));
}

// ─────────────────────────────────────────────── doctor detail page ──
async function showDoctor(id, { focusNewest = false } = {}) {
  clear(root, h('p', { class: 'muted' }, 'Loading…'));
  let d;
  try { d = await authed.get(`/v1/manage/doctors/${id}`); } catch (err) { clear(root, h('div', { class: 'error-box' }, err.message)); return; }

  const activeWithHours = d.practices.filter((p) => p.isActive && p.hours.length);
  const checklist = [
    [Boolean(d.pmdcNumber), 'PMDC number entered'],
    [d.practices.some((p) => p.isActive), 'Attached to at least one clinic'],
    [activeWithHours.length > 0, 'Weekly hours set (needed for bookable slots)'],
    [d.isListed, 'Verified & listed on the public site'],
  ];

  const confirmBox = h('input', { type: 'checkbox' });
  const verifyBtn = h('button', { type: 'button', class: 'btn-primary', disabled: true }, 'Verify & list');
  confirmBox.addEventListener('change', () => { verifyBtn.disabled = !confirmBox.checked || !d.pmdcNumber; });
  verifyBtn.addEventListener('click', async () => {
    if (await save(verifyBtn, () => authed.post(`/v1/manage/doctors/${d.id}/verify`, { listed: true }), 'Doctor is now listed. Public pages refresh in about 2 minutes.')) showDoctor(d.id);
  });
  const unlistBtn = h('button', { type: 'button', class: 'btn-outline btn-danger' }, 'Unlist');
  unlistBtn.addEventListener('click', async () => {
    if (!confirm(`Remove ${d.fullName} from the public site? Existing bookings stay.`)) return;
    if (await save(unlistBtn, () => authed.post(`/v1/manage/doctors/${d.id}/unlist`, {}), 'Doctor unlisted')) showDoctor(d.id);
  });

  clear(root,
    h('button', { type: 'button', class: 'btn-link', onclick: showList }, '← All doctors'),
    h('h2', {}, d.fullName),
    h('section', { class: 'admin-card' },
      h('h3', {}, 'Go-live checklist'),
      h('ul', { class: 'checklist' }, checklist.map(([ok, text]) => h('li', { class: ok ? 'done' : '' }, ok ? '✅ ' : '⬜ ', text))),
      d.isListed
        ? h('div', { class: 'admin-actions' }, h('span', {}, `Listed since ${new Date(d.verifiedAt).toLocaleDateString('en-PK')}.`), unlistBtn)
        : h('div', { class: 'admin-actions' },
          h('label', { class: 'checkbox-label' }, confirmBox,
            ` I checked PMDC number ${d.pmdcNumber || '(missing)'} on the PMDC register and it matches this doctor's name and qualifications.`),
          verifyBtn,
          !activeWithHours.length ? h('p', { class: 'warn' }, 'You can list now, but patients will see "no free slots" until a clinic has weekly hours.') : null)),
    profileForm(d, () => showDoctor(d.id)),
    h('section', { class: 'admin-card' },
      h('h3', {}, 'Clinics & hours'),
      d.practices.length ? null : h('p', { class: 'muted' }, 'Not attached to any clinic yet.'),
      d.practices.map((p) => practiceCard(d, p)),
      addPracticeForm(d)));

  if (focusNewest && d.practices.length) {
    const card = document.getElementById(`practice-${d.practices[d.practices.length - 1].id}`);
    card?.classList.add('just-added');
    card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// ───────────────────────────────────────────────────── practice card ──
function practiceCard(d, p) {
  const fee = input({ type: 'number', min: 0, max: 100000, step: 100, value: p.feePkr });
  const slot = select([10, 15, 20, 30, 45, 60].map((m) => [String(m), `${m} min`]), String(p.slotMinutes));
  const auto = h('input', { type: 'checkbox', checked: p.autoConfirm });
  const active = h('input', { type: 'checkbox', checked: p.isActive });
  const saveP = h('button', { type: 'button', class: 'btn-outline' }, 'Save clinic settings');
  saveP.addEventListener('click', () => save(saveP, () => authed.patch(`/v1/manage/practices/${p.id}`, {
    feePkr: Number(fee.value), slotMinutes: Number(slot.value), autoConfirm: auto.checked, isActive: active.checked,
  }), 'Saved').then((ok) => ok && showDoctor(d.id)));

  return h('div', { class: `practice-admin ${p.isActive ? '' : 'inactive'}`, id: `practice-${p.id}` },
    h('h4', {}, p.clinic.name, h('span', { class: 'muted' }, ` · ${p.clinic.sector}`)),
    clinicEditor(p.clinic, () => showDoctor(d.id)),
    h('div', { class: 'form-grid' },
      field('Fee (PKR)', fee, formatFee(p.feePkr)), field('Slot length', slot),
      h('label', { class: 'checkbox-label' }, auto, ' Confirm bookings automatically (no receptionist step)'),
      h('label', { class: 'checkbox-label' }, active, ' Active (bookable at this clinic)')),
    saveP,
    hoursEditor(p, () => showDoctor(d.id)));
}

function clinicEditor(c, onSaved) {
  const name = input({ value: c.name, maxlength: 150 });
  const sector = select(sectorOptions(), c.sector);
  const hospital = select(hospitalOptions(), c.hospital ?? '');
  const address = input({ value: c.address, maxlength: 300 });
  const phone = input({ type: 'tel', value: c.phone ? parsePkPhone(c.phone)?.display ?? c.phone : '', placeholder: '051 1234567 or 0300 1234567' });
  const btn = h('button', { type: 'submit', class: 'btn-outline' }, 'Save clinic details');
  return h('details', { class: 'clinic-edit' },
    h('summary', {}, `📍 ${c.address}${c.phone ? ` · 📞 ${parsePkPhone(c.phone)?.display ?? c.phone}` : ''} (edit clinic)`),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (phone.value.trim() && !parsePkPhone(phone.value)) { toast('Clinic phone is not a valid Pakistani number', 'error'); return; }
        const ok = await save(btn, () => authed.patch(`/v1/manage/clinics/${c.id}`, {
          name: name.value.trim(), sector: sector.value, hospital: hospital.value || null,
          address: address.value.trim(), phone: phone.value.trim() || null,
        }), 'Clinic saved');
        if (ok) onSaved();
      },
    },
    h('p', { class: 'muted' }, 'Changes apply to every doctor at this clinic.'),
    h('div', { class: 'form-grid' }, field('Clinic name', name), field('Sector', sector), field('Hospital', hospital),
      field('Address', address), field('Phone', phone)),
    btn));
}

// ────────────────────────────────────────────────────── hours editor ──
function hoursEditor(p, onSaved) {
  let rows = p.hours.map((x) => ({ ...x }));
  const list = h('div', { class: 'hours-rows' });
  const render = () => {
    rows.sort((a, b) => WEEK_ORDER.indexOf(a.weekday) - WEEK_ORDER.indexOf(b.weekday) || a.start.localeCompare(b.start));
    clear(list, rows.length ? rows.map((r, i) => {
      const day = select(WEEK_ORDER.map((w) => [String(w), WEEKDAYS[w]]), String(r.weekday));
      const st = h('input', { type: 'time', value: r.start, step: 300 });
      const en = h('input', { type: 'time', value: r.end, step: 300 });
      day.addEventListener('change', () => { r.weekday = Number(day.value); });
      st.addEventListener('change', () => { r.start = st.value; });
      en.addEventListener('change', () => { r.end = en.value; });
      return h('div', { class: 'hours-row' }, day, st, h('span', {}, 'to'), en,
        h('button', { type: 'button', class: 'btn-link', 'aria-label': 'Remove', onclick: () => { rows.splice(i, 1); render(); } }, 'Remove'));
    }) : h('p', { class: 'muted' }, 'No hours yet. Add a time range, or use the quick fill.'));
  };
  render();

  const qsStart = h('input', { type: 'time', value: '17:00', step: 300 });
  const qsEnd = h('input', { type: 'time', value: '21:00', step: 300 });
  const quickFill = (days) => { rows = rows.filter((r) => !days.includes(r.weekday)).concat(days.map((w) => ({ weekday: w, start: qsStart.value, end: qsEnd.value }))); render(); };
  const saveBtn = h('button', { type: 'button', class: 'btn-primary' }, `Save hours for ${p.clinic.name}`);
  saveBtn.addEventListener('click', async () => {
    const bad = rows.find((r) => !r.start || !r.end || r.end <= r.start);
    if (bad) { toast(`${WEEKDAYS[bad.weekday]}: end time must be after start time`, 'error'); return; }
    const ok = await save(saveBtn, () => authed.put(`/v1/manage/practices/${p.id}/hours`, { hours: rows }), `Weekly hours saved for ${p.clinic.name}`);
    if (ok) onSaved();
  });

  return h('div', { class: 'hours-editor' },
    h('h5', {}, `Weekly hours at ${p.clinic.name}, ${p.clinic.sector} (Islamabad time)`),
    list,
    h('div', { class: 'admin-actions' },
      h('button', { type: 'button', class: 'btn-link', onclick: () => { rows.push({ weekday: 1, start: '17:00', end: '21:00' }); render(); } }, '+ Add time range')),
    h('div', { class: 'quick-fill' }, h('span', {}, 'Quick fill '), qsStart, h('span', {}, 'to'), qsEnd,
      h('button', { type: 'button', class: 'btn-link', onclick: () => quickFill([1, 2, 3, 4, 5, 6]) }, 'Mon–Sat'),
      h('button', { type: 'button', class: 'btn-link', onclick: () => quickFill([1, 2, 3, 4, 5]) }, 'Mon–Fri')),
    saveBtn);
}

// ────────────────────────────────────────────────── attach to clinic ──
function addPracticeForm(d) {
  const box = h('div');
  const startForm = async () => {
    let clinics = [];
    try { clinics = (await authed.get('/v1/manage/clinics')).clinics; } catch (err) { toast(err.message, 'error'); }
    const attached = new Set(d.practices.map((p) => p.clinic.id));
    const choice = select([['', 'Choose an existing clinic…'], ...clinics.filter((c) => !attached.has(c.id)).map((c) => [c.id, `${c.name} · ${c.sector}`]), ['__new', '+ New clinic']], '');
    const fee = input({ type: 'number', min: 0, max: 100000, step: 100, value: 2000 });
    const slot = select([10, 15, 20, 30, 45, 60].map((m) => [String(m), `${m} min`]), '15');
    const newClinic = {
      name: input({ maxlength: 150, placeholder: 'e.g. Al-Shifa Family Clinic' }),
      sector: select(sectorOptions(), 'F-8'),
      hospital: select(hospitalOptions(), ''),
      address: input({ maxlength: 300, placeholder: 'Street / plaza, Markaz' }),
      phone: input({ type: 'tel', placeholder: '051 1234567' }),
    };
    const newBox = h('div', { class: 'form-grid', hidden: true },
      field('Clinic name', newClinic.name), field('Sector', newClinic.sector), field('Hospital', newClinic.hospital),
      field('Address', newClinic.address), field('Phone', newClinic.phone));
    choice.addEventListener('change', () => { newBox.hidden = choice.value !== '__new'; });
    const btn = h('button', { type: 'submit', class: 'btn-primary' }, 'Attach clinic');
    clear(box, h('form', {
      class: 'add-practice',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!choice.value) { toast('Choose a clinic', 'error'); return; }
        if (newClinic.phone.value.trim() && !parsePkPhone(newClinic.phone.value)) { toast('Clinic phone is not a valid Pakistani number', 'error'); return; }
        const ok = await save(btn, async () => {
          let clinicId = choice.value;
          if (clinicId === '__new') {
            const c = await authed.post('/v1/manage/clinics', {
              name: newClinic.name.value.trim(), sector: newClinic.sector.value, address: newClinic.address.value.trim(),
              ...(newClinic.hospital.value ? { hospital: newClinic.hospital.value } : {}),
              ...(newClinic.phone.value.trim() ? { phone: newClinic.phone.value.trim() } : {}),
            });
            clinicId = c.id;
          }
          await authed.post(`/v1/manage/clinics/${clinicId}/practices`, { doctorId: d.id, feePkr: Number(fee.value), slotMinutes: Number(slot.value) });
        }, 'Clinic attached. Now set its weekly hours below.');
        if (ok) showDoctor(d.id, { focusNewest: true });
      },
    },
    h('h4', {}, 'Attach to a clinic'),
    h('div', { class: 'form-grid' }, field('Clinic', choice), field('Fee (PKR)', fee), field('Slot length', slot)),
    newBox, btn));
  };
  clear(box, h('button', { type: 'button', class: 'btn-outline', onclick: startForm }, '+ Attach to a clinic'));
  return box;
}

// ─────────────────────────────────────────────────────────── start ──
async function start() {
  try { ref = await getReference(); } catch { /* forms degrade, list still works */ }
  let user = await session.restore();
  if (!user || user.role !== 'super_admin') {
    if (user) await session.logout();
    user = await staffSignIn(root, { title: 'Admin sign-in' });
    if (user.role !== 'super_admin') {
      clear(root, h('div', { class: 'error-box' }, 'This page is for platform admins. Clinic staff use the ', h('a', { href: 'staff.html' }, 'clinic desk'), '.'));
      return;
    }
  }
  showList();
}
start();

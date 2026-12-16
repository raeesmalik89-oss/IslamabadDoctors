// Booking flow: choose clinic → day → slot → sign in (if needed) → confirm.
// Uses a native <dialog> (focus trap, Esc to close, screen-reader friendly).

import { ApiError, api, authed, session } from './api.js';
import { signInFlow } from './auth-ui.js';
import { avatar, clear, formatDateTime, formatDay, formatFee, h, toast } from './dom.js';

let dialog;
let body;

function ensureDialog() {
  if (dialog) return;
  body = h('div', { class: 'booking-body' });
  dialog = h('dialog', { class: 'booking-dialog', 'aria-labelledby': 'booking-title' },
    h('button', { class: 'modal-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕'),
    h('h2', { id: 'booking-title' }, 'Book appointment'),
    body);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // backdrop click
  document.body.append(dialog);
}

/**
 * The idempotency key is created once per (practice, slot) choice and kept in
 * sessionStorage until the booking succeeds. If the network drops after the
 * server committed — or the patient reloads the page and taps again — the
 * same key is resent and the server returns the original booking.
 */
function idempotencyKeyFor(practiceId, start) {
  const k = `docbook.idem.${practiceId}.${start}`;
  let v = null;
  try { v = sessionStorage.getItem(k); } catch { /* ignore */ }
  if (!v) {
    v = crypto.randomUUID();
    try { sessionStorage.setItem(k, v); } catch { /* ignore */ }
  }
  return { key: v, done: () => { try { sessionStorage.removeItem(k); } catch { /* ignore */ } } };
}

export async function openBooking(doctorId) {
  ensureDialog();
  clear(body, h('p', { class: 'muted' }, 'Loading…'));
  dialog.showModal();
  let doctor;
  try {
    doctor = await api.get(`/v1/doctors/${encodeURIComponent(doctorId)}`);
  } catch (err) {
    clear(body, h('p', { class: 'form-error' }, err.code === 'NOT_FOUND' ? 'This doctor is not taking online bookings.' : err.message));
    return;
  }
  if (doctor.bookable === false) {
    renderDirectoryInfo(doctor);
    return;
  }
  if (!doctor.practices.length) {
    clear(body, h('p', {}, 'This doctor has no clinic schedule online yet.'));
    return;
  }
  const state = { doctor, practice: doctor.practices[0], date: null, slot: null };
  renderWhen(state);
}

function renderDirectoryInfo(d) {
  clear(body, doctorHeader(d, null),
    h('p', {}, 'Online booking is not available for this doctor yet. Please call the clinic to book.'),
    d.practices.map((p) => h('div', { class: 'directory-clinic' },
      h('strong', {}, p.clinic.name), h('span', { class: 'muted' }, ` · ${p.clinic.sector}`), h('br'),
      h('small', { class: 'muted' }, p.clinic.address), h('br'),
      p.clinic.phone ? h('a', { class: 'btn-outline', href: `tel:${p.clinic.phone}` }, `📞 Call ${p.clinic.phone.replace(/^\+92/, '0')}`) : h('small', {}, 'Phone not listed'))),
    h('p', { class: 'muted small' }, 'This profile is based on public information and has not been verified by DocBook. ',
      h('a', { href: new URL(`../claim.html?doctor=${encodeURIComponent(d.id)}`, import.meta.url).href }, 'Is this you? Claim, correct or remove it.')));
}

function doctorHeader(d, practice) {
  return h('div', { class: 'booking-doctor-mini' },
    avatar(d.name, d.photoUrl, 56),
    h('div', {},
      h('h4', {}, d.name, d.verified ? h('span', { class: 'verified', title: 'PMDC registration verified' }, ' ✔') : null),
      h('p', {}, d.specialty),
      practice ? h('p', { class: 'muted' }, `${practice.clinic.name} · ${practice.clinic.sector}${practice.clinic.hospital ? ` · ${practice.clinic.hospital}` : ''}`) : null,
      practice ? h('p', { class: 'fee' }, formatFee(practice.feePkr)) : null));
}

async function renderWhen(state) {
  const { doctor } = state;
  const practicePicker = doctor.practices.length > 1
    ? h('fieldset', { class: 'chip-group' }, h('legend', {}, 'Clinic'),
      doctor.practices.map((p) => h('button', {
        type: 'button', class: `chip ${p.practiceId === state.practice.practiceId ? 'active' : ''}`,
        'aria-pressed': String(p.practiceId === state.practice.practiceId),
        onclick: () => { state.practice = p; state.date = null; state.slot = null; renderWhen(state); },
      }, `${p.clinic.sector} — ${p.clinic.name} (${formatFee(p.feePkr)})`)))
    : null;

  const days = h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Day' }, h('span', { class: 'muted' }, 'Loading days…'));
  const slots = h('div', { class: 'slot-grid', role: 'group', 'aria-label': 'Time' });
  const next = h('button', { type: 'button', class: 'btn-primary btn-block', disabled: !state.slot, onclick: () => renderWho(state) }, 'Continue');

  clear(body, doctorHeader(doctor, state.practice), practicePicker,
    h('h3', { class: 'step-title' }, 'Choose a day'), days,
    h('h3', { class: 'step-title' }, 'Choose a time'), slots, next);

  let availability;
  try {
    availability = await api.get(`/v1/practices/${state.practice.practiceId}/availability?days=14`);
  } catch (err) {
    clear(days, h('p', { class: 'form-error' }, err.message, ' ', h('button', { type: 'button', class: 'btn-link', onclick: () => renderWhen(state) }, 'Retry')));
    return;
  }
  const open = availability.days.filter((d) => d.free > 0);
  if (!open.length) { clear(days, h('p', {}, 'No free slots in the next 2 weeks. Please call the clinic.')); return; }
  state.date ??= open[0].date;

  clear(days, availability.days.map((d) => h('button', {
    type: 'button', class: `chip ${d.date === state.date ? 'active' : ''}`, disabled: d.free === 0,
    'aria-pressed': String(d.date === state.date),
    onclick: () => { state.date = d.date; state.slot = null; renderWhen(state); },
  }, formatDay(d.date), h('small', {}, d.free ? `${d.free} free` : 'Full'))));

  clear(slots, h('span', { class: 'muted' }, 'Loading times…'));
  try {
    const res = await api.get(`/v1/practices/${state.practice.practiceId}/slots?date=${state.date}`);
    if (!res.slots.length) { clear(slots, h('p', {}, 'Fully booked — pick another day.')); return; }
    clear(slots, res.slots.map((s) => h('button', {
      type: 'button', class: `slot ${state.slot?.start === s.start ? 'active' : ''}`,
      'aria-pressed': String(state.slot?.start === s.start),
      onclick: (e) => {
        state.slot = s;
        slots.querySelectorAll('.slot').forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
        e.currentTarget.classList.add('active');
        e.currentTarget.setAttribute('aria-pressed', 'true');
        next.disabled = false;
      },
    }, s.label)));
  } catch (err) {
    clear(slots, h('p', { class: 'form-error' }, err.message));
  }
}

async function renderWho(state) {
  if (session.user()?.role === 'patient') return renderConfirm(state);
  const box = h('div');
  clear(body, doctorHeader(state.doctor, state.practice), box);
  await signInFlow(box, { intro: `Almost done. Sign in to confirm ${formatDateTime(state.slot.start)}.` });
  renderConfirm(state);
}

function renderConfirm(state) {
  const { doctor, practice, slot } = state;
  const reason = h('textarea', { rows: 3, maxlength: 500, placeholder: 'Optional: briefly describe your concern' });
  const counter = h('small', { class: 'field-hint' }, '0 / 500 · Only your doctor can read this. It is stored encrypted.');
  reason.addEventListener('input', () => { counter.textContent = `${reason.value.length} / 500 · Only your doctor can read this. It is stored encrypted.`; });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Confirm booking');
  const idem = idempotencyKeyFor(practice.practiceId, slot.start);

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!navigator.onLine) { error.textContent = "You're offline. Reconnect, then tap Confirm again — you won't be double-booked."; return; }
      submit.disabled = true; submit.textContent = 'Booking…'; error.textContent = '';
      try {
        const res = await authed.post('/v1/appointments',
          { practiceId: practice.practiceId, start: slot.start, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) },
          { headers: { 'Idempotency-Key': idem.key }, timeoutMs: 20000 });
        idem.done();
        renderSuccess(res.appointment);
      } catch (err) {
        submit.disabled = false; submit.textContent = 'Try again';
        if (err instanceof ApiError && (err.code === 'SLOT_TAKEN' || err.code === 'SLOT_UNAVAILABLE')) {
          idem.done();
          toast(err.message, 'error');
          state.slot = null;
          renderWhen(state);
          return;
        }
        error.textContent = err.isNetwork
          ? `${err.message} If you tap "Try again", we'll check whether your booking already went through — you won't be booked twice.`
          : err.message;
      }
    },
  },
  h('dl', { class: 'summary' },
    h('dt', {}, 'Doctor'), h('dd', {}, doctor.name),
    h('dt', {}, 'Where'), h('dd', {}, `${practice.clinic.name}, ${practice.clinic.sector}`, h('br'), h('small', { class: 'muted' }, practice.clinic.address)),
    h('dt', {}, 'When'), h('dd', {}, formatDateTime(slot.start)),
    h('dt', {}, 'Fee'), h('dd', {}, `${formatFee(practice.feePkr)} — pay at the clinic`)),
  h('label', { class: 'form-group' }, h('span', {}, 'Reason for visit'), reason, counter),
  error, submit,
  h('button', { type: 'button', class: 'btn-link', onclick: () => renderWhen(state) }, '← Change time'));
  clear(body, doctorHeader(doctor, practice), form);
}

function renderSuccess(appt) {
  const confirmed = appt.status === 'confirmed';
  clear(body, h('div', { class: 'booking-success' },
    h('div', { class: 'success-icon', 'aria-hidden': 'true' }, confirmed ? '✅' : '📨'),
    // Honest wording: the old site said "Booking Confirmed!" for a form submission nobody had seen yet.
    h('h3', {}, confirmed ? 'Appointment confirmed' : 'Request sent to the clinic'),
    h('p', {}, `${appt.doctor.name} · ${formatDateTime(appt.start)}`),
    h('p', { class: 'muted' }, `${appt.clinic.name}, ${appt.clinic.sector}`),
    h('p', { class: 'muted' }, confirmed
      ? "We'll text you a reminder the day before and 2 hours before."
      : "The clinic will confirm by SMS. Your slot is held for you meanwhile."),
    h('a', { class: 'btn-outline', href: new URL('../appointments.html', import.meta.url).href }, 'My appointments'),
    h('button', { type: 'button', class: 'btn-primary', onclick: () => dialog.close() }, 'Done')));
}

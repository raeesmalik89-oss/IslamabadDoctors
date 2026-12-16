// Clinic desk: doctors and receptionists manage the day's appointments.
// Staff sign in with email + password AND an SMS code (two factors), because
// these accounts can see other people's medical information.

import { authed, session } from './api.js';
import { staffSignIn } from './staff-auth.js';
import { parsePkPhone } from './phone.js';
import { $, clear, formatDateTime, h, setupMobileMenu, toast, todayInIslamabad, watchConnectivity } from './dom.js';

setupMobileMenu();
watchConnectivity();
const root = $('#staffRoot');

const ACTIONS = {
  pending: [['confirmed', 'Confirm'], ['cancelled', 'Cancel']],
  confirmed: [['checked_in', 'Check in'], ['no_show', 'No-show'], ['cancelled', 'Cancel']],
  checked_in: [['completed', 'Complete']],
};

async function loginForm() {
  await staffSignIn(root);
  desk();
}

async function desk(date = todayInIslamabad()) {
  const user = session.user();
  const dateInput = h('input', { type: 'date', value: date, onchange: (e) => desk(e.target.value) });
  const list = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  clear(root,
    h('div', { class: 'account-bar' },
      h('span', {}, `${user.fullName} · ${user.role.replace('_', ' ')}`),
      h('button', { type: 'button', class: 'btn-link', onclick: async () => { await session.logout(); loginForm(); } }, 'Sign out')),
    h('label', { class: 'form-group' }, h('span', {}, 'Day'), dateInput),
    list);

  try {
    const { appointments } = await authed.get(`/v1/appointments/staff?date=${date}`);
    if (!appointments.length) { clear(list, h('p', { class: 'muted' }, 'No appointments on this day.')); return; }
    clear(list, appointments.map((a) => h('article', { class: `appt-card status-${a.status}` },
      h('div', {},
        h('h3', {}, formatDateTime(a.start)),
        h('p', {}, a.patient.name, ' · ', h('a', { href: `tel:${a.patient.phone}` }, parsePkPhone(a.patient.phone)?.display ?? a.patient.phone)),
        h('p', { class: 'muted' }, `${a.doctor.name} · ${a.clinic.name}`),
        // Doctors receive the decrypted reason; receptionists only see that one exists.
        'reason' in a && a.reason ? h('p', {}, h('strong', {}, 'Reason: '), a.reason)
          : a.hasReason ? h('p', { class: 'muted' }, 'Patient left a note for the doctor.') : null),
      h('div', { class: 'appt-side' },
        h('span', { class: `status-badge status-${a.status}` }, a.status.replace('_', ' ')),
        (ACTIONS[a.status] || []).map(([to, label]) => h('button', {
          type: 'button', class: to === 'cancelled' || to === 'no_show' ? 'btn-outline btn-danger' : 'btn-outline',
          onclick: async (e) => {
            if (to === 'cancelled' && !confirm('Cancel this appointment? The patient will get an SMS.')) return;
            e.currentTarget.disabled = true;
            try { await authed.patch(`/v1/appointments/${a.id}/status`, { status: to }); desk(date); }
            catch (err) { toast(err.message, 'error'); desk(date); }   // 409 = someone else already changed it
          },
        }, label))))));
  } catch (err) {
    clear(list, h('div', { class: 'error-box' }, err.message));
  }
}

(async () => {
  const user = await session.restore();
  if (user && user.role !== 'patient') desk(); else loginForm();
})();

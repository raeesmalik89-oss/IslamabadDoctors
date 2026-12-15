// Clinic desk: doctors and receptionists manage the day's appointments.
// Staff sign in with email + password AND an SMS code (two factors), because
// these accounts can see other people's medical information.

import { authed, session } from './api.js';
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

function loginForm() {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const email = h('input', { type: 'email', autocomplete: 'username', required: true, maxlength: 200 });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 });
  const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Continue');
  const form = h('form', {
    class: 'auth-card',
    onsubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true; error.textContent = '';
      try {
        const ch = await session.staffLogin(email.value.trim(), password.value);
        password.value = '';
        codeForm(ch);
      } catch (err) {
        error.textContent = err.message;
        submit.disabled = false;
      }
    },
  },
  h('h2', {}, 'Clinic staff sign-in'),
  h('label', { class: 'form-group' }, h('span', {}, 'Email'), email),
  h('label', { class: 'form-group' }, h('span', {}, 'Password'), password),
  error, submit);
  clear(root, form);
  email.focus();
}

function codeForm(ch) {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'otp-input', required: true });
  clear(root, h('form', {
    class: 'auth-card',
    onsubmit: async (e) => {
      e.preventDefault();
      try { await session.verifyOtp(ch.challengeId, code.value); desk(); } catch (err) { error.textContent = err.message; }
    },
  },
  h('h2', {}, 'Enter SMS code'),
  h('p', { class: 'muted' }, `Sent to ${ch.phoneHint}`),
  h('label', { class: 'form-group' }, h('span', {}, '6-digit code'), code), error,
  h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Sign in')));
  code.focus();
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

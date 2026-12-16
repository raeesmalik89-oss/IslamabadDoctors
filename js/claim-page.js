// "Is this you?" Doctors or their clinics can claim, correct or remove a directory profile.
// No account needed; DocBook staff call back to confirm identity before changing anything.
import { api } from './api.js';
import { $, clear, h, registerServiceWorker, setupMobileMenu, watchConnectivity } from './dom.js';
import { parsePkPhone } from './phone.js';

setupMobileMenu();
watchConnectivity();
registerServiceWorker();
const root = $('#claimRoot');
const doctorId = new URLSearchParams(location.search).get('doctor') || '';

(async () => {
  let d;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(doctorId)) throw new Error('missing');
    d = await api.get(`/v1/doctors/${encodeURIComponent(doctorId)}`);
  } catch {
    clear(root, h('div', { class: 'error-box' }, 'We could not find that profile. ', h('a', { href: 'doctors.html' }, 'Search doctors')));
    return;
  }

  const kind = h('fieldset', { class: 'chip-group claim-kinds' }, h('legend', {}, 'What would you like to do?'),
    [['claim', 'Claim it and turn on online booking'], ['correct', 'Correct the details'], ['remove', 'Remove this profile']]
      .map(([v, label], i) => h('label', { class: 'checkbox-label' }, h('input', { type: 'radio', name: 'kind', value: v, checked: i === 0 }), ` ${label}`)));
  const relation = h('select', {}, [['doctor', `I am ${d.name}`], ['clinic_staff', 'I work at the clinic'], ['other', 'Other']].map(([v, l]) => h('option', { value: v }, l)));
  const requester = h('input', { type: 'text', autocomplete: 'name', maxlength: 100, required: true });
  const phone = h('input', { type: 'tel', autocomplete: 'tel', maxlength: 20, required: true, placeholder: '0300 1234567 or 051 1234567' });
  const pmdc = h('input', { type: 'text', maxlength: 20, placeholder: 'e.g. 12345-P' });
  const message = h('textarea', { rows: 4, maxlength: 1000, placeholder: 'What should we change? (optional)' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Send request');

  clear(root, h('div', { class: 'auth-card claim-card' },
    h('h2', {}, d.name),
    h('p', { class: 'muted' }, `${d.specialty} · ${d.practices.map((p) => `${p.clinic.name}, ${p.clinic.sector}`).join(' · ')}`),
    d.bookable ? null : h('p', { class: 'small muted' }, 'This profile was created from public information and is not yet verified by DocBook. Patients can see your clinic phone but cannot book online.'),
    h('form', {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const p = parsePkPhone(phone.value);
        if (requester.value.trim().length < 2) { error.textContent = 'Please enter your name.'; return; }
        if (!p) { error.textContent = 'Please enter a Pakistani phone number so we can call you back.'; return; }
        submit.disabled = true; error.textContent = '';
        try {
          const k = root.querySelector('input[name=kind]:checked').value;
          await api.post(`/v1/doctors/${encodeURIComponent(d.id)}/claims`, {
            kind: k, relation: relation.value, requester: requester.value.trim(), phone: p.e164,
            ...(pmdc.value.trim() ? { pmdcNumber: pmdc.value.trim() } : {}),
            ...(message.value.trim() ? { message: message.value.trim() } : {}),
          }, { retries: 0 });
          clear(root, h('div', { class: 'auth-card claim-card' }, h('h2', {}, 'Thank you'),
            h('p', {}, `We'll call ${p.display} to confirm, usually within 2 working days.`),
            k === 'remove' ? h('p', { class: 'muted' }, 'Once confirmed, the profile is removed and will not be added again.') : null,
            h('a', { class: 'btn-outline', href: 'doctors.html' }, 'Back to doctors')));
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    },
    kind,
    h('label', { class: 'form-group' }, h('span', {}, 'You are'), relation),
    h('label', { class: 'form-group' }, h('span', {}, 'Your name'), requester),
    h('label', { class: 'form-group' }, h('span', {}, 'Phone (we call to confirm)'), phone),
    h('label', { class: 'form-group' }, h('span', {}, 'PMDC registration no. (doctors)'), pmdc),
    h('label', { class: 'form-group' }, h('span', {}, 'Message'), message),
    error, submit)));
})();

// Staff sign-in (email + password, then SMS code). Shared by staff.html and admin.html.
import { session } from './api.js';
import { clear, h } from './dom.js';

/** Renders the two-step sign-in into `root`; resolves with the signed-in user. */
export function staffSignIn(root, { title = 'Clinic staff sign-in' } = {}) {
  return new Promise((resolve) => {
    const error = h('p', { class: 'form-error', role: 'alert' });
    const email = h('input', { type: 'email', autocomplete: 'username', required: true, maxlength: 200 });
    const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 });
    const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Continue');
    clear(root, h('form', {
      class: 'auth-card',
      onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true; error.textContent = '';
        try {
          const ch = await session.staffLogin(email.value.trim(), password.value);
          password.value = '';
          codeStep(ch);
        } catch (err) { error.textContent = err.message; submit.disabled = false; }
      },
    },
    h('h2', {}, title),
    h('label', { class: 'form-group' }, h('span', {}, 'Email'), email),
    h('label', { class: 'form-group' }, h('span', {}, 'Password'), password),
    error, submit));
    email.focus();

    function codeStep(ch) {
      const err2 = h('p', { class: 'form-error', role: 'alert' });
      const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'otp-input', required: true });
      clear(root, h('form', {
        class: 'auth-card',
        onsubmit: async (e) => {
          e.preventDefault();
          try { resolve(await session.verifyOtp(ch.challengeId, code.value)); } catch (x) { err2.textContent = x.message; }
        },
      },
      h('h2', {}, 'Enter SMS code'),
      h('p', { class: 'muted' }, `Sent to ${ch.phoneHint}`),
      h('label', { class: 'form-group' }, h('span', {}, '6-digit code'), code), err2,
      h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Sign in')));
      code.focus();
    }
  });
}

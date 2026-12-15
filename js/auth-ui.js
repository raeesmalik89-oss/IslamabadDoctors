// Phone + SMS-code sign-in, rendered into any container.
// No passwords for patients: most people in Pakistan identify by mobile number,
// and a forgotten password at the clinic counter is a lost booking.

import { session } from './api.js';
import { clear, h } from './dom.js';
import { parsePkMobile, maskPhone } from './phone.js';

/** Renders the flow into `container`; resolves with the signed-in user. */
export function signInFlow(container, { intro = 'Sign in with your mobile number to continue.' } = {}) {
  return new Promise((resolve) => {
    let webOtpAbort = null;

    function phoneStep(prefill = '') {
      const error = h('p', { class: 'form-error', role: 'alert' });
      const hint = h('small', { class: 'field-hint' }, 'Pakistani mobile, e.g. 0300 1234567');
      const input = h('input', {
        type: 'tel', inputmode: 'tel', autocomplete: 'tel', required: true, maxlength: 20,
        placeholder: '03XX XXXXXXX', value: prefill, 'aria-describedby': 'phone-hint',
      });
      hint.id = 'phone-hint';
      const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Send code by SMS');

      input.addEventListener('input', () => {
        const p = parsePkMobile(input.value);
        input.setCustomValidity(p || !input.value ? '' : 'invalid');
        hint.textContent = p ? `We'll text ${p.display}` : 'Pakistani mobile, e.g. 0300 1234567';
        error.textContent = '';
      });

      const form = h('form', {
        class: 'auth-form', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          const parsed = parsePkMobile(input.value);
          if (!parsed) { error.textContent = 'Please enter a valid Pakistani mobile number (03xx).'; input.focus(); return; }
          submit.disabled = true; submit.textContent = 'Sending…';
          try {
            const ch = await session.requestOtp(parsed.e164);
            codeStep(parsed, ch);
          } catch (err) {
            error.textContent = err.message;
            submit.disabled = false; submit.textContent = 'Send code by SMS';
          }
        },
      },
      h('p', { class: 'muted' }, intro),
      h('label', { class: 'form-group' }, h('span', {}, 'Mobile number'), input, hint),
      error, submit);
      clear(container, form);
      input.focus();
    }

    function codeStep(phone, challenge) {
      const error = h('p', { class: 'form-error', role: 'alert' });
      const code = h('input', {
        type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '\\d{6}', maxlength: 6,
        required: true, placeholder: '6-digit code', class: 'otp-input',
      });
      const nameField = h('label', { class: 'form-group', hidden: true },
        h('span', {}, 'Your full name'), h('input', { type: 'text', autocomplete: 'name', maxlength: 100, name: 'fullName' }));
      const submit = h('button', { type: 'submit', class: 'btn-primary btn-block' }, 'Verify');
      const resend = h('button', { type: 'button', class: 'btn-link', disabled: true });
      let wait = challenge.resendAfterSeconds;
      const tick = setInterval(() => {
        wait -= 1;
        resend.textContent = wait > 0 ? `Resend code in ${wait}s` : 'Resend code';
        resend.disabled = wait > 0;
        if (wait <= 0) clearInterval(tick);
      }, 1000);
      resend.textContent = `Resend code in ${wait}s`;
      resend.addEventListener('click', () => { clearInterval(tick); webOtpAbort?.abort(); phoneStep(phone.national); });

      const doVerify = async () => {
        const fullName = nameField.hidden ? undefined : nameField.querySelector('input').value.trim();
        if (!/^\d{6}$/.test(code.value)) { error.textContent = 'Enter the 6-digit code from the SMS.'; return; }
        if (!nameField.hidden && (!fullName || fullName.length < 2)) { error.textContent = 'Please enter your name.'; return; }
        submit.disabled = true; submit.textContent = 'Verifying…';
        try {
          const user = await session.verifyOtp(challenge.challengeId, code.value, fullName);
          clearInterval(tick);
          webOtpAbort?.abort();
          resolve(user);
        } catch (err) {
          submit.disabled = false; submit.textContent = 'Verify';
          if (err.code === 'NAME_REQUIRED') {
            nameField.hidden = false;
            error.textContent = '';
            nameField.querySelector('input').focus();
            submit.textContent = 'Create account';
            return;
          }
          error.textContent = err.message;
          if (err.code === 'OTP_LOCKED' || err.code === 'OTP_INVALID') { code.disabled = true; submit.disabled = true; resend.disabled = false; resend.textContent = 'Request a new code'; }
        }
      };

      const form = h('form', { class: 'auth-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); doVerify(); } },
        h('p', { class: 'muted' }, `We sent a code to ${phone.display}.`),
        h('label', { class: 'form-group' }, h('span', {}, 'Verification code'), code),
        nameField, error, submit, resend);
      clear(container, form);
      code.focus();

      // Android Chrome: read the SMS automatically (WebOTP) — no app switching on a slow phone.
      if ('OTPCredential' in window) {
        webOtpAbort = new AbortController();
        navigator.credentials.get({ otp: { transport: ['sms'] }, signal: webOtpAbort.signal })
          .then((otp) => { if (otp?.code) { code.value = otp.code; doVerify(); } })
          .catch(() => { /* user dismissed or unsupported */ });
      }
    }

    phoneStep();
  });
}

export function userBadge(user) {
  return user ? `Signed in as ${user.fullName} (${maskPhone(user.phone)})` : '';
}

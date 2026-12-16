// "My appointments": upcoming & past, with cancel.
import { authed, session } from './api.js';
import { signInFlow } from './auth-ui.js';
import { $, clear, formatDateTime, formatFee, h, registerServiceWorker, setupMobileMenu, toast, watchConnectivity } from './dom.js';
import { maskPhone, parsePkPhone } from './phone.js';

setupMobileMenu();
watchConnectivity();
registerServiceWorker();

const root = $('#appointmentsRoot');
const STATUS_LABEL = {
  pending: 'Awaiting clinic confirmation', confirmed: 'Confirmed', checked_in: 'Checked in',
  completed: 'Completed', cancelled: 'Cancelled', no_show: 'Missed',
};

function card(a, canCancel) {
  const cancelBtn = canCancel && (a.status === 'pending' || a.status === 'confirmed')
    ? h('button', {
      type: 'button', class: 'btn-outline btn-danger',
      onclick: async (e) => {
        if (!confirm(`Cancel your appointment with ${a.doctor.name} on ${formatDateTime(a.start)}?`)) return;
        e.currentTarget.disabled = true;
        try {
          await authed.patch(`/v1/appointments/${a.id}/status`, { status: 'cancelled' });
          toast('Appointment cancelled. The slot is now free for someone else.', 'success');
          render();
        } catch (err) {
          e.currentTarget.disabled = false;
          toast(err.message, 'error');
        }
      },
    }, 'Cancel')
    : null;
  return h('article', { class: `appt-card status-${a.status}` },
    h('div', {},
      h('h3', {}, a.doctor.name),
      h('p', { class: 'muted' }, a.doctor.specialty),
      h('p', {}, `🗓 ${formatDateTime(a.start)}`),
      h('p', {}, `📍 ${a.clinic.name}, ${a.clinic.sector}`, h('br'), h('small', { class: 'muted' }, a.clinic.address)),
      a.clinic.phone ? h('p', {}, '📞 ', h('a', { href: `tel:${a.clinic.phone}` }, parsePkPhone(a.clinic.phone)?.display ?? a.clinic.phone)) : null,
      h('p', {}, formatFee(a.feePkr))),
    h('div', { class: 'appt-side' }, h('span', { class: `status-badge status-${a.status}` }, STATUS_LABEL[a.status] || a.status), cancelBtn));
}

async function render() {
  const user = session.user();
  clear(root, h('p', { class: 'muted' }, 'Loading…'));
  try {
    const [up, past] = await Promise.all([
      authed.get('/v1/appointments/mine?scope=upcoming'),
      authed.get('/v1/appointments/mine?scope=past'),
    ]);
    clear(root,
      h('div', { class: 'account-bar' }, h('span', {}, `${user.fullName} · ${maskPhone(user.phone)}`),
        h('button', { type: 'button', class: 'btn-link', onclick: async () => { await session.logout(); location.reload(); } }, 'Sign out')),
      h('h2', {}, 'Upcoming'),
      up.appointments.length ? up.appointments.map((a) => card(a, true))
        : h('p', { class: 'muted' }, 'No upcoming appointments. ', h('a', { href: 'doctors.html' }, 'Find a doctor')),
      h('h2', {}, 'Past'),
      past.appointments.length ? past.appointments.map((a) => card(a, false)) : h('p', { class: 'muted' }, 'Nothing yet.'));
  } catch (err) {
    clear(root, h('div', { class: 'error-box' }, err.message, ' ', h('button', { type: 'button', class: 'btn-link', onclick: render }, 'Retry')));
  }
}

(async () => {
  const user = await session.restore();
  if (user?.role === 'patient') return render();
  const box = h('div', { class: 'auth-card' });
  clear(root, box);
  await signInFlow(box, { intro: 'Sign in with your mobile number to see your appointments.' });
  render();
})();

// Home page: hero search, specialties grid, a few bookable doctors.
import { api, getReference } from './api.js';
import { $, avatar, clear, formatFee, h, registerServiceWorker, setupMobileMenu, watchConnectivity } from './dom.js';

setupMobileMenu();
watchConnectivity();
registerServiceWorker();

const SPECIALTY_ICONS = {
  'general-physician': '🩺', cardiologist: '❤️', gynecologist: '🤰', pediatrician: '👶', dermatologist: '🧴',
  neurologist: '🧠', 'ent-specialist': '👂', 'eye-specialist': '👁️', dentist: '🦷', 'orthopedic-surgeon': '🦴',
  psychiatrist: '💬', urologist: '💧', gastroenterologist: '🫃', pulmonologist: '🫁',
};

$('#heroForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const params = new URLSearchParams();
  const q = $('#heroSearch').value.trim();
  if (q) params.set('q', q);
  if ($('#heroSector').value) params.set('sector', $('#heroSector').value);
  if ($('#heroGender').value) params.set('gender', $('#heroGender').value);
  location.href = `doctors.html${params.size ? `?${params}` : ''}`;
});

(async () => {
  try {
    const ref = await getReference();
    for (const s of ref.sectors) $('#heroSector').append(h('option', { value: s.code }, s.name));
    const listed = ref.specialties.filter((s) => s.doctorCount > 0);
    clear($('#specialtiesGrid'), (listed.length ? listed : ref.specialties).slice(0, 12).map((s) =>
      h('a', { class: 'specialty-card', href: `doctors.html?specialty=${encodeURIComponent(s.slug)}` },
        h('div', { class: 'sp-icon', 'aria-hidden': 'true' }, SPECIALTY_ICONS[s.slug] || '⚕️'),
        h('div', { class: 'sp-name' }, s.name),
        s.nameUr ? h('div', { class: 'sp-ur', lang: 'ur', dir: 'rtl' }, s.nameUr) : null,
        h('div', { class: 'sp-count' }, s.doctorCount ? `${s.doctorCount} doctors` : 'Coming soon'))));
    const total = ref.specialties.reduce((n, s) => n + s.doctorCount, 0);
    $('#statDoctors').textContent = String(total);
    $('#statSectors').textContent = String(ref.sectors.length);
    $('#statHospitals').textContent = String(ref.hospitals.length);
  } catch {
    clear($('#specialtiesGrid'), h('p', { class: 'muted' }, 'Specialties will appear when you are back online.'));
  }

  try {
    const res = await api.get('/v1/doctors?openToday=true&pageSize=6');
    const list = res.doctors.length ? res.doctors : (await api.get('/v1/doctors?pageSize=6&bookable=true')).doctors;
    if (!list.length) { clear($('#featuredDoctors'), h('p', { class: 'muted' }, 'Online booking opens as doctors join. Meanwhile, browse doctors by area and call their clinics.'), h('a', { class: 'btn-primary', href: 'islamabad/' }, 'Browse doctors by area')); return; }
    clear($('#featuredDoctors'), list.map((d) => h('article', { class: 'doctor-card' },
      h('div', { class: 'doctor-card-top' }, avatar(d.name, d.photoUrl, 64),
        h('div', { class: 'doctor-info' }, h('h3', {}, d.name), h('div', { class: 'doctor-specialty' }, d.specialty),
          d.qualifications ? h('div', { class: 'doctor-qual' }, d.qualifications) : null)),
      h('div', { class: 'doctor-meta' }, h('span', {}, `📍 ${d.practices[0].sector}`),
        d.experienceYears ? h('span', {}, `🩺 ${d.experienceYears} yrs`) : null),
      h('div', { class: 'doctor-card-footer' }, h('div', { class: 'doctor-fee' }, formatFee(d.minFeePkr)),
        h('a', { class: 'btn-primary', href: `doctors.html?book=${encodeURIComponent(d.id)}` }, 'Book')))));
  } catch {
    clear($('#featuredDoctors'), h('p', { class: 'muted' }, 'Could not load doctors right now.'));
  }
})();

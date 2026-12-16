// Doctor search page.
// Filters live in the URL, so "female gynecologist in F-8 under PKR 3000"
// is a shareable WhatsApp link that opens exactly that search.

import { api, getReference, session } from './api.js';
import { openBooking } from './booking.js';
import { parsePkPhone } from './phone.js';
import {
  $, avatar, clear, debounce, formatFee, h, registerServiceWorker, setupMobileMenu, toast, watchConnectivity,
} from './dom.js';

const PAGE_SIZE = 20;
const els = {
  q: $('#searchInput'), specialty: $('#filterSpecialty'), sector: $('#filterSector'), hospital: $('#filterHospital'),
  gender: $('#filterGender'), maxFee: $('#feeRange'), feeVal: $('#feeVal'), openToday: $('#openToday'), sort: $('#sortBy'),
  list: $('#doctorsList'), count: $('#resultsCount'), noResults: $('#noResults'), more: $('#loadMore'), reset: $('#resetFilters'),
};

let page = 1;
let inFlight = null;   // AbortController for the current search — stale responses can't overwrite newer ones

function fillSelect(select, items, valueKey, label) {
  for (const it of items) select.append(h('option', { value: it[valueKey] }, label(it)));
}

function readFilters() {
  const f = {
    q: els.q.value.trim(), specialty: els.specialty.value, sector: els.sector.value, hospital: els.hospital.value,
    gender: els.gender.value, sort: els.sort.value,
  };
  if (Number(els.maxFee.value) < Number(els.maxFee.max)) f.maxFee = els.maxFee.value;
  if (els.openToday.checked) f.openToday = 'true';
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v && v !== 'relevance'));
}

function writeFiltersFromUrl() {
  const p = new URLSearchParams(location.search);
  els.q.value = p.get('q') || '';
  els.specialty.value = p.get('specialty') || '';
  els.sector.value = p.get('sector') || '';
  els.hospital.value = p.get('hospital') || '';
  els.gender.value = p.get('gender') || '';
  els.sort.value = p.get('sort') || 'relevance';
  els.maxFee.value = p.get('maxFee') || els.maxFee.max;
  els.openToday.checked = p.get('openToday') === 'true';
  updateFeeLabel();
}

function updateFeeLabel() {
  const v = Number(els.maxFee.value);
  els.feeVal.textContent = v >= Number(els.maxFee.max) ? 'Any' : `Up to ${formatFee(v)}`;
}

function doctorCard(d) {
  const first = d.practices[0];
  const more = d.practices.length - 1;
  return h('article', { class: 'doctor-list-card' },
    avatar(d.name, d.photoUrl, 72),
    h('div', { class: 'list-info' },
      h('h3', {}, d.name, d.verified ? h('span', { class: 'verified', title: 'PMDC registration verified by DocBook' }, ' ✔ PMDC verified') : null),
      h('div', { class: 'list-specialty' }, d.specialty),
      d.qualifications ? h('div', { class: 'list-qual' }, d.qualifications) : null,
      h('div', { class: 'list-meta' },
        d.experienceYears ? h('span', {}, `🩺 ${d.experienceYears} yrs experience`) : null,
        h('span', {}, `📍 ${first.sector}${first.hospital ? ` · ${first.hospital}` : ''}`),
        h('span', {}, `🏥 ${first.clinic}`),
        more > 0 ? h('span', { class: 'muted' }, `+${more} more clinic${more > 1 ? 's' : ''}`) : null)),
    d.bookable
      ? h('div', { class: 'list-actions' },
        h('div', { class: 'list-fee' }, d.minFeePkr > 0 ? `From ${formatFee(d.minFeePkr)}` : 'Fee on request'),
        h('button', { type: 'button', class: 'btn-primary', onclick: () => openBooking(d.id) }, 'Book appointment'))
      : directoryActions(d));
}

/** Directory-only profile: public information, no online booking. */
function directoryActions(d) {
  const phone = d.practices.find((p) => p.phone)?.phone;
  return h('div', { class: 'list-actions' },
    h('span', { class: 'directory-badge', title: 'Listed from public information. Online booking is not available yet.' }, 'Not on online booking yet'),
    phone ? h('a', { class: 'btn-outline', href: `tel:${phone}` }, `📞 Call ${parsePkPhone(phone)?.display ?? phone}`) : null,
    h('a', { class: 'btn-link small', href: `claim.html?doctor=${encodeURIComponent(d.id)}` }, 'Is this you? Claim or correct'));
}

function skeleton(n = 4) {
  return Array.from({ length: n }, () => h('div', { class: 'doctor-list-card skeleton', 'aria-hidden': 'true' }));
}

async function search({ append = false } = {}) {
  const filters = readFilters();
  if (!append) {
    page = 1;
    history.replaceState(null, '', `${location.pathname}${Object.keys(filters).length ? `?${new URLSearchParams(filters)}` : ''}`);
    clear(els.list, skeleton());
  }
  inFlight?.abort();
  const ctrl = new AbortController();
  inFlight = ctrl;
  els.count.textContent = 'Searching…';
  els.noResults.hidden = true;
  els.more.hidden = true;

  try {
    const qs = new URLSearchParams({ ...filters, page: String(page), pageSize: String(PAGE_SIZE) });
    const res = await api.get(`/v1/doctors?${qs}`, { signal: ctrl.signal });
    if (ctrl.signal.aborted) return;
    if (!append) clear(els.list);
    els.list.append(...res.doctors.map(doctorCard));
    els.count.textContent = `${res.total} doctor${res.total === 1 ? '' : 's'} found`;
    els.noResults.hidden = res.total > 0;
    els.more.hidden = page * PAGE_SIZE >= res.total || page >= 20;
  } catch (err) {
    if (err.code === 'CANCELLED') return;
    if (!append) clear(els.list);
    els.count.textContent = '';
    els.list.append(h('div', { class: 'error-box' }, err.message, ' ',
      h('button', { type: 'button', class: 'btn-link', onclick: () => search({ append }) }, 'Retry')));
  }
}

async function init() {
  setupMobileMenu();
  watchConnectivity();
  registerServiceWorker();
  session.restore(); // silently resume an earlier login; booking works either way

  try {
    const ref = await getReference();
    fillSelect(els.specialty, ref.specialties, 'slug', (s) => (s.nameUr ? `${s.name} — ${s.nameUr}` : s.name));
    fillSelect(els.sector, ref.sectors, 'code', (s) => s.name);
    fillSelect(els.hospital, ref.hospitals, 'slug', (x) => `${x.name}${x.sector ? ` (${x.sector})` : ''}`);
  } catch {
    toast('Could not load filters. Search still works.', 'error');
  }
  writeFiltersFromUrl();
  const bookId = new URLSearchParams(location.search).get('book'); // read before search() rewrites the URL

  $('#searchForm')?.addEventListener('submit', (e) => { e.preventDefault(); search(); });
  const debounced = debounce(() => search(), 350);
  els.q.addEventListener('input', debounced);
  for (const el of [els.specialty, els.sector, els.hospital, els.gender, els.sort, els.openToday]) el.addEventListener('change', () => search());
  els.maxFee.addEventListener('input', () => { updateFeeLabel(); debounced(); });
  els.more.addEventListener('click', () => { page += 1; search({ append: true }); });
  for (const btn of [els.reset, $('#noResultsReset')]) {
    btn?.addEventListener('click', () => { history.replaceState(null, '', location.pathname); writeFiltersFromUrl(); search(); });
  }
  window.addEventListener('online', () => search());

  if (bookId) openBooking(bookId);
  await search();
}

init();

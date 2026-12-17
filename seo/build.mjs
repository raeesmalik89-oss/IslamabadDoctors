#!/usr/bin/env node
/**
 * DocBook Islamabad: static SEO page generator.
 *
 * Why this exists: the doctor list on doctors.html is loaded by JavaScript after
 * the page opens. Google indexes that slowly and unreliably, and a single
 * filterable page can only rank for one query. This script runs at deploy time
 * (Netlify build) and writes plain HTML pages that search engines can read
 * directly, one per real search intent:
 *
 *   /doctor/<name-specialty-sector-id>/       every public doctor (bookable, or directory-only from public info)
 *   /islamabad/                               directory of specialties, areas and hospitals
 *   /islamabad/<specialty>/                   e.g. /islamabad/gynecologist/
 *   /islamabad/<specialty>/<sector>/          e.g. /islamabad/gynecologist/f-8/
 *   /islamabad/hospital/<hospital>/           e.g. /islamabad/hospital/shifa/
 *   /sitemap.xml, /robots.txt
 *
 * Pages are generated ONLY where at least one bookable doctor exists. Empty
 * "gynecologist in I-16" pages would be thin doorway pages, which Google
 * penalises, and would mislead patients.
 *
 * Data comes from the public API only (no database credentials on the static host).
 * Usage:  API_URL=https://… SITE_URL=https://… node seo/build.mjs
 * Output: ./dist (the publish directory); the source files are never modified.
 */
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const LEGACY_SITE = 'https://raeesmalik89-oss.github.io/IslamabadDoctors/';
const DEFAULT_API = 'https://islamabaddoctors.onrender.com';

// Hosting. Cloudflare Pages sets CF_PAGES=1; its CF_PAGES_URL is the address of ONE deployment
// (abc123.project.pages.dev), not the site, so SITE_URL must be set in the Pages settings.
// Netlify sets URL to the site's primary address.
const ON_CLOUDFLARE = process.env.CF_PAGES === '1';
const SITE_URL = (process.env.SITE_URL || process.env.URL || 'http://localhost:8000').replace(/\/$/, '');
if (ON_CLOUDFLARE && !process.env.SITE_URL) {
  // Fail the build rather than publish canonical links and a sitemap pointing at localhost.
  console.error('[seo] BUILD FAILED: set SITE_URL (e.g. https://docbook-islamabad.pages.dev) in Cloudflare Pages → Settings → Variables and Secrets');
  process.exit(1);
}
// Cloudflare Pages always redirects /doctors.html → /doctors (and /x/index.html → /x/).
// Canonical links, the sitemap and our own links must use the final address, or every
// click costs a redirect and Google sees canonical URLs that redirect.
const PRETTY_URLS = process.env.PRETTY_URLS ? process.env.PRETTY_URLS === '1' : ON_CLOUDFLARE;
const ROOT_PAGES = 'doctors|appointments|staff|admin|claim|community|register-doctor';
const escRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Site path in its public form: '/doctors.html' → '/doctors' when PRETTY_URLS. */
const pub = (path) => (PRETTY_URLS ? path.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '') : path);

/** Rewrite links to the root .html pages in a finished HTML document (PRETTY_URLS only). */
function prettify(html) {
  if (!PRETTY_URLS) return html;
  return html
    .replace(new RegExp(`${escRe(SITE_URL)}/index\\.html`, 'g'), `${SITE_URL}/`)
    .replace(new RegExp(`${escRe(SITE_URL)}/(${ROOT_PAGES})\\.html`, 'g'), `${SITE_URL}/$1`)
    .replace(/href="\/?index\.html/g, 'href="/')
    .replace(new RegExp(`href="\\/?(${ROOT_PAGES})\\.html`, 'g'), 'href="/$1');
}
const API_URL = (process.env.API_URL || DEFAULT_API).replace(/\/$/, '');
const BUILD_DATE = new Date().toISOString().slice(0, 10);

// Copied to dist as-is. server/, scraper, .git, node_modules etc. are never published.
const PUBLISH = [
  'index.html', 'doctors.html', 'appointments.html', 'staff.html', 'admin.html', 'claim.html', 'community.html', 'register-doctor.html',
  'style.css', 'sw.js', '_headers', 'css', 'js', 'noor-academy', 'googleca0518415b2fcbac.html',
];

// ─────────────────────────────────────────────────────────────── helpers ──
const log = (...a) => console.log('[seo]', ...a);

/** Escape text for HTML element content and attribute values. Every piece of data goes through this. */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** JSON-LD in a <script> block: "<" escaped so data can never close the tag. */
const jsonLd = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;

export const slugify = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/** +923001234567 → 0300 1234567, +92512800500 → 051 2800500 (tel: links keep the +92 form). */
const fmtPhone = (e164) => {
  const n = String(e164).replace(/^\+92/, '');
  if (/^3\d{9}$/.test(n)) return `0${n.slice(0, 3)} ${n.slice(3)}`;
  const area = /^(21|22|41|42|51|52|55|61|71|81|91)/.test(n) ? n.slice(0, 2) : n.slice(0, 3);
  return `0${area} ${n.slice(area.length)}`;
};
/** "3 doctors (1 with online booking)" — never calls unverified directory profiles "verified". */
const doctorCount = (ds) => {
  if (!ds.length) return 'No doctors listed yet';
  const b = ds.filter((d) => d.bookable).length;
  if (b === ds.length) return plural(ds.length, 'PMDC-verified doctor') + ' with online booking';
  if (b === 0) return plural(ds.length, 'doctor');
  return `${plural(ds.length, 'doctor')} (${b} with online booking)`;
};
const anyBookable = (ds) => ds.some((d) => d.bookable);
const fmtFee = (n) => (n > 0 ? `PKR ${n.toLocaleString('en-PK')}` : 'Fee on request');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The free Render API can take ~60 s to wake up, so retry patiently. A failed build keeps the previous deploy live. */
async function getJson(path, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 90_000);
      const res = await fetch(API_URL + path, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= tries) throw new Error(`GET ${path} failed after ${tries} tries: ${err.message}`);
      log(`GET ${path} failed (${err.message}); retry ${i}/${tries - 1}`);
      await sleep(5000 * i);
    }
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const to12h = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

/** schema.org MedicalSpecialty values; specialties without a clear match are left out rather than guessed. */
const SCHEMA_SPECIALTY = {
  'general-physician': 'PrimaryCare', cardiologist: 'Cardiovascular', gynecologist: 'Gynecologic',
  pediatrician: 'Pediatric', dermatologist: 'Dermatology', neurologist: 'Neurologic', 'ent-specialist': 'Otolaryngologic',
  dentist: 'Dentistry', psychiatrist: 'Psychiatric', urologist: 'Urologic', gastroenterologist: 'Gastroenterologic',
  pulmonologist: 'Pulmonary', endocrinologist: 'Endocrine', nephrologist: 'Renal', oncologist: 'Oncologic',
  'general-surgeon': 'Surgical', physiotherapist: 'PhysicalTherapy', nutritionist: 'DietNutrition',
  rheumatologist: 'Rheumatologic', 'orthopedic-surgeon': 'Musculoskeletal',
};

/** "Gynecologist" → "Gynecologists", "ENT Specialist" → "ENT Specialists" */
const pluralSpecialty = (name) => (name.endsWith('s') ? name : `${name}s`);

// ────────────────────────────────────────────────────────────── layout ──
const NAV = `<nav class="navbar">
  <div class="container nav-inner">
    <a href="/" class="logo"><span class="logo-icon" aria-hidden="true">🏥</span>
      <span class="logo-text">DocBook <span class="logo-sub">Islamabad</span></span></a>
    <ul class="nav-links">
      <li><a href="/">Home</a></li>
      <li><a href="/doctors.html">Find Doctors</a></li>
      <li><a href="/islamabad/">Browse by Area</a></li>
      <li><a href="/appointments.html">My Appointments</a></li>
      <li><a href="/register-doctor.html" class="nav-cta">List Your Practice</a></li>
    </ul>
    <button class="hamburger" type="button" aria-label="Menu" aria-expanded="false" aria-controls="mobileMenu">☰</button>
  </div>
  <div class="mobile-menu" id="mobileMenu">
    <a href="/">Home</a><a href="/doctors.html">Find Doctors</a><a href="/islamabad/">Browse by Area</a>
    <a href="/appointments.html">My Appointments</a><a href="/register-doctor.html">List Your Practice</a>
  </div>
</nav>`;

/** The Contact column is taken verbatim from index.html, so contact details live in one place only. */
let contactBlock = '';
async function loadContactBlock() {
  const html = await readFile(join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<div class="footer-links">\s*<h4>Contact<\/h4>[\s\S]*?<\/ul>\s*<\/div>/);
  contactBlock = m ? m[0] : '';
}

function footer(popularLinks) {
  return `<footer class="footer">
  <div class="container footer-inner">
    <div class="footer-brand">
      <span class="logo-icon" aria-hidden="true">🏥</span>
      <span class="logo-text">DocBook <span class="logo-sub">Islamabad</span></span>
      <p>Doctor booking for Islamabad. Doctors with online booking have their PMDC registration checked by DocBook.</p>
    </div>
    <div class="footer-links"><h4>Quick Links</h4><ul>
      <li><a href="/doctors.html">Find Doctors</a></li>
      <li><a href="/islamabad/">Doctors by area &amp; specialty</a></li>
      <li><a href="/appointments.html">My Appointments</a></li>
      <li><a href="/register-doctor.html">List Your Practice</a></li>
    </ul></div>
    <div class="footer-links"><h4>Popular</h4><ul>${popularLinks}</ul></div>
    ${contactBlock}
  </div>
  <div class="footer-bottom"><p>© ${BUILD_DATE.slice(0, 4)} DocBook Islamabad. For emergencies call 1122 or go to the nearest emergency department.</p></div>
</footer>`;
}

function page({ path, title, description, h1, intro, body, ld = [], breadcrumbs, popular }) {
  const url = `${SITE_URL}${path}`;
  const crumbs = breadcrumbs.map((b, i) => (i === breadcrumbs.length - 1
    ? `<li aria-current="page">${esc(b.name)}</li>`
    : `<li><a href="${esc(b.path)}">${esc(b.name)}</a></li>`)).join('');
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: breadcrumbs.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: `${SITE_URL}${b.path}` })),
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${esc(url)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${esc(url)}" />
  <meta property="og:site_name" content="DocBook Islamabad" />
  <meta property="og:locale" content="en_PK" />
  <meta name="theme-color" content="#0ea5e9" />
  <meta name="docbook-api" content="${esc(API_URL)}" />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E🏥%3C/text%3E%3C/svg%3E" />
  <link rel="stylesheet" href="/style.css" />
  <link rel="stylesheet" href="/css/app.css" />
  <link rel="stylesheet" href="/css/seo.css" />
  ${[breadcrumbLd, ...ld].map(jsonLd).join('\n  ')}
</head>
<body>
${NAV}
<header class="page-header">
  <div class="container">
    <nav aria-label="Breadcrumb"><ol class="breadcrumbs">${crumbs}</ol></nav>
    <h1>${esc(h1)}</h1>
    ${intro ? `<p>${intro}</p>` : ''}
  </div>
</header>
<main class="container seo-main">
${body}
</main>
${footer(popular)}
<script type="module" src="/js/seo-page.js"></script>
</body>
</html>
`;
}

// ─────────────────────────────────────────────────────────── components ──
const callLink = (d) => {
  const ph = d.practices.find((p) => p.clinicFull?.phone)?.clinicFull.phone;
  return ph ? `<a class="btn-outline" href="tel:${esc(ph)}">📞 Call ${esc(fmtPhone(ph))}</a>` : '';
};
const claimLink = (d) => `<a class="btn-link small" href="/claim.html?doctor=${esc(d.id)}">Is this you? Claim, correct or remove this profile</a>`;

const avatarHtml = (d, cls = '') => `<span class="avatar avatar-initials seo-avatar ${cls}" aria-hidden="true" data-hue="${d.hue}">${esc(d.initials)}</span>`;

function doctorCard(d, { headingLevel = 'h3' } = {}) {
  const first = d.practices[0];
  const more = d.practices.length - 1;
  return `<article class="doctor-list-card seo-card">
    ${avatarHtml(d)}
    <div class="list-info">
      <${headingLevel}><a href="${esc(d.path)}">${esc(d.name)}</a>${d.verified ? ' <span class="verified" title="PMDC registration verified by DocBook">✔ PMDC verified</span>' : ''}</${headingLevel}>
      <div class="list-specialty">${esc(d.specialty)}</div>
      ${d.qualifications ? `<div class="list-qual">${esc(d.qualifications)}</div>` : ''}
      <div class="list-meta">
        ${d.experienceYears ? `<span>🩺 ${esc(d.experienceYears)} yrs experience</span>` : ''}
        <span>📍 ${esc(first.sector)}${first.hospital ? ` · ${esc(first.hospital)}` : ''}</span>
        <span>🏥 ${esc(first.clinic)}</span>
        ${more > 0 ? `<span class="muted">+${more} more clinic${more > 1 ? 's' : ''}</span>` : ''}
      </div>
    </div>
    <div class="list-actions">
      <div class="list-fee">${d.minFeePkr > 0 ? `From ${esc(fmtFee(d.minFeePkr))}` : 'Fee on request'}</div>
      ${d.bookable
        ? `<button type="button" class="btn-primary" data-book="${esc(d.id)}">Book appointment</button>`
        : `<span class="directory-badge" title="Listed from public information">Not on online booking yet</span>${callLink(d)}`}
      <a class="btn-link" href="${esc(d.path)}">View profile</a>
    </div>
  </article>`;
}

function faqBlock(faqs) {
  return `<section class="seo-section" aria-labelledby="faq-title">
  <h2 id="faq-title">Frequently asked questions</h2>
  ${faqs.map((f) => `<details class="faq"><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ')}
</section>`;
}

const faqLd = (faqs) => ({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
});

const itemListLd = (doctors) => ({
  '@context': 'https://schema.org', '@type': 'ItemList', numberOfItems: doctors.length,
  itemListElement: doctors.map((d, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE_URL}${d.path}`, name: d.name })),
});

function linkGrid(title, links) {
  if (!links.length) return '';
  return `<section class="seo-section"><h2>${esc(title)}</h2><ul class="link-grid">
  ${links.map((l) => `<li><a href="${esc(l.path)}">${esc(l.label)}</a>${l.count != null ? ` <span class="muted">(${l.count})</span>` : ''}</li>`).join('\n  ')}
</ul></section>`;
}

/** FAQ answers are computed from live data, so they are always true for the page they sit on. */
function listingFaqs({ what, where, doctors }) {
  const fees = doctors.map((d) => d.minFeePkr).filter((f) => f > 0).sort((a, b) => a - b);
  const female = doctors.filter((d) => d.gender === 'female').length;
  const sectors = [...new Set(doctors.flatMap((d) => d.practices.map((p) => p.sector)))].sort();
  const faqs = [
    { q: `How many ${what} are available ${where} on DocBook?`,
      a: `${doctorCount(doctors)} ${doctors.length === 1 ? 'is' : 'are'} currently listed ${where}.` },
  ];
  if (fees.length) {
    faqs.push({ q: `What is the consultation fee for ${what} ${where}?`,
      a: fees[0] === fees[fees.length - 1]
        ? `The listed consultation fee is ${fmtFee(fees[0])}, paid at the clinic.`
        : `Listed consultation fees range from ${fmtFee(fees[0])} to ${fmtFee(fees[fees.length - 1])}, paid at the clinic.` });
  }
  faqs.push({ q: `Are female doctors available ${where}?`,
    a: female ? `Yes. ${plural(female, 'female doctor')} ${female === 1 ? 'is' : 'are'} listed here; you can filter by doctor's gender on the search page.`
      : 'Not at the moment. You can filter by doctor\'s gender on the search page to see female doctors in nearby sectors.' });
  if (sectors.length > 1) faqs.push({ q: `Which sectors do these doctors practise in?`, a: `${sectors.join(', ')}.` });
  faqs.push({ q: 'How do I book an appointment?',
    a: anyBookable(doctors)
      ? 'For doctors with online booking: choose a free time slot and confirm with your mobile number. You get an SMS code to sign in and SMS reminders before your visit. For other doctors, call the clinic number shown. You pay the fee at the clinic.'
      : 'These doctors are not on online booking yet. Call the clinic number shown on each profile to book. You pay the fee at the clinic.' });
  return faqs;
}

// ───────────────────────────────────────────────────────────────── main ──
async function loadData() {
  log(`API ${API_URL}`);
  const ref = await getJson('/v1/reference');
  const summaries = [];
  for (let p = 1; p <= 20; p++) {
    const res = await getJson(`/v1/doctors?pageSize=50&page=${p}&sort=experience`);
    summaries.push(...res.doctors);
    if (p * 50 >= res.total) break;
    if (p === 20) log('WARNING: more than 1000 doctors; only the first 1000 get pages. Raise the API page limit.');
  }
  const details = await mapLimit(summaries, 4, (s) => getJson(`/v1/doctors/${s.id}`));
  const sectorByCode = new Map(ref.sectors.map((s) => [s.code, s]));
  const hospitalByShort = new Map(ref.hospitals.map((h) => [h.shortName, h]));

  const doctors = details.map((d, i) => {
    const s = summaries[i];
    const firstSector = d.practices[0]?.clinic.sector ?? '';
    const slug = slugify(`${d.name.replace(/^dr\.?\s+/i, 'dr ')} ${d.specialty} ${firstSector}`) + `-${d.id.slice(0, 8)}`;
    let hash = 0;
    for (const ch of d.name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
    return {
      ...d,
      path: `/doctor/${slug}/`,
      minFeePkr: s.minFeePkr,
      bookable: s.bookable !== false,
      initials: d.name.replace(/^dr\.?\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase(),
      hue: Math.abs(hash) % 360,
      practices: d.practices.map((p) => ({
        ...p, clinic: p.clinic.name, clinicFull: p.clinic, sector: p.clinic.sector, hospital: p.clinic.hospital,
      })),
    };
  }).filter((d) => d.practices.length);

  return { ref, doctors, sectorByCode, hospitalByShort };
}

function buildPages({ ref, doctors, sectorByCode, hospitalByShort }) {
  const pages = new Map(); // path -> html
  const spec = new Map();  // specialty slug -> { name, nameUr, doctors, sectors: Map(code -> doctors) }
  const hosp = new Map();  // hospital slug -> { h, doctors }

  for (const d of doctors) {
    if (!spec.has(d.specialtySlug)) {
      const r = ref.specialties.find((s) => s.slug === d.specialtySlug);
      spec.set(d.specialtySlug, { name: d.specialty, nameUr: r?.nameUr, doctors: [], sectors: new Map() });
    }
    const S = spec.get(d.specialtySlug);
    S.doctors.push(d);
    for (const code of new Set(d.practices.map((p) => p.sector))) {
      if (!S.sectors.has(code)) S.sectors.set(code, []);
      S.sectors.get(code).push(d);
    }
    for (const short of new Set(d.practices.map((p) => p.hospital).filter(Boolean))) {
      const h = hospitalByShort.get(short);
      if (!h) continue;
      if (!hosp.has(h.slug)) hosp.set(h.slug, { h, doctors: [] });
      hosp.get(h.slug).doctors.push(d);
    }
  }

  const specPath = (slug) => `/islamabad/${slug}/`;
  const sectorPath = (slug, code) => `/islamabad/${slug}/${slugify(code)}/`;
  const hospPath = (slug) => `/islamabad/hospital/${slug}/`;
  const sectorName = (code) => sectorByCode.get(code)?.name ?? code;

  // Footer "Popular": the largest real listing pages.
  const popularList = [
    ...[...spec.entries()].flatMap(([slug, S]) => [...S.sectors.entries()].map(([code, ds]) => ({
      path: sectorPath(slug, code), label: `${pluralSpecialty(S.name)} in ${code}`, n: ds.length }))),
    ...[...hosp.values()].map(({ h, doctors: ds }) => ({ path: hospPath(h.slug), label: `Doctors at ${h.shortName}`, n: ds.length })),
  ].sort((a, b) => b.n - a.n).slice(0, 5);
  const popular = [
    ...popularList.map((p) => `<li><a href="${esc(p.path)}">${esc(p.label)}</a></li>`),
    '<li><a href="/islamabad/">All specialties &amp; areas</a></li>',
  ].join('');

  const home = { name: 'Home', path: '/' };
  const isb = { name: 'Islamabad', path: '/islamabad/' };

  // ── Doctor profiles
  for (const d of doctors) {
    const S = spec.get(d.specialtySlug);
    const p0 = d.practices[0];
    const where = `${p0.sector}, Islamabad`;
    const feeText = d.minFeePkr > 0 ? ` Fee from ${fmtFee(d.minFeePkr)}.` : '';
    const practicesHtml = d.practices.map((p) => {
      const c = p.clinicFull;
      const hours = [...p.hours].sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.start.localeCompare(b.start));
      const mapQuery = c.lat && c.lng ? `${c.lat},${c.lng}` : `${c.name}, ${c.address}, Islamabad`;
      return `<section class="practice-card">
        <h3>${esc(c.name)}${c.hospital ? ` <span class="muted">· ${esc(c.hospital)}</span>` : ''}</h3>
        <p>📍 ${esc(c.address)} <span class="muted">(${esc(c.sector)})</span> · <a href="https://www.google.com/maps/search/?api=1&amp;query=${esc(encodeURIComponent(mapQuery))}" rel="noopener" target="_blank">Map</a></p>
        ${c.phone ? `<p>📞 <a href="tel:${esc(c.phone)}">${esc(fmtPhone(c.phone))}</a></p>` : ''}
        <p><strong>Consultation fee:</strong> ${esc(fmtFee(p.feePkr))} <span class="muted">(paid at the clinic)</span></p>
        ${hours.length ? `<table class="hours"><caption class="sr-only">Clinic hours</caption><tbody>
          ${hours.map((h) => `<tr><th scope="row">${WEEKDAYS[h.weekday]}</th><td>${esc(to12h(h.start))} – ${esc(to12h(h.end))}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted">Hours not published yet; call the clinic.</p>'}
        ${d.bookable ? `<button type="button" class="btn-primary" data-book="${esc(d.id)}">Book at this clinic</button>` : ''}
      </section>`;
    }).join('\n');

    const physicianLd = {
      '@context': 'https://schema.org', '@type': 'Physician', '@id': `${SITE_URL}${d.path}#physician`,
      name: d.name, url: `${SITE_URL}${d.path}`,
      ...(SCHEMA_SPECIALTY[d.specialtySlug] ? { medicalSpecialty: `https://schema.org/${SCHEMA_SPECIALTY[d.specialtySlug]}` } : {}),
      ...(d.about ? { description: d.about.slice(0, 500) } : {}),
      ...(d.photoUrl ? { image: d.photoUrl } : {}),
      ...(d.bookable ? { isAcceptingNewPatients: true } : {}),
      ...(d.minFeePkr > 0 ? { priceRange: fmtFee(d.minFeePkr) } : {}),
      address: {
        '@type': 'PostalAddress', streetAddress: p0.clinicFull.address, addressLocality: 'Islamabad',
        addressRegion: 'Islamabad Capital Territory', addressCountry: 'PK',
      },
      ...(p0.clinicFull.lat && p0.clinicFull.lng ? { geo: { '@type': 'GeoCoordinates', latitude: Number(p0.clinicFull.lat), longitude: Number(p0.clinicFull.lng) } } : {}),
      ...(p0.clinicFull.phone ? { telephone: p0.clinicFull.phone } : {}),
      ...(p0.hours.length ? {
        openingHoursSpecification: p0.hours.map((h) => ({
          '@type': 'OpeningHoursSpecification', dayOfWeek: `https://schema.org/${WEEKDAYS[h.weekday]}`, opens: h.start, closes: h.end,
        })),
      } : {}),
      ...(p0.hospital ? { hospitalAffiliation: { '@type': 'Hospital', name: hospitalByShort.get(p0.hospital)?.name ?? p0.hospital } } : {}),
    };

    pages.set(d.path, page({
      path: d.path,
      title: `${d.name}, ${d.specialty} in ${where} | ${d.bookable ? 'Book Online' : 'Clinic & Phone'} | DocBook`,
      description: (d.bookable
        ? `Book ${d.name}, ${d.specialty}${d.qualifications ? ` (${d.qualifications})` : ''} at ${p0.clinic}, ${where}.${feeText} PMDC-verified. See clinic hours and free slots.`
        : `${d.name}, ${d.specialty}${d.qualifications ? ` (${d.qualifications})` : ''} at ${p0.clinic}, ${where}.${feeText} Clinic address and phone.`).slice(0, 300),
      h1: d.name,
      intro: `${esc(d.specialty)}${S?.nameUr ? ` <span lang="ur" dir="rtl">(${esc(S.nameUr)})</span>` : ''} · ${esc(where)}`,
      breadcrumbs: [home, isb, { name: pluralSpecialty(d.specialty), path: specPath(d.specialtySlug) },
        { name: p0.sector, path: sectorPath(d.specialtySlug, p0.sector) }, { name: d.name, path: d.path }],
      ld: [physicianLd],
      popular,
      body: `<div class="profile-top">
  ${avatarHtml(d, 'avatar-lg')}
  <div>
    ${d.verified ? '<p class="verified">✔ PMDC registration verified by DocBook</p>' : ''}
    ${d.qualifications ? `<p><strong>Qualifications:</strong> ${esc(d.qualifications)}</p>` : ''}
    ${d.experienceYears ? `<p><strong>Experience:</strong> ${esc(d.experienceYears)} years</p>` : ''}
    <p><strong>Gender:</strong> ${d.gender === 'female' ? 'Female' : 'Male'} doctor</p>
    ${d.bookable ? `<button type="button" class="btn-primary" data-book="${esc(d.id)}">Book appointment</button>` : callLink(d)}
  </div>
</div>
${d.bookable ? '' : `<p class="directory-note">This profile is based on public information and has not been verified by DocBook. Online booking is not available yet, so please call the clinic to book. ${claimLink(d)}</p>`}
${d.about ? `<section class="seo-section"><h2>About ${esc(d.name)}</h2><p class="prose">${esc(d.about)}</p></section>` : ''}
<section class="seo-section"><h2>Where ${esc(d.name)} practises</h2>
${practicesHtml}
</section>
${linkGrid('Related', [
  { path: specPath(d.specialtySlug), label: `All ${pluralSpecialty(d.specialty)} in Islamabad` },
  ...d.practices.map((p) => ({ path: sectorPath(d.specialtySlug, p.sector), label: `${pluralSpecialty(d.specialty)} in ${p.sector}` })),
  ...d.practices.filter((p) => p.hospital && hospitalByShort.get(p.hospital)).map((p) => ({ path: hospPath(hospitalByShort.get(p.hospital).slug), label: `Doctors at ${p.hospital}` })),
].filter((l, i, a) => a.findIndex((x) => x.path === l.path) === i))}`,
    }));
  }

  // ── Specialty and specialty + sector listings
  for (const [slug, S] of spec) {
    const many = pluralSpecialty(S.name);
    const sectorLinks = [...S.sectors.entries()].sort((a, b) => b[1].length - a[1].length)
      .map(([code, ds]) => ({ path: sectorPath(slug, code), label: `${many} in ${code}`, count: ds.length }));
    const faqs = listingFaqs({ what: many.toLowerCase(), where: 'in Islamabad', doctors: S.doctors });
    pages.set(specPath(slug), page({
      path: specPath(slug),
      title: `${many} in Islamabad: ${anyBookable(S.doctors) ? 'Book Online, ' : ''}Fees & Clinics | DocBook`,
      description: `${doctorCount(S.doctors)}: ${many.toLowerCase()} in Islamabad${S.sectors.size ? ` across ${[...S.sectors.keys()].slice(0, 5).join(', ')}` : ''}. Compare fees and find clinic addresses and phone numbers.`,
      h1: `${many} in Islamabad`,
      intro: `${esc(doctorCount(S.doctors))}${S.nameUr ? ` · <span lang="ur" dir="rtl">${esc(S.nameUr)}</span>` : ''}`,
      breadcrumbs: [home, isb, { name: many, path: specPath(slug) }],
      ld: [itemListLd(S.doctors), faqLd(faqs)],
      popular,
      body: `${linkGrid('By sector', sectorLinks)}
<section class="seo-section"><h2>${esc(many)} in Islamabad</h2>
<div class="doctors-list">${S.doctors.map((d) => doctorCard(d)).join('\n')}</div></section>
${faqBlock(faqs)}`,
    }));

    for (const [code, ds] of S.sectors) {
      const path = sectorPath(slug, code);
      const name = sectorName(code);
      const where = `in ${code}, Islamabad`;
      const sfaqs = listingFaqs({ what: many.toLowerCase(), where, doctors: ds });
      const nearby = sectorLinks.filter((l) => l.path !== path).slice(0, 8);
      pages.set(path, page({
        path,
        title: `${many} in ${code} Islamabad: Fees${anyBookable(ds) ? ' & Online Booking' : ' & Clinics'} | DocBook`,
        description: `${plural(ds.length, `${S.name.toLowerCase()}`, many.toLowerCase())} ${where}${name !== code ? ` (${name})` : ''}. ${anyBookable(ds) ? 'Fees listed; book PMDC-verified doctors online with SMS reminders.' : 'Fees, clinic addresses and phone numbers.'}`,
        h1: `${many} in ${code}, Islamabad`,
        intro: `${esc(doctorCount(ds))} with clinics in ${esc(name)}`,
        breadcrumbs: [home, isb, { name: many, path: specPath(slug) }, { name: code, path }],
        ld: [itemListLd(ds), faqLd(sfaqs)],
        popular,
        body: `<section class="seo-section"><div class="doctors-list">${ds.map((d) => doctorCard(d, { headingLevel: 'h2' })).join('\n')}</div></section>
${linkGrid(`${many} in other sectors`, nearby)}
${faqBlock(sfaqs)}`,
      }));
    }
  }

  // ── Hospitals
  for (const [slug, { h, doctors: ds }] of hosp) {
    const path = hospPath(slug);
    const specs = [...new Set(ds.map((d) => d.specialty))].sort();
    const faqs = listingFaqs({ what: 'doctors', where: `at ${h.shortName}`, doctors: ds });
    pages.set(path, page({
      path,
      title: `${h.name} (${h.shortName}) Islamabad: Doctors${anyBookable(ds) ? ' & Online Booking' : ''} | DocBook`,
      description: `${plural(ds.length, 'doctor')} at ${h.name}${h.sector ? `, ${h.sector}` : ''}, Islamabad: ${specs.slice(0, 6).join(', ')}. Fees, clinic hours and phone numbers.`,
      h1: `Doctors at ${h.name}`,
      intro: `${h.sector ? `${esc(h.sector)}, ` : ''}Islamabad · ${esc(specs.join(', '))}`,
      breadcrumbs: [home, isb, { name: h.shortName, path }],
      ld: [itemListLd(ds), faqLd(faqs), {
        '@context': 'https://schema.org', '@type': 'Hospital', name: h.name, alternateName: h.shortName,
        address: { '@type': 'PostalAddress', addressLocality: 'Islamabad', addressRegion: 'Islamabad Capital Territory', addressCountry: 'PK' },
      }],
      popular,
      body: `<section class="seo-section"><div class="doctors-list">${ds.map((d) => doctorCard(d, { headingLevel: 'h2' })).join('\n')}</div></section>
${faqBlock(faqs)}`,
    }));
  }

  // ── Directory hub
  const specLinks = [...spec.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))
    .map(([slug, S]) => ({ path: specPath(slug), label: pluralSpecialty(S.name), count: S.doctors.length }));
  const areaLinks = [...spec.entries()].flatMap(([slug, S]) => [...S.sectors.entries()]
    .map(([code, ds]) => ({ path: sectorPath(slug, code), label: `${pluralSpecialty(S.name)} in ${code}`, count: ds.length })))
    .sort((a, b) => a.label.localeCompare(b.label));
  const hospLinks = [...hosp.values()].map(({ h, doctors: ds }) => ({ path: hospPath(h.slug), label: h.name, count: ds.length }));
  pages.set('/islamabad/', page({
    path: '/islamabad/',
    title: 'Doctors in Islamabad by Specialty, Sector & Hospital | DocBook',
    description: `Browse ${doctorCount(doctors)} in Islamabad by specialty, sector (F-8, G-9, I-8…) and hospital. See fees, clinic phones${anyBookable(doctors) ? ' and book online' : ''}.`,
    h1: 'Doctors in Islamabad',
    intro: `${esc(doctorCount(doctors))}, by specialty, sector and hospital.`,
    breadcrumbs: [home, isb],
    popular,
    body: doctors.length
      ? `${linkGrid('By specialty', specLinks)}\n${linkGrid('By hospital', hospLinks)}\n${linkGrid('By specialty and sector', areaLinks)}`
      : '<p>Doctors are being verified. <a href="/doctors.html">Search all doctors</a>.</p>',
  }));

  return { pages, popular };
}

async function copyStatic() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
  for (const item of PUBLISH) {
    await cp(join(ROOT, item), join(DIST, item), { recursive: true }).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
  }
}

/** Rewrite environment-specific values in the copied static files (never in the source). */
async function rewriteStatic({ popular }) {
  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!p.includes('noor-academy')) await walk(p); } else if (/\.(html|xml|txt)$|_headers$/.test(e.name)) files.push(p);
    }
  };
  await walk(DIST);
  for (const f of files) {
    let s = await readFile(f, 'utf8');
    const before = s;
    s = s.split(LEGACY_SITE).join(`${SITE_URL}/`);
    s = s.split('http://localhost:8080').join(API_URL).split(DEFAULT_API).join(API_URL);
    s = s.replace(/<!-- SEO:POPULAR -->[\s\S]*?<!-- \/SEO:POPULAR -->/, `<!-- SEO:POPULAR -->${popular}<!-- /SEO:POPULAR -->`);
    if (f.endsWith('.html')) s = prettify(s);
    if (s !== before) await writeFile(f, s);
  }
}

async function writeSitemapAndRobots(paths) {
  const staticPaths = ['/', '/doctors.html', '/community.html', '/register-doctor.html'].map(pub);
  const urls = [...staticPaths, ...paths].map((p) => `  <url><loc>${esc(SITE_URL + p)}</loc><lastmod>${BUILD_DATE}</lastmod></url>`);
  await writeFile(join(DIST, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  await writeFile(join(DIST, 'robots.txt'),
    `User-agent: *\nAllow: /\nDisallow: /staff\nDisallow: /admin\nDisallow: /claim\nDisallow: /appointments\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
}

async function main() {
  const started = Date.now();
  await loadContactBlock();
  const data = await loadData();
  log(`${data.doctors.length} listed doctors`);
  const { pages, popular } = buildPages(data);
  await copyStatic();
  await rewriteStatic({ popular });
  for (const [path, html] of pages) {
    const file = join(DIST, path, 'index.html');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, prettify(html));
  }
  await writeSitemapAndRobots([...pages.keys()].sort());
  log(`wrote ${pages.size} pages + sitemap.xml + robots.txt to ${relative(ROOT, DIST)}/ in ${((Date.now() - started) / 1000).toFixed(1)}s (site ${SITE_URL}${PRETTY_URLS ? ', extensionless URLs' : ''})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => { console.error('[seo] BUILD FAILED:', err.message); process.exit(1); });
}

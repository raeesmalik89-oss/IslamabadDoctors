// Safe DOM helpers.
//
// The old app built HTML strings from scraped data and patient input
// (`innerHTML = \`<h3>${d.name}</h3>\``). Any doctor name or visit reason
// containing <img src=x onerror=…> ran as code — in the ADMIN's browser for
// bookings. Here every piece of data becomes a text node; there is no code
// path that turns data into markup.

const SAFE_URL = /^(https:|http:|mailto:|tel:|\.{0,2}\/|[\w-]+\.html|#|\?)/i;

/**
 * h('div', { class: 'card', onclick: fn, dataset: { id } }, 'text', childNode, [more])
 * Strings are always inserted as text, never parsed as HTML.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'href' || key === 'src' || key === 'action') {
      const v = String(value);
      if (SAFE_URL.test(v)) el.setAttribute(key, v);   // blocks javascript:, data: etc.
    } else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

function append(parent, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    parent.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

/** Lightweight initials avatar: no third-party image request (privacy + saves data on mobile). */
export function avatar(name, photoUrl, size = 64) {
  if (photoUrl && photoUrl.startsWith('https://')) {
    return h('img', { class: 'avatar', src: photoUrl, alt: '', width: size, height: size, loading: 'lazy', decoding: 'async' });
  }
  const initials = String(name || '?').replace(/^dr\.?\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
  let hash = 0;
  for (const ch of String(name)) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return h('span', {
    class: 'avatar avatar-initials', 'aria-hidden': 'true',
    style: { width: `${size}px`, height: `${size}px`, background: `hsl(${hue} 55% 42%)`, fontSize: `${Math.round(size / 2.6)}px` },
  }, initials);
}

export function toast(message, type = '') {
  let t = document.getElementById('toast');
  if (!t) { t = h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
  t.textContent = message;
  t.className = `toast show ${type}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { t.className = 'toast'; }, 4500);
}

const pkr = new Intl.NumberFormat('en-PK');
export const formatFee = (fee) => (fee > 0 ? `PKR ${pkr.format(fee)}` : 'Fee on request');

const TZ = 'Asia/Karachi';
export const formatDateTime = (iso) => new Intl.DateTimeFormat('en-PK', {
  timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
}).format(new Date(iso));
export const formatDay = (ymd) => new Intl.DateTimeFormat('en-PK', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
  .format(new Date(`${ymd}T00:00:00Z`));

/** Today's date in Islamabad as YYYY-MM-DD (the old code used UTC, so before 5am PKT "today" was yesterday). */
export const todayInIslamabad = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/** Offline banner shared by all pages. */
export function watchConnectivity() {
  const banner = h('div', { class: 'offline-banner', role: 'status', hidden: true },
    "You're offline — showing saved results. Booking will work once you reconnect.");
  document.body.prepend(banner);
  const update = () => { banner.hidden = navigator.onLine; document.body.classList.toggle('is-offline', !navigator.onLine); };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

export function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // Resolved from this module, so /doctor/…/ pages register the root worker (scope /), not /doctor/…/sw.js.
    navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => { /* non-fatal */ });
  }
}

export function setupMobileMenu() {
  const btn = document.querySelector('.hamburger');
  const menu = document.getElementById('mobileMenu');
  btn?.addEventListener('click', () => {
    const open = menu?.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(Boolean(open)));
  });
}

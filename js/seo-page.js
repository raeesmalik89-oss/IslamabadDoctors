// Script for the pre-built SEO pages (/doctor/…, /islamabad/…).
// The pages are complete without JavaScript (Google reads the HTML); this only
// adds the booking dialog, avatar colours and the mobile menu.
import { openBooking } from './booking.js';
import { setupMobileMenu, watchConnectivity } from './dom.js';

setupMobileMenu();
watchConnectivity();

// Colours are set from JS because the strict CSP blocks inline style="" attributes.
for (const el of document.querySelectorAll('.seo-avatar[data-hue]')) {
  el.style.background = `hsl(${Number(el.dataset.hue) || 200} 55% 42%)`;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-book]');
  if (!btn) return;
  e.preventDefault();
  openBooking(btn.dataset.book);
});

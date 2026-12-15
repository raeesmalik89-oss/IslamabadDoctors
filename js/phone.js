// Browser copy of server/src/lib/phone.ts — keep the two in sync.
// Gives instant feedback while typing; the server re-validates everything.

// Mobile: 3XX + 7 digits. Network codes 30x–34x (Jazz, Zong, Warid, Ufone, Telenor) and 355 (SCO).
const MOBILE_RE = /^3(?:[0-4]\d|55)\d{7}$/;

// Landline area codes: 2-digit for big cities, 3-digit elsewhere.
const AREA_CODES_2 = new Set(['21', '22', '41', '42', '51', '52', '55', '61', '71', '81', '91']);

function toAsciiDigits(input) {
  return input
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)) // Extended Arabic-Indic (Urdu/Persian)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)); // Arabic-Indic
}

/** Strip formatting and the country/trunk prefix, returning the national significant number. */
function nationalSignificant(raw) {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  let s = toAsciiDigits(raw.trim());
  // Only digits, spaces, dashes, dots, parentheses and one leading + are acceptable input.
  if (!/^\+?[\d\s\-().]+$/.test(s)) return null;
  s = s.replace(/[\s\-().]/g, '');
  if (s.startsWith('+92')) s = s.slice(3);
  else if (s.startsWith('0092')) s = s.slice(4);
  else if (s.startsWith('+')) return null; // foreign number
  else if (s.startsWith('92') && (s.length === 12 || s.length === 11 || s.length === 13)) s = s.slice(2);
  else if (s.startsWith('0')) s = s.slice(1);
  return /^\d+$/.test(s) ? s : null;
}

export function parsePkPhone(raw) {
  const n = nationalSignificant(raw);
  if (!n) return null;

  if (MOBILE_RE.test(n)) {
    return { e164: `+92${n}`, national: `0${n}`, display: `0${n.slice(0, 3)} ${n.slice(3)}`, kind: 'mobile' };
  }

  // Landline / UAN: area code + subscriber. 9–11 national digits.
  if (n.length >= 9 && n.length <= 11 && !n.startsWith('3')) {
    const area = AREA_CODES_2.has(n.slice(0, 2)) ? n.slice(0, 2) : n.slice(0, 3);
    const subscriber = n.slice(area.length);
    const isUan = subscriber.startsWith('111') && subscriber.length === 9;
    if (isUan || (subscriber.length >= 5 && subscriber.length <= 8)) {
      return { e164: `+92${n}`, national: `0${n}`, display: `0${area} ${subscriber}`, kind: 'landline' };
    }
  }
  return null;
}

/** Strict: only mobiles (OTP and SMS reminders cannot go to a landline). */
export function parsePkMobile(raw) {
  const p = parsePkPhone(raw);
  return p && p.kind === 'mobile' ? p : null;
}

/** Mask for logs, admin lists and SMS-less contexts: +92300•••4567 */
export function maskPhone(e164) {
  return e164.length > 8 ? `${e164.slice(0, 6)}•••${e164.slice(-4)}` : '•••';
}

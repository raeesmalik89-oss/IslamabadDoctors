// DocBook API client.
//
// - Access token lives in memory only (never localStorage, so XSS can't harvest it).
// - Refresh token is an httpOnly cookie the browser sends to /auth/refresh.
// - Every request has a timeout; idempotent requests retry with backoff on
//   flaky mobile connections (2G/3G handovers, load-shedding router reboots).
// - Booking POSTs carry an Idempotency-Key, so a retry can never double-book.

const API_BASE = (document.querySelector('meta[name="docbook-api"]')?.content || 'http://localhost:8080').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields || [];
  }
  get isNetwork() { return this.status === 0; }
}

let accessToken = null;
let accessExpiresAt = 0;
let currentUser = null;
let refreshInFlight = null;
const listeners = new Set();
const authChannel = 'BroadcastChannel' in window ? new BroadcastChannel('docbook-auth') : null;

function setSession(data) {
  accessToken = data?.accessToken ?? null;
  accessExpiresAt = data ? Date.now() + (data.expiresIn - 30) * 1000 : 0;
  const prev = currentUser?.id;
  currentUser = data?.user ?? null;
  if (prev !== currentUser?.id) listeners.forEach((fn) => fn(currentUser));
}

// Logging out in one tab logs out every tab.
authChannel?.addEventListener('message', (e) => { if (e.data === 'logout') setSession(null); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE_STATUS = new Set([502, 503, 504]);

async function request(path, { method = 'GET', body, headers = {}, auth = false, retries, timeoutMs = 15000, signal } = {}) {
  const isIdempotent = method === 'GET' || Boolean(headers['Idempotency-Key']);
  const maxRetries = retries ?? (isIdempotent ? 3 : 0);

  for (let attempt = 0; ; attempt++) {
    if (auth) await ensureAccessToken();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort('timeout'), timeoutMs);
    signal?.addEventListener('abort', () => ctrl.abort('cancelled'), { once: true });
    let res;
    try {
      res = await fetch(API_BASE + path, {
        method,
        credentials: path.startsWith('/auth/') ? 'include' : 'omit',
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (signal?.aborted) throw new ApiError(0, 'CANCELLED', 'Cancelled');
      if (attempt < maxRetries) { await sleep(400 * 2 ** attempt + Math.random() * 300); continue; }
      throw new ApiError(0, 'NETWORK', navigator.onLine
        ? 'The server is not responding. Please check your connection and try again.'
        : 'You are offline. Please reconnect and try again.');
    }
    clearTimeout(timer);

    if (res.status === 401 && auth && attempt === 0) {
      setSession(null);
      try { await refreshSession(); continue; } catch { /* fall through to error */ }
    }
    if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
      await sleep(400 * 2 ** attempt + Math.random() * 300);
      continue;
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const e = data?.error || {};
      throw new ApiError(res.status, e.code || 'HTTP_' + res.status, e.message || 'Something went wrong', e.fields);
    }
    return data;
  }
}

/** Single-flight: five components asking for a token at once cause one refresh call. */
export function refreshSession() {
  refreshInFlight ??= (async () => {
    for (let i = 0; i < 2; i++) {
      try {
        const data = await request('/auth/refresh', { method: 'POST', headers: { 'X-DocBook-CSRF': '1' }, retries: 1 });
        setSession(data);
        return currentUser;
      } catch (err) {
        if (err.code === 'REFRESH_RACE') { await sleep(300); continue; }  // another tab rotated first
        setSession(null);
        throw err;
      }
    }
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in');
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

async function ensureAccessToken() {
  if (accessToken && Date.now() < accessExpiresAt) return;
  await refreshSession();
}

export const api = {
  get: (path, opts) => request(path, { ...opts, method: 'GET' }),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body }),
  put: (path, body, opts) => request(path, { ...opts, method: 'PUT', body }),
};

export const session = {
  user: () => currentUser,
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  /** Try to resume a previous login silently (cookie). Never throws. */
  async restore() {
    try { return await refreshSession(); } catch { return null; }
  },
  requestOtp: (phone) => api.post('/auth/otp/request', { phone }, { retries: 0 }),
  /** Staff step 1: password. Returns an SMS challenge for step 2 (verifyOtp). */
  staffLogin: (email, password) => api.post('/auth/staff/login', { email, password }, { retries: 0 }),
  async verifyOtp(challengeId, code, fullName) {
    const data = await api.post('/auth/otp/verify', { challengeId, code, ...(fullName ? { fullName } : {}) }, { retries: 0 });
    setSession(data);
    return currentUser;
  },
  async logout() {
    try { await api.post('/auth/logout', undefined, { headers: { 'X-DocBook-CSRF': '1' } }); } catch { /* best effort */ }
    setSession(null);
    authChannel?.postMessage('logout');
  },
};

export const authed = {
  get: (path, opts) => request(path, { ...opts, method: 'GET', auth: true }),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body, auth: true }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body, auth: true }),
  put: (path, body, opts) => request(path, { ...opts, method: 'PUT', body, auth: true }),
};

// Reference data rarely changes: keep a copy for instant first paint on slow connections.
export async function getReference() {
  const KEY = 'docbook.reference.v1';
  try {
    const cached = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (cached && Date.now() - cached.at < 24 * 3600 * 1000) {
      api.get('/v1/reference').then((fresh) => localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data: fresh }))).catch(() => {});
      return cached.data;
    }
  } catch { /* storage unavailable (private mode): fall through */ }
  const data = await api.get('/v1/reference');
  try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data })); } catch { /* ignore */ }
  return data;
}

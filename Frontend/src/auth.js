const api = (import.meta.env?.VITE_API_URL || '').trim().replace(/\/+$/, '');
const key = 'lsr.session';
const flowKey = 'lsr.login';
const valid = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);

const sidKey = 'lsr.sessionId';
const lastKey = 'lsr.lastSession';
const expiryKey = 'lsr.expiresAt';
let inflight;
function authBase() {
  return /(^|\.)lsreborn\.in$|\.netlify\.app$/.test(window.location.hostname) ? '' : api;
}
export function sessionId() {
  return sessionStorage.getItem(sidKey) || '';
}
function lastSession() {
  try { return localStorage.getItem(lastKey); } catch { return null; }
}
function clearSession(sid) {
  if (sid !== sessionId()) return;
  sessionStorage.removeItem(key);
  sessionStorage.removeItem(sidKey);
  sessionStorage.removeItem(expiryKey);
  try {
    if (lastSession() === sid) localStorage.removeItem(lastKey);
  } catch { /* A tab can remain independent without persistent storage. */ }
}
function remember(result, newLogin = false) {
  const sid = result?.sessionId;
  if (!valid(sid) || !/^[\w-]+\.[\w-]+\.[\w-]{43}$/.test(result?.token) ||
      !Number.isSafeInteger(result.expiresAt)) throw new Error('Invalid session response');
  sessionStorage.setItem(sidKey, sid);
  sessionStorage.setItem(key, result.token);
  sessionStorage.setItem(expiryKey, String(result.expiresAt));
  if (newLogin) {
    // Only a public selector persists. The rotating secret is an HttpOnly cookie.
    try { localStorage.setItem(lastKey, sid); } catch { /* Tab-only storage. */ }
  }
  return result.token;
}
async function rotate(sid) {
  for (let attempt = 0; attempt < 4 && sid === sessionId(); attempt++) {
    const res = await fetch(authBase() + '/api/auth/refresh', {
      method: 'POST', credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(75000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid }),
    });
    if (res.status === 409) {
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
      continue;
    }
    if (res.status === 401) { clearSession(sid); return ''; }
    if (!res.ok) throw new Error('Could not renew sign-in. Please retry.');
    const data = await res.json();
    if (sessionId() !== sid || data.sessionId !== sid) return '';
    return remember(data);
  }
  throw new Error('Could not renew sign-in. Please retry.');
}
async function access() {
  const sid = sessionId();
  if (!sid || (getAuthToken() && Number(sessionStorage.getItem(expiryKey)) > Date.now() + 60000)) return getAuthToken();
  if (inflight?.sid === sid) return inflight.promise;
  const job = { sid, promise: rotate(sid) };
  inflight = job;
  try { return await job.promise; } finally { if (inflight === job) inflight = null; }
}
// Refresh before sending the request. Never replay a write on a timeout.
export async function authFetch(url, options = {}) {
  const auth = options.headers?.Authorization;
  if (!auth?.startsWith('Bearer ') || !sessionId()) return fetch(url, options);
  const sid = sessionId();
  const token = await access();
  if (!token || sessionId() !== sid) return new Response(null, { status: 401 });
  return fetch(url, { ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token } });
}
export function getAuthToken() {
  try {
    return sessionStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function startDiscordLogin(page) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(flowKey, JSON.stringify({ page, verifier }));
  const params = new URLSearchParams({ origin: window.location.origin, challenge: base64url(new Uint8Array(digest)) });
  window.location.assign(`${api}/api/auth/discord?${params}`);
}

async function request(path, options) {
  const response = await fetch(`${path === 'exchange' ? authBase() : api}/api/auth/${path}`, {
    cache: 'no-store', signal: AbortSignal.timeout(75000), ...options,
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Sign-in is temporarily unavailable. Please retry.');
  return response.json();
}

export async function currentUser() {
  const last = lastSession();
  if (!sessionId() && !getAuthToken() && valid(last)) sessionStorage.setItem(sidKey, last);
  const token = await access();
  if (!token) return null;
  const user = await request('me', { headers: { Authorization: `Bearer ${token}` } });
  // A late response after sign-out must not restore a previous user.
  if (getAuthToken() !== token) return null;
  if (!user) {
    clearSession(sessionId());
    return null;
  }
  if (!user.id || !Array.isArray(user.roles)) throw new Error('Invalid sign-in response');
  return user;
}

async function completeLogin() {
  // Previous versions left a JWT in localStorage and the query string. Never reuse it.
  try {
    localStorage.removeItem('authToken');
    localStorage.removeItem('token');
  } catch { /* Private browsing may disable localStorage. */ }
  const url = new URL(window.location.href);
  const ticket = new URLSearchParams(url.hash.slice(1)).get('ticket');
  const status = url.searchParams.get('login');
  const legacy = url.searchParams.has('token');
  if (ticket !== null || status || legacy) {
    url.searchParams.delete('token');
    url.searchParams.delete('login');
    url.hash = '';
    window.history.replaceState({}, '', url.pathname + url.search);
    const flow = JSON.parse(sessionStorage.getItem(flowKey) || 'null');
    sessionStorage.removeItem(flowKey);
    if (status === 'cancelled') return { notice: 'Discord sign-in cancelled.' };
    if (status === 'unavailable') return { notice: 'Discord could not complete sign-in. Please retry.' };
    if (!valid(ticket) || !valid(flow?.verifier)) return { notice: 'Sign-in expired. Please log in again.' };
    const result = await request('exchange', {
      credentials: 'include',
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket, verifier: flow.verifier }),
    });
    if (result?.sessionId) {
      remember(result, true);
      return { page: flow.page };
    }
    if (!valid(result?.token)) return { notice: 'Sign-in expired. Please log in again.' };
    sessionStorage.setItem(key, result.token);
    return { page: flow.page };
  }
  return {};
}

let login;
export function finishDiscordLogin() {
  // React StrictMode mounts effects twice. Consume the one-use ticket exactly once.
  login ??= completeLogin();
  return login;
}

export async function signOut() {
  const token = getAuthToken();
  const sid = sessionId();
  try {
    clearSession(sid);
    sessionStorage.removeItem(flowKey);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const name = sessionStorage.key(i);
      if (name?.startsWith('lsr.draft.')) sessionStorage.removeItem(name);
    }
  } catch { /* Continue revoking the token if storage becomes unavailable. */ }
  if (!token && !sid) return;
  const response = await fetch(authBase() + '/api/auth/logout', {
    credentials: 'include', body: JSON.stringify({ sessionId: sid || undefined }),
    method: 'POST', keepalive: true, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Sign-out not confirmed');
}

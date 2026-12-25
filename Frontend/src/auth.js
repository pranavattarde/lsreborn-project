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
  try { return sessionStorage.getItem(sidKey) || ''; } catch { return ''; }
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
export function hasSession() {
  return Boolean(getAuthToken() || sessionId() || valid(lastSession()));
}
export function serviceMessage(response, data, fallback) {
  const delay = Math.ceil(Number(response.headers?.get('Retry-After') || data?.retryAfter));
  const reference = /^[a-f0-9]{12}$/.test(data?.incident || '') ? ' Reference ' + data.incident + '.' : '';
  const retry = (delay > 0 && delay < 3600 ? ' Try again in ' + delay + (delay === 1 ? ' second.' : ' seconds.') : ' Try again shortly.') + reference;
  if (response.status === 429) return 'Too many requests.' + retry;
  if (data?.code === 'discord_unavailable') return 'Discord membership verification is temporarily unavailable.' + retry;
  if (data?.code === 'session_store_unavailable') return 'The sign-in service is temporarily unavailable.' + retry;
  if (response.status === 401) return 'Your session has expired. Please sign in again.';
  return typeof data?.message === 'string' ? data.message : fallback;
}
async function authError(response) {
  const data = await response.json().catch(() => null);
  return Object.assign(new Error(serviceMessage(response, data, 'Sign-in is temporarily unavailable. Please retry.')), {
    status: response.status, code: data?.code, auth: true
  });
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
    if (!res.ok) throw await authError(res);
    const data = await res.json();
    if (sessionId() !== sid) return '';
    if (data.sessionId !== sid) throw new Error('Invalid sign-in response');
    return remember(data);
  }
  throw new Error('Could not renew sign-in. Please retry.');
}
async function access(force = false) {
  const sid = sessionId();
  if (!sid) return getAuthToken();
  if (inflight?.sid === sid) return inflight.promise;
  if (!force && getAuthToken() && Number(sessionStorage.getItem(expiryKey)) > Date.now() + 60000) return getAuthToken();
  // Tabs share a rotating HttpOnly cookie, but each keeps its own access token.
  const locks = globalThis.navigator?.locks;
  const renew = () => sessionId() === sid ? rotate(sid) : '';
  const job = { sid, promise: locks?.request ? locks.request('lsr.refresh.' + sid, renew) : renew() };
  inflight = job;
  try { return await job.promise; }
  catch (err) {
    if (err.auth) throw err;
    throw Object.assign(new Error('Session renewal was interrupted. Please retry.'), { auth: true });
  } finally { if (inflight === job) inflight = null; }
}
// The middleware marks requests rejected before a write handler ran.
// A missing response, timeout or server error is never a reason to replay it.
export async function authFetch(url, options = {}) {
  const auth = options.headers?.Authorization;
  if (!auth?.startsWith('Bearer ') || !sessionId()) return fetch(url, options);
  const sid = sessionId();
  const token = await access();
  if (!token || sessionId() !== sid) return new Response(null, { status: 401 });
  const send = value => fetch(url, { ...options, headers: { ...options.headers, Authorization: 'Bearer ' + value } });
  const response = await send(token);
  if (response.status !== 401 || options.signal?.aborted || sessionId() !== sid) return response;
  const read = ['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase());
  if (!read && (typeof options.body !== 'string' ||
      (await response.clone().json().catch(() => null))?.code !== 'session_expired')) return response;
  if (options.signal?.aborted || sessionId() !== sid) return response;
  // Another request may have already replaced our expired token.
  const next = token === getAuthToken() ? await access(true) : getAuthToken();
  if (!next || sessionId() !== sid || options.signal?.aborted) return response;
  return send(next);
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
  const hash = page === 'pd' && /^#(?:management|roster|operations|mdt)(?:\?[\w=&-]{1,160})?$/.test(window.location.hash)
    ? window.location.hash : '';
  sessionStorage.setItem(flowKey, JSON.stringify({ page, verifier, hash }));
  const params = new URLSearchParams({ origin: window.location.origin, challenge: base64url(new Uint8Array(digest)) });
  window.location.assign(`${api}/api/auth/discord?${params}`);
}

async function request(path, options) {
  const send = path === 'exchange' ? fetch : authFetch;
  const response = await send(`${path === 'exchange' ? authBase() : api}/api/auth/${path}`, {
    cache: 'no-store', signal: AbortSignal.timeout(75000), ...options,
  });
  if (response.status === 401) return null;
  if (!response.ok) throw await authError(response);
  return response.json();
}

export async function currentUser({ refreshRoles = false } = {}) {
  const last = lastSession();
  if (!sessionId() && !getAuthToken() && valid(last)) sessionStorage.setItem(sidKey, last);
  const token = await access();
  if (!token) return null;
  const sid = sessionId();
  const user = await request(refreshRoles ? 'me?refresh=1' : 'me', { headers: { Authorization: `Bearer ${token}` } });
  // Access tokens can rotate during the request. Compare the stable session.
  if (sid ? sessionId() !== sid : getAuthToken() !== token) return null;
  if (!user) {
    if (sid) throw new Error('Sign-in could not be verified. Please retry.');
    clearSession(sid);
    return null;
  }
  if (!user.id || !Array.isArray(user.roles)) throw new Error('Invalid sign-in response');
  return user;
}

function loginFlow() {
  try { return JSON.parse(sessionStorage.getItem(flowKey) || 'null'); } catch { return null; }
}
export function pendingLogin() {
  return valid(loginFlow()?.ticket);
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
  let flow = loginFlow();
  if (ticket !== null || status || legacy) {
    url.searchParams.delete('token');
    url.searchParams.delete('login');
    url.hash = '';
    window.history.replaceState({}, '', url.pathname + url.search);
    sessionStorage.removeItem(flowKey);
    if (status === 'cancelled') return { notice: 'Discord sign-in cancelled.' };
    if (status === 'unavailable') return { notice: 'Discord could not complete sign-in. Please retry.' };
    if (!valid(ticket) || !valid(flow?.verifier)) return { notice: 'Sign-in expired. Please log in again.' };
    // A temporary backend failure should not throw away a still-usable callback.
    // Keep the short-lived ticket tab-local, off the URL and out of localStorage.
    flow = { ...flow, ticket, until: Date.now() + 90_000 };
    sessionStorage.setItem(flowKey, JSON.stringify(flow));
  }
  if (flow?.ticket) {
    if (!valid(flow.ticket) || !valid(flow.verifier) || !(flow.until > Date.now())) {
      sessionStorage.removeItem(flowKey);
      return { notice: 'Sign-in expired. Please log in again.' };
    }
    const result = await request('exchange', {
      credentials: 'include',
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: flow.ticket, verifier: flow.verifier }),
    });
    if (loginFlow()?.ticket !== flow.ticket) return {};
    sessionStorage.removeItem(flowKey);
    if (result?.sessionId) {
      remember(result, true);
      return { page: flow.page, hash: flow.hash };
    }
    if (!valid(result?.token)) return { notice: 'Sign-in expired. Please log in again.' };
    clearSession(sessionId());
    sessionStorage.setItem(key, result.token);
    return { page: flow.page, hash: flow.hash };
  }
  return {};
}

let login;
export function finishDiscordLogin() {
  // React StrictMode mounts effects twice. Consume the one-use ticket exactly once.
  login ??= completeLogin().finally(() => { login = null; });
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

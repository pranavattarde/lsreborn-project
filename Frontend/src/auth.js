const api = (import.meta.env?.VITE_API_URL || '').trim().replace(/\/+$/, '');
const key = 'lsr.session';
const flowKey = 'lsr.login';
const valid = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);

// Render and Netlify are separate sites. Keep the opaque credential scoped to
// this tab, independent of third-party cookies and of other users' tabs.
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
  const response = await fetch(`${api}/api/auth/${path}`, {
    cache: 'no-store', signal: AbortSignal.timeout(75000), ...options,
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Sign-in is temporarily unavailable. Please retry.');
  return response.json();
}

export async function currentUser() {
  const token = getAuthToken();
  if (!token) return null;
  const user = await request('me', { headers: { Authorization: `Bearer ${token}` } });
  // A late response after sign-out must not restore a previous user.
  if (getAuthToken() !== token) return null;
  if (!user) {
    sessionStorage.removeItem(key);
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
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket, verifier: flow.verifier }),
    });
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
  try {
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(flowKey);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const name = sessionStorage.key(i);
      if (name?.startsWith('lsr.draft.')) sessionStorage.removeItem(name);
    }
  } catch { /* Continue revoking the token if storage becomes unavailable. */ }
  if (!token) return;
  const response = await fetch(`${api}/api/auth/logout`, {
    method: 'POST', keepalive: true, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Sign-out not confirmed');
}

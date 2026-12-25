import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { authFetch, currentUser, finishDiscordLogin, getAuthToken, hasSession, pendingLogin, sessionId, signOut, startDiscordLogin } from '../src/auth.js';

function storage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => Array.from(map.keys())[index] ?? null,
    getItem: key => map.get(key) || null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
}

test('Discord callback survives double mount, network errors and refresh without persistent login data', async t => {
  const origin = 'https://app.example.test';
  let target;
  const location = { origin, assign: href => { target = new URL(href, origin); } };
  const history = { replaceState: (_, __, path) => { location.href = new URL(path, origin).href; } };
  Object.defineProperties(globalThis, {
    window: { value: { location, history }, configurable: true },
    localStorage: { value: storage(), configurable: true },
    sessionStorage: { value: storage(), configurable: true },
  });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  localStorage.setItem('authToken', 'old-session');
  await startDiscordLogin('queue');
  assert.equal(target.pathname, '/api/auth/discord');
  assert.equal(target.searchParams.get('origin'), origin);
  const ticket = randomBytes(32).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  location.href = origin + '/#ticket=' + ticket;
  let exchanges = 0;
  let status = 503;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/exchange')) {
      exchanges++;
      const body = JSON.parse(options.body);
      assert.equal(body.ticket, ticket);
      assert.equal(createHash('sha256').update(body.verifier).digest('base64url'), target.searchParams.get('challenge'));
      return Response.json({ token });
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    if (url.endsWith('/logout')) return new Response(null, { status: 204 });
    return Response.json({ id: '123', roles: [] }, { status });
  });
  const [result] = await Promise.all([finishDiscordLogin(), finishDiscordLogin()]);
  assert.equal(result.page, 'queue');
  assert.equal(exchanges, 1);
  assert.equal(location.href, origin + '/');
  assert.equal(localStorage.getItem('authToken'), null);
  await assert.rejects(currentUser());
  assert.equal(getAuthToken(), token);
  status = 200;
  const refreshed = await import('../src/auth.js?refresh');
  assert.equal((await refreshed.currentUser()).id, '123');
  sessionStorage.setItem('lsr.draft.123.whitelist', 'fictional backstory');
  sessionStorage.setItem('lsr.draft.123.pd', 'fictional answers');
  sessionStorage.setItem('unrelated', 'keep');
  await signOut();
  assert.equal(getAuthToken(), '');
  assert.equal(sessionStorage.getItem('lsr.draft.123.whitelist'), null);
  assert.equal(sessionStorage.getItem('lsr.draft.123.pd'), null);
  assert.equal(sessionStorage.getItem('unrelated'), 'keep');
  assert.equal(await refreshed.currentUser(), null);
});

function tab(t) {
  const origin = 'https://lsreborn.in';
  const location = { origin, hostname: 'lsreborn.in', href: origin + '/pd', hash: '#management?application=42', assign() {} };
  const history = { replaceState: (_, __, path) => { location.href = new URL(path, origin).href; } };
  Object.defineProperties(globalThis, {
    window: { value: { location, history }, configurable: true },
    localStorage: { value: storage(), configurable: true },
    sessionStorage: { value: storage(), configurable: true },
  });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  const sid = randomBytes(32).toString('base64url');
  const fresh = { sessionId: sid, token: 'head.payload.' + randomBytes(32).toString('base64url'), expiresAt: Date.now() + 900000 };
  return { sid, fresh, location };
}

test('a temporary exchange failure keeps a tab-bound ticket and PD deep link for retry', async t => {
  const { location, fresh } = tab(t);
  await startDiscordLogin('pd');
  const ticket = randomBytes(32).toString('base64url');
  location.href = location.origin + '/#ticket=' + ticket;
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/auth/exchange');
    assert.equal(JSON.parse(options.body).ticket, ticket);
    if (++attempts === 1) return Response.json({ code: 'session_store_unavailable' }, { status: 503 });
    return Response.json(fresh);
  });
  await assert.rejects(finishDiscordLogin(), /temporarily unavailable/);
  assert.equal(location.href, location.origin + '/');
  assert.equal(pendingLogin(), true);
  assert.equal(localStorage.length, 0);
  const retry = await import('../src/auth.js?retry');
  const [result] = await Promise.all([retry.finishDiscordLogin(), retry.finishDiscordLogin()]);
  assert.equal(attempts, 2);
  assert.deepEqual(result, { page: 'pd', hash: '#management?application=42' });
  assert.equal(pendingLogin(), false);
  assert.equal(getAuthToken(), fresh.token);
  assert.equal(localStorage.getItem('lsr.lastSession'), fresh.sessionId);
});

test('a restored session survives Discord failure and shares one refresh across concurrent reads', async t => {
  const { sid, fresh } = tab(t);
  localStorage.setItem('lsr.lastSession', sid);
  let renewals = 0;
  const savedLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  let locks = 0;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (name, run) => {
    assert.equal(name, 'lsr.refresh.' + sid);
    locks++;
    return Promise.resolve().then(run);
  } } });
  t.after(() => savedLocks ? Object.defineProperty(navigator, 'locks', savedLocks) : delete navigator.locks);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/refresh')) {
      assert.equal(options.credentials, 'include');
      assert.equal(JSON.parse(options.body).sessionId, sid);
      if (++renewals === 1) return Response.json({ code: 'discord_unavailable' }, { status: 503, headers: { 'Retry-After': '5' } });
      return Response.json(fresh);
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + fresh.token);
    return Response.json({ id: '123', roles: [] });
  });
  await assert.rejects(currentUser(), /5 seconds/);
  assert.equal(getAuthToken(), '');
  assert.equal(hasSession(), true);
  assert.equal(sessionId(), sid);
  const users = await Promise.all(Array.from({ length: 10 }, () => currentUser()));
  assert.equal(renewals, 2);
  assert.equal(locks, 2);
  assert.equal(users.every(user => user.id === '123'), true);
});

test('a stale JWT refreshes on 401 and writes replay only for explicit pre-handler rejection', async t => {
  const { sid, fresh } = tab(t);
  sessionStorage.setItem('lsr.sessionId', sid);
  sessionStorage.setItem('lsr.session', 'old');
  sessionStorage.setItem('lsr.expiresAt', String(fresh.expiresAt));
  let renewals = 0, writes = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/refresh')) { renewals++; return Response.json(fresh); }
    if (url.endsWith('/me')) {
      if (options.headers.Authorization === 'Bearer old') return new Response(null, { status: 401 });
      return Response.json({ id: '123', roles: [] });
    }
    writes++;
    if (url.endsWith('/401')) return new Response(null, { status: 401 });
    if (url.endsWith('/503')) return new Response(null, { status: 503 });
    if (url.endsWith('/timeout')) throw new TypeError('Network reset');
    if (options.headers.Authorization === 'Bearer old') return Response.json({ code: 'session_expired' }, { status: 401 });
    return Response.json({ success: true });
  });
  assert.equal((await currentUser()).id, '123');
  assert.equal(renewals, 1);
  sessionStorage.setItem('lsr.session', 'old');
  const send = path => authFetch('/api/management/pd/' + path, {
    headers: { Authorization: 'Bearer ' + getAuthToken() }, body: '{}', method: 'PUT'
  });
  assert.equal((await send('42')).status, 200);
  assert.equal(writes, 2);
  assert.equal((await send('401')).status, 401);
  assert.equal((await send('503')).status, 503);
  await assert.rejects(send('timeout'), /Network reset/);
  assert.equal(renewals, 2);
  assert.equal(writes, 5);
});

test('an expired refresh cookie clears only that session and stops protected requests', async t => {
  const { sid } = tab(t);
  localStorage.setItem('lsr.lastSession', sid);
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/auth/refresh');
    return new Response(null, { status: 401 });
  });
  assert.equal(await currentUser(), null);
  assert.equal(hasSession(), false);
  assert.equal(sessionId(), '');
});

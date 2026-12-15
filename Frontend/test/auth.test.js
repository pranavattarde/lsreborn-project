import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { currentUser, finishDiscordLogin, getAuthToken, signOut, startDiscordLogin } from '../src/auth.js';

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

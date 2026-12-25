// Offline only. Fulfil every request from local dist or a fixture, including
// the first-party cookie endpoints and cross-origin application API.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '../dist');
const origin = 'https://lsreborn.in';
const sid = 'S'.repeat(43);
const token = 'header.payload.' + 'T'.repeat(43);
const profile = { id: '100000000000000011', username: 'Reviewer', inGuild: true, roles: ['1585910327227318292'],
  canManagePD: false, canAccessPD: false, isPDHR: false };
const application = { id: 42, discord_id: '100000000000000022', character_name: 'Demo Applicant', status: 'pending' };
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'GET, POST, PUT',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Credentials': 'true'
};

(async () => {
  const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: 'chrome' }));
  try {
    const p = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 850 } });
    p.setDefaultTimeout(9000);
    const errors = [];
    const writes = [];
    let refreshes = 0, workspace = 0, list = 0, failVerification = false, forcedRoles = 0, failList = false;
    p.on('pageerror', err => errors.push(err.message));
    await p.addInitScript(id => localStorage.setItem('lsr.lastSession', id), sid);
    await p.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const f = url.pathname;
      const json = (data, status = 200) => route.fulfill({ json: data, status, headers });
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (f === '/api/auth/refresh') {
        assert.equal(url.origin, origin);
        assert.deepEqual(req.postDataJSON(), { sessionId: sid });
        if (++refreshes === 1) return json({ code: 'session_store_unavailable' }, 503);
        return json({ sessionId: sid, token, expiresAt: Date.now() + 900000 });
      }
      if (f.startsWith('/api/')) {
        assert.equal(req.headers().authorization, 'Bearer ' + token);
        if (f === '/api/auth/me') {
          if (url.searchParams.get('refresh') === '1') forcedRoles++;
          if (failVerification) return json({ code: 'discord_unavailable', retryAfter: 3 }, 503);
          return json(profile);
        }
        if (f === '/api/pd/workspace') {
          if (++workspace === 1) return json({ code: 'discord_unavailable' }, 503);
          return json({ workspace: 'live', access: {
            tier: 'hr', canManage: true, canReviewApplications: true,
            rankUnavailable: workspace === 2, grade: workspace === 2 ? null : 13, canHire: workspace > 2
          } });
        }
        if (f === '/api/pd/mdt') return json({ configured: true, modules: [], writable: false });
        if (f === '/api/pd/state') return json({
          slots: [], applications: [], history: [],
          sync: { nativeRoster: true, bridge: { online: true }, rosterReady: true, discord: true, pending: 0 }
        });
        if (f === '/api/management/pd') {
          if (failList) return json({ code: 'session_store_unavailable' }, 503);
          if (++list === 1) return json({ code: 'discord_unavailable' }, 503);
          return json([application]);
        }
        if (f === '/api/management/pd/43' && req.method() === 'PUT') {
          const body = req.postDataJSON();
          writes.push(body);
          Object.assign(application, { status: 'approved', interview_at: body.interviewAt, interview_delivery: 'sent' });
          failList = true;
          return json({ success: true, interviewDelivery: 'pending' });
        }
        if (f === '/api/management/pd/42' && req.method() === 'PUT') {
          const body = req.postDataJSON();
          writes.push(body);
          if (writes.length === 1) return json({ code: 'discord_unavailable' }, 503);
          // Simulate a successful commit followed by a gateway failure.
          Object.assign(application, { status: 'approved', interview_at: body.interviewAt, interview_delivery: 'pending' });
          return route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad gateway', headers });
        }
        errors.push(f);
        return json({}, 404);
      }
      if (url.origin !== origin) return route.abort();
      const file = path.join(root, ['/pd', '/dashboard', '/job-dashboard'].includes(f) ? 'index.html' : f);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    const button = name => p.getByRole('button', { name, exact: true }).first().click();
    await p.goto(origin + '/pd');
    await p.getByText('Session check interrupted').waitFor();
    assert.equal(await p.getByText('Access Denied').count(), 0);
    await button('Retry session check');
    await p.getByText(/Discord membership verification/).waitFor();
    await button('Retry');
    await p.getByText('Mobile Data Terminal').waitFor();
    assert.equal(refreshes, 2);
    await p.getByRole('link', { name: 'Management', exact: true }).click();
    await p.getByText(/FiveM rank verification is delayed/).waitFor();
    await p.getByText('Review applications').waitFor();
    assert.equal(workspace, 2);
    await button('Retry rank check');
    await p.getByText(/Grade 13/).waitFor();
    assert.equal(workspace, 3);
    await button('Review applications');
    await button('Retry applications');
    await p.getByRole('link', { name: 'PD management' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'OPEN' }).count(), 0);
    await p.getByTitle('Approve', { exact: true }).click();
    const modal = p.getByRole('dialog', { name: 'Schedule PD interview' });
    const date = modal.locator('input[type="datetime-local"]');
    const when = '2030-12-30T19:30';
    await date.fill(when);
    const verify = async () => {
      const checked = p.waitForResponse(res => new URL(res.url()).pathname === '/api/auth/me' && res.request().method() === 'GET');
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await checked;
    };
    failVerification = true;
    await verify();
    await p.getByText(/Try again in 3 seconds/).waitFor();
    assert.equal(await date.inputValue(), when);
    failVerification = false;
    Object.assign(profile, { isPDHR: true, canManagePD: true, canAccessPD: true });
    await verify();
    await p.getByText(/Try again in 3 seconds/).waitFor({ state: 'detached' });
    assert.equal(await date.inputValue(), when);
    await button('Approve & notify');
    await modal.getByText(/Discord membership verification/).waitFor();
    assert.equal(await date.inputValue(), when);
    assert.equal(writes.length, 1);
    await button('Approve & notify');
    await button('Check application status');
    await p.getByText(/already scheduled/).waitFor();
    await p.getByText(/Record interview result/).waitFor();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], { status: 'approved', interviewAt: when });
    const openPage = async page => {
      await p.goto(origin + page);
      await p.getByRole('button', { name: 'Police Dept' }).waitFor();
      await p.getByText(/Record interview result/).waitFor();
      assert.equal(await p.getByRole('button', { name: 'Settings', exact: true }).count(), 0);
    };
    await openPage('/dashboard');
    await button('Menu');
    await p.locator('#site-menu').getByRole('link', { name: 'Department reviews' }).click();
    await p.waitForURL(origin + '/job-dashboard');
    await p.getByText(/Record interview result/).waitFor();
    await openPage('/job-dashboard');
    await button('Menu');
    await p.locator('#site-menu').getByRole('link', { name: 'Staff dashboard' }).click();
    await p.waitForURL(origin + '/dashboard');
    await p.getByText(/Record interview result/).waitFor();
    assert.ok(forcedRoles >= 6);
    Object.assign(application, { id: 43, status: 'pending', character_name: 'Second Applicant' });
    await button('Refresh applications');
    await p.getByTitle('Approve', { exact: true }).click();
    await date.fill(when);
    await button('Approve & notify');
    await p.getByText(/PD interview saved/).waitFor();
    await p.getByText(/2030-12-30 19:30 IST/).waitFor();
    await p.getByRole('link', { name: /Record interview result/ }).waitFor();
    await p.getByRole('button', { name: 'Retry applications' }).waitFor();
    assert.equal(await p.getByTitle('Approve', { exact: true }).count(), 0);
    await p.getByText('Discord: pending', { exact: true }).waitFor();
    failList = false;
    await button('Retry applications');
    await p.getByText('Discord: sent', { exact: true }).waitFor();
    assert.equal(writes.length, 3);
    assert.deepEqual(errors, []);
    console.log('Restored session, PD and rank retries, HR-only dashboard routes, retained date, role rechecks, ambiguous interview commit and post-approval 503 passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createBotServer } from '../server/index.js';

const address = 'https://github.com/r8b3rt/dots-bot/tree/main';
const fixturePassword = 'fixture-project-password';
const salt = Buffer.alloc(16, 7);

async function start(t) {
  const server = createBotServer({
    botToken: '', dashboardToken: 'fixture-dashboard-token',
    dashboardAccessTokenHash: 'a'.repeat(64),
    dashboardAccessPasswordHash: salt.toString('hex') + ':' + scryptSync(fixturePassword, salt, 32).toString('hex'),
    serveDashboard: true,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (path, headers = {}, method = 'GET') => fetch(origin + path, { method, headers, redirect: 'manual' });
  const post = (path, body = {}, headers = {}) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
    body: JSON.stringify(body), redirect: 'manual',
  });
  return { get, post };
}

test('repository address is never in the unauthenticated site, including static assets', async t => {
  const { get, post } = await start(t);
  for (const path of ['/', '/developer', '/index.html', '/play', '/project-access.js',
    '/menu-replay.js', '/theme-preference.js', '/theme.css', '/ink-flow.css',
    '/ink-pointer.js', '/backdrop-motifs.js', '/favicon.svg', '/atlas.svg',
    '/brand-dark.svg', '/brand-light.svg']) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    const body = await response.text();
    assert.doesNotMatch(body, /github\.com\/r8b3rt|r8b3rt\/dots-bot/i, path);
    if (path === '/') {
      assert.match(body, /<button[^>]+project-access-trigger[^>]+type="button"/);
      assert.match(body, /<dialog[^>]+id="project-access-dialog"/);
      assert.doesNotMatch(body, /<a[^>]+github/i);
      assert.match(body, /src="\/project-access\.js"/);
    }
  }
  for (const method of ['GET', 'HEAD']) {
    const result = await get('/api/project-link', {}, method);
    assert.equal(result.status, 404);
    assert.equal(result.headers.get('location'), null);
    assert.doesNotMatch(await result.text(), /github\.com\/r8b3rt/i);
  }
  for (const headers of [{}, { Cookie: 'dots_panel_session=' + 'f'.repeat(64) },
    { Authorization: 'Bearer fixture-dashboard-token' }]) {
    const denied = await post('/api/project-link', {}, headers);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.equal(denied.headers.get('location'), null);
    assert.doesNotMatch(await denied.text(), /github\.com\/r8b3rt/i);
  }
});

test('wrong password reveals no link, valid cookie opens project, logout and expiry revoke it', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { get, post } = await start(t);
  const wrong = await post('/api/dashboard-session', { password: 'wrong-fixture' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const login = await post('/api/dashboard-session', { password: fixturePassword });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const session = { Cookie: cookie.split(';')[0] };
  const page = await get('/developer', session);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<button[^>]+project-access-trigger[^>]+type="button"/);
  assert.doesNotMatch(html, /github\.com\/r8b3rt/i);
  assert.doesNotMatch(html, /type="password"/);
  for (const headers of [{ ...session, 'Sec-Fetch-Site': 'cross-site' },
    { ...session, Origin: 'https://other.invalid' }]) {
    const forbidden = await post('/api/project-link', {}, headers);
    assert.equal(forbidden.status, 403);
    assert.doesNotMatch(await forbidden.text(), /github\.com\/r8b3rt/i);
  }
  const link = await post('/api/project-link', {}, session);
  assert.equal(link.status, 200);
  assert.equal(link.headers.get('cache-control'), 'no-store');
  assert.equal(link.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await link.json(), { url: address });
  assert.equal((await post('/api/dashboard-session/logout', {}, session)).status, 200);
  assert.equal((await post('/api/project-link', {}, session)).status, 401);

  const renewed = await post('/api/dashboard-session', { password: fixturePassword });
  const fresh = { Cookie: renewed.headers.get('set-cookie').split(';')[0] };
  now += 60 * 60 * 1000;
  assert.equal((await post('/api/project-link', {}, fresh)).status, 401);
  assert.equal((await get('/developer', fresh)).status, 200);
});

test('existing authorized token session also opens project, but bearer alone does not', async t => {
  const { post } = await start(t);
  const auth = { Authorization: 'Bearer fixture-dashboard-token' };
  const login = await post('/api/dashboard-session', {}, auth);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await post('/api/project-link', {}, { Cookie: cookie });
  assert.deepEqual(await response.json(), { url: address });
});

test('UI uses a session challenge and password form, never follows auxiliary clicks', async () => {
  const source = await readFile(new URL('../dashboard/project-access.js', import.meta.url), 'utf8');
  const handlers = new Map(), requests = [], destinations = [], responses = [];
  function element(id) {
    return { value: '', disabled: false, hidden: true, open: false, textContent: '',
      addEventListener(event, handler) { handlers.set(id + ':' + event, handler); },
      focus() {}, showModal() { this.open = true; }, close() { this.open = false; handlers.get(id + ':close')?.(); } };
  }
  const trigger = element('trigger');
  const ids = ['project-access-dialog', 'project-access-form', 'project-access-password',
    'project-access-message', 'project-access-submit', 'project-access-cancel'];
  const elements = Object.fromEntries(ids.map(id => [id, element(id)]));
  const result = (status, data) => ({ status, ok: status >= 200 && status < 300,
    json: async () => data, headers: { get: () => null } });
  runInNewContext(source, {
    document: { querySelector: () => trigger, getElementById: id => elements[id] },
    fetch: async (path, options) => { requests.push({ path, options }); return responses.shift(); },
    location: { assign: url => destinations.push(url) },
    AbortSignal,
  });
  await handlers.get('trigger:click')({ button: 1 });
  assert.equal(requests.length, 0);
  assert.equal(destinations.length, 0);
  let auxiliaryPrevented = false;
  handlers.get('trigger:auxclick')({ preventDefault() { auxiliaryPrevented = true; } });
  assert.equal(auxiliaryPrevented, true);
  responses.push(result(401));
  await handlers.get('trigger:click')({ button: 0 });
  assert.equal(elements['project-access-dialog'].open, true);
  assert.equal(destinations.length, 0);
  responses.push(result(401));
  elements['project-access-password'].value = 'wrong-fixture';
  await handlers.get('project-access-form:submit')({ preventDefault() {} });
  assert.equal(elements['project-access-password'].value, '');
  assert.match(elements['project-access-message'].textContent, /Неверный пароль/);
  assert.equal(destinations.length, 0);
  responses.push(result(200), result(200, { url: address }));
  elements['project-access-password'].value = fixturePassword;
  await handlers.get('project-access-form:submit')({ preventDefault() {} });
  assert.deepEqual(destinations, [address]);
  assert.equal(elements['project-access-password'].value, '');
  assert.equal(requests.at(-2).path, '/api/dashboard-session');
  assert.equal(requests.at(-1).path, '/api/project-link');
  assert.equal(requests.at(-1).options.credentials, 'same-origin');
  assert.equal(requests.at(-1).options.cache, 'no-store');
  elements['project-access-dialog'].close();
  responses.push(result(200, { url: address }));
  await handlers.get('trigger:click')({ button: 0 });
  assert.deepEqual(destinations, [address, address]);
  assert.equal(elements['project-access-dialog'].open, false);
});

test('admin UI opens directly with a live session and returns to admin login if expired', async () => {
  const source = await readFile(new URL('../dashboard/project-access.js', import.meta.url), 'utf8');
  const handlers = new Map(), destinations = [], responses = [];
  const trigger = { disabled: false, addEventListener(event, callback) { handlers.set(event, callback); } };
  runInNewContext(source, {
    document: { querySelector: () => trigger, getElementById: () => null },
    location: { assign: url => destinations.push(url) },
    fetch: async () => responses.shift(),
    AbortSignal,
  });
  responses.push({ ok: true, status: 200, json: async () => ({ url: address }) });
  await handlers.get('click')({ button: 0 });
  assert.deepEqual(destinations, [address]);
  responses.push({ ok: false, status: 401 });
  await handlers.get('click')({ button: 0 });
  assert.deepEqual(destinations, [address, '/developer']);
});

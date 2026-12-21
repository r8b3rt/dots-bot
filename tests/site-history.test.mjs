
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBotServer } from '../server/index.js';
import { createSiteHistory } from '../server/site-history.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('website history is authenticated, durable, and includes the final human move', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dots-site-history-'));
  const server = createBotServer({ serveDashboard: true, dashboardToken: 'test-dashboard', siteHistory: createSiteHistory(directory) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    await rm(directory, { recursive: true, force: true });
  });
  const addr = 'http://127.0.0.1:' + server.address().port;
  const auth = { Authorization: 'Bearer test-dashboard' };
  const signIn = await fetch(addr + '/api/dashboard-session', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(signIn.status, 200);
  const admin = signIn.headers.get('set-cookie').split(';')[0];
  const get = (path, Cookie = admin) => fetch(addr + path, { headers: Cookie ? { Cookie } : {} });
  const post = (path, data, Cookie) => fetch(addr + '/play/session' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: addr, ...(Cookie ? { Cookie } : {}) },
    body: JSON.stringify(data),
  });
  const initial = await post('', { n: 3, human: 'red' });
  assert.equal(initial.status, 201);
  const player = initial.headers.get('set-cookie').split(';')[0];
  const { id } = await initial.json();
  assert.equal((await get('/api/site-games', player)).status, 401);
  assert.deepEqual(await (await get('/api/site-games')).json(), { items: [], next: null });
  const available = Array.from({length: 9}, (_, i) => i);
  for (const ply of [1, 3, 5, 7]) {
    const index = available.shift();
    const response = await post('/move', { id, ply, point: [index % 3, Math.floor(index / 3)] }, player);
    assert.equal(response.status, 200);
    const { x, y } = await response.json();
    const botIndex = available.indexOf(y * 3 + x);
    assert.ok(botIndex >= 0);
    available.splice(botIndex, 1);
  }
  const last = available[0];
  assert.equal((await post('/end', { id, ply: 9, point: [last % 3, Math.floor(last / 3)] }, player)).status, 200);
  const list = await (await get('/api/site-games')).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].state, 'finished');
  assert.equal(list.items[0].moves, 9);
  const response = await get('/api/site-games/' + id + '.json');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="dots-site-/);
  const replay = await response.json();
  assert.equal(replay.settings.mode, 'project');
  assert.deepEqual(replay.steps.at(-1), { point: [last % 3, Math.floor(last / 3)], elapsed: null, spent: 0, error: '', random: false });
  assert.equal(replay.end?.reason, 'Поле заполнено');
  assert.doesNotMatch(JSON.stringify(replay), /dots_site_player|test-dashboard|owner/);
  const reloaded = createSiteHistory(directory);
  assert.deepEqual(await reloaded.get(id), replay);
  assert.equal((await get('/api/site-games/' + id + '.json', '')).status, 401);
  assert.ok(!JSON.stringify(await (await get('/api/games')).json()).includes(id));
  const panel = await (await get('/developer')).text();
  assert.match(panel, /id="site-history"/);
  assert.match(panel, /id="logout"/);
  const logout = await fetch(addr + '/api/dashboard-session/logout', {
    method: 'POST', headers: { Cookie: admin, 'Content-Type': 'application/json' },
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await get('/api/site-games')).status, 401);
  assert.doesNotMatch(await (await get('/developer')).text(), /id="site-history"/);
});


test('site archive rewinds to the latest branch and keeps a player who exits early', async (t) => {
  const siteHistory = createSiteHistory();
  const server = createBotServer({ serveDashboard: true, siteHistory });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();}));
  const addr = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, Cookie) => fetch(addr + '/play/session' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: addr, ...(Cookie ? { Cookie } : {}) },
    body: JSON.stringify(data),
  });
  const first = await post('', {n: 5, human: 'red'});
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const {id} = await first.json();
  const move = await post('/move', {id, ply: 1, point: [2,2]}, cookie);
  assert.equal(move.status, 200);
  const old = await move.json();
  const next = await post('/move', {id, ply: 1, point: [old.x,old.y]}, cookie);
  assert.equal(next.status, 200);
  assert.equal((await post('/end', {id, ply: 2}, cookie)).status, 200);
  const saved = await siteHistory.get(id);
  assert.equal(saved.siteMatch.state, 'left');
  assert.equal(saved.end, undefined);
  assert.equal(saved.steps.length, 2);
  assert.deepEqual(saved.steps[0].point, [old.x,old.y]);
  const unopened = await post('', {n: 5, human:'red'}, cookie);
  const unused = (await unopened.json()).id;
  assert.equal((await post('/end', {id: unused, ply: 0}, cookie)).status, 200);
  assert.equal(await siteHistory.get(unused), null);
});


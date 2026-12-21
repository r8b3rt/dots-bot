import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { createBotServer } from '../server/index.js';

const start = async (t, options) => {
  const server = createBotServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
};

test('website play works with arena disabled and does not accept an arbitrary board', async (t) => {
  const salt = Buffer.alloc(16);
  const addr = await start(t, {
    serveDashboard: true, botToken: 'arena-secret',
    dashboardAccessTokenHash: 'a'.repeat(64),
    dashboardAccessPasswordHash: salt.toString('hex') + ':' + scryptSync('1234', salt, 32).toString('hex'),
  });
  const signIn = await fetch(addr + '/api/dashboard-session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: '1234' }),
  });
  assert.equal(signIn.status, 200);
  assert.equal((await fetch(addr + '/api/bot-state', {
    method: 'POST', headers: { Cookie: signIn.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  })).status, 200);
  assert.equal((await fetch(addr + '/v1/health?player=1')).status, 503);
  assert.equal((await fetch(addr + '/v1/move', {
    method: 'POST', headers: { Authorization: 'Bearer arena-secret', 'Content-Type': 'application/json' }, body: '{}',
  })).status, 503);
  const post = (path, body, cookie, origin = addr, site = 'same-origin') => fetch(addr + '/play/session' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': site, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal((await post('', { n: 10, human: 'red' }, null, 'https://other.invalid', 'cross-site')).status, 403);
  const initial = await post('', { n: 10, human: 'red' });
  assert.equal(initial.status, 201);
  assert.equal(initial.headers.get('access-control-allow-origin'), null);
  const cookie = initial.headers.get('set-cookie').split(';')[0];
  const { id } = await initial.json();
  assert.equal((await post('/move', { id, ply: 1, point: [4, 4] })).status, 410);
  assert.equal((await post('/move', { id, ply: 5, point: [4, 4] }, cookie)).status, 400);
  const opening = await post('/move', { id, ply: 1, point: [4, 4] }, cookie);
  assert.equal(opening.status, 200);
  const move = await opening.json();
  assert.notDeepEqual([move.x, move.y], [4, 4]);
  const repeat = await post('/move', { id, ply: 1, point: [4, 4] }, cookie);
  assert.deepEqual(await repeat.json(), move);
  // Undo the opening, then play at the cell the old bot move occupied.
  const branch = await post('/move', { id, ply: 1, point: [move.x, move.y] }, cookie);
  assert.equal(branch.status, 200);
  assert.notDeepEqual(await branch.json(), move);
  assert.equal((await post('/end', { id }, cookie)).status, 200);
  assert.equal((await post('/move', { id, ply: 1, point: [4, 4] }, cookie)).status, 410);

  const first = await post('', { n: 10, human: 'blue' }, cookie);
  assert.equal(first.status, 201);
  const { id: other } = await first.json();
  assert.equal((await post('/move', { id: other, ply: 0, point: null }, cookie)).status, 200);
});

test('website session route is absent when dashboard is disabled', async (t) => {
  const addr = await start(t, { serveDashboard: false });
  assert.equal((await fetch(addr + '/play/session', { method: 'POST' })).status, 404);
});

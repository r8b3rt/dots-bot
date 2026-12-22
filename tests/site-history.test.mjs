
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBotServer } from '../server/index.js';
import { createSiteHistory } from '../server/site-history.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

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
  assert.equal(list.items[0].mode, 'project');
  assert.equal(list.items[0].human, 'red');
  assert.ok(Number.isInteger(list.items[0].score.red));
  assert.ok(Number.isInteger(list.items[0].score.blue));
  assert.ok('winner' in list.items[0]);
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


test('website history compacts a large undo log while keeping the downloadable branch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dots-site-compact-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = createSiteHistory(directory, { maxJournalBytes: 1200 });
  const game = { id: randomUUID(), n: 9, human: 'red', startedAt: Date.now(), moves: [] };
  for (let i=0;i<20;i++) {
    game.moves = [{ index: i, elapsed: null }, { index: i+1, elapsed: 10 }];
    await history.record(game, 0);
  }
  const body = await readFile(join(directory, game.id + '.jsonl'), 'utf8');
  assert.ok(Buffer.byteLength(body) <= 1200);
  assert.deepEqual((await createSiteHistory(directory, { maxJournalBytes: 1200 }).get(game.id))
    .steps.map(step=>step.point), [[1,2], [2,2]]);
  assert.equal((await history.list(0)).items.length, 1);
});

test('website history skips nonregular and oversized entries, retaining a valid prefix', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dots-site-bounded-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = createSiteHistory(directory, { maxJournalBytes: 1024 });
  const ids = Array.from({length: 4}, () => randomUUID());
  await mkdir(join(directory, ids[0] + '.jsonl'));
  await writeFile(join(directory, ids[1] + '.jsonl'), ' '.repeat(1025));
  const now=Date.now();
  const valid=JSON.stringify({n: 9,human: 'red',startedAt: now,at: now,from: 0,steps:[{point:[0,1],elapsed:null}]});
  await writeFile(join(directory, ids[2] + '.jsonl'), valid + '\n' + '{"from":');
  await writeFile(join(directory, ids[3] + '.jsonl'), valid + '\n' + JSON.stringify({n: 9,human: 'red',startedAt: now,at: now,from: 30,steps:[]}) + '\n');
  assert.equal(await history.get(ids[0]), null);
  assert.equal(await history.get(ids[1]), null);
  assert.equal((await history.get(ids[2])).steps.length, 1);
  assert.equal((await history.get(ids[3])).steps.length, 1);
  assert.deepEqual(new Set((await history.list(0)).items.map(item => item.id)), new Set(ids.slice(2)));
});


test('a queued close cannot invalidate a bot reply during an archived rewind', async (t) => {
  const stored = createSiteHistory();
  let block = false, begin, release;
  const entered = new Promise(resolve => { begin = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const history = {
    async record(...args) {
      if (block) { block = false; begin(); await held; }
      await stored.record(...args);
    },
  };
  const server = createBotServer({ serveDashboard: true, siteHistory: history });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {release();server.close(resolve);server.closeAllConnections();}));
  const addr = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, Cookie) => fetch(addr + '/play/session' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: addr, ...(Cookie ? { Cookie } : {}) },
    body: JSON.stringify(data),
  });
  const initial = await post('', {n: 5, human: 'red'});
  const cookie = initial.headers.get('set-cookie').split(';')[0];
  const {id} = await initial.json();
  const first = await post('/move', {id, ply: 1, point: [2,2]}, cookie);
  assert.equal(first.status, 200);
  const original = await first.json();
  const next = [[0,0],[0,1]].find(([x,y])=>x!==original.x||y!==original.y);
  assert.equal((await post('/move', {id, ply: 3, point: next}, cookie)).status, 200);
  block = true;
  const replay = post('/move', {id, ply: 1, point: [2,2]}, cookie);
  await entered;
  assert.equal((await post('/end', {id, ply: 0, point: null}, cookie)).status, 200);
  release();
  const response = await replay;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), original);
  assert.equal((await stored.get(id)).siteMatch.state, 'left');
  assert.equal((await stored.get(id)).steps.length, 0);
});


test('site selection exports only requested JSON and removes finished games with confirmation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dots-site-batch-'));
  const storage = createSiteHistory(directory);
  const games = Array.from({length: 3}, () => ({ id: randomUUID(), n: 9, human: 'red', startedAt: Date.now(),
    moves: [{ index: 1, elapsed: null }, { index: 2, elapsed: 10 }] }));
  const [ended, active, unselected] = games;
  await storage.record(ended, 0, { state: 'resigned' });
  await storage.record(active, 0);
  await storage.record(unselected, 0, { state: 'left' });

  const server = createBotServer({ serveDashboard: true, dashboardToken: 'batch-admin', siteHistory: storage });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    await rm(directory, { recursive: true, force: true });
  });
  const addr = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, authorized = true, site = 'same-origin') => fetch(addr + '/api/site-games/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': site,
      ...(authorized ? { Authorization: 'Bearer batch-admin' } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal((await post('export.zip', { ids: [ended.id] }, false)).status, 401);
  assert.equal((await post('delete', { ids: [ended.id], confirm: true }, false)).status, 401);
  assert.equal((await post('delete', { ids: [ended.id], confirm: true }, true, 'same-site')).status, 403);
  const zip = await post('export.zip', { ids: [ended.id, active.id, ended.id] });
  assert.equal(zip.status, 200);
  assert.match(zip.headers.get('content-disposition'), /^attachment; filename="site-games-/);
  const bytes = Buffer.from(await zip.arrayBuffer());
  const files = new Map();
  for(let offset=0;offset+30<=bytes.length && bytes.readUInt32LE(offset)===0x04034b50;) {
    const size = bytes.readUInt32LE(offset+18);
    const nameBytes = bytes.readUInt16LE(offset+26);
    const extraBytes = bytes.readUInt16LE(offset+28);
    const name = bytes.toString('utf8', offset+30, offset+30+nameBytes);
    const pos = offset+30+nameBytes+extraBytes;
    files.set(name, JSON.parse(inflateRawSync(bytes.subarray(pos,pos+size))));
    offset = pos+size;
  }
  assert.equal(files.size, 3);
  assert.deepEqual(new Set(files.get('manifest.json').files.map(entry=>entry.id)), new Set([ended.id, active.id]));
  assert.equal(files.get('dots-site-' + ended.id + '.json').settings.mode, 'project');
  assert.equal((await post('delete', { ids: [ended.id] })).status, 400);
  const deleted = await post('delete', { ids: [ended.id, active.id], confirm: true });
  assert.deepEqual(await deleted.json(), { removed: [ended.id], active: [active.id], missing: [], failed: [] });
  assert.equal(await storage.get(ended.id), null);
  assert.ok(await storage.get(active.id));
  assert.ok(await storage.get(unselected.id));
  await storage.record(ended, 0);
  assert.equal(await storage.get(ended.id), null);
  assert.deepEqual(new Set((await storage.list(0)).items.map(item => item.id)), new Set([active.id,unselected.id]));
});


import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createDashboard } from '../server/dashboard.js';
import { createBotServer } from '../server/index.js';

const token = 'panel-test';
const password = '1234';
const salt = Buffer.alloc(16);
const passwordHash = salt.toString('hex') + ':' + scryptSync(password, salt, 32).toString('hex');
const auth = { Authorization: `Bearer ${token}` };

async function historyFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dots-dashboard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'history.json');
}

async function start(t, dashboard, restart, configuredPasswordHash = passwordHash) {
  const server = createBotServer({ botToken: '', dashboardToken: token, dashboardAccessPasswordHash: configuredPasswordHash, dashboardAccessTokenHash: 'a'.repeat(64), dashboard, restart });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    return closed;
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  return (route, options) => fetch(origin + route, options);
}

const input = { gameId: 'g/1', moveNo: 1, you: 'red', field: { width: 5, height: 5 }, points: { red: [], blue: [] } };
function post(body, headers = {}) {
  return { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function sessionCookie(response) {
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /Path=\/;.*HttpOnly; SameSite=Strict/);
  return { Cookie: cookie.split(';')[0] };
}

test('сервер показывает только вход до авторизации и снова после выхода', async t => {
  const api = await start(t, createDashboard());
  for (const route of ['/developer', '/index.html', '/%69ndex.html']) {
    const response = await api(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.match(html, /Наш токен/);
    assert.doesNotMatch(html, /id="(?:board|metrics-title|games|toggle-bot|restart-dialog)"/);
  }
  assert.equal((await api('/api/status')).status, 401);
  assert.equal((await api('/api/games')).status, 401);
  assert.equal((await api('/v1/health')).status, 200);
  assert.equal((await api('/api/dashboard-session', post({ password: '0000' }))).status, 401);
  const login = await api('/api/dashboard-session', post({ password }));
  assert.equal(login.status, 200);
  const headers = sessionCookie(login);
  const panel = await (await api('/developer', { headers })).text();
  assert.match(panel, /id="board"/);
  assert.match(panel, /href="\/">В главное меню/);
  assert.doesNotMatch(panel, /type="password"/);
  assert.match(await (await api('/', { headers })).text(), /Войти как игрок/);
  assert.equal((await api('/api/status', { headers })).status, 200);
  const logout = await api('/api/dashboard-session/logout', post({}, headers));
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.match(await (await api('/developer', { headers })).text(), /Вход в панель/);
  assert.equal((await api('/api/games', { headers })).status, 401);
});

test('перезапуск доступен после входа через «Наш токен» без повторного PIN', async t => {
  let requested = 0;
  const api = await start(t, createDashboard(), () => requested++);
  const restart = (headers) => api('/api/restart', post({}, headers));
  assert.equal((await restart()).status, 401);
  assert.equal((await restart(auth)).status, 403);
  const tokenLogin = await api('/api/dashboard-session', post({}, auth));
  const tokenSession = sessionCookie(tokenLogin);
  assert.equal((await api('/api/games', { headers: tokenSession })).status, 200);
  assert.equal((await restart(tokenSession)).status, 403);
  assert.equal(requested, 0);
  const headers = sessionCookie(await api('/api/dashboard-session', post({ password })));
  const status = await (await api('/api/status', { headers })).json();
  assert.equal(status.canRestart, true);
  const response = await restart(headers);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { instanceId: status.instanceId });
  assert.equal((await restart(headers)).status, 202);
  assert.equal(requested, 1);
});

test('история переживает перезапуск, удаление сохраняется и не мешает сыграть следующий ход', async t => {
  const file = await historyFile(t);
  const first = createDashboard({ historyFile: file });
  const api = await start(t, first);
  const move = await (await api('/v1/move', post(input))).json();
  first.flush();

  const restored = createDashboard({ historyFile: file });
  const reopened = await start(t, restored);
  const list = async () => (await reopened('/api/games', { headers: auth })).json();
  assert.equal((await list())[0].id, input.gameId);
  const route = '/api/games/' + encodeURIComponent(input.gameId);
  assert.equal((await reopened(route, { method: 'DELETE' })).status, 401);
  assert.equal((await reopened(route, { method: 'DELETE', headers: auth })).status, 200);
  assert.deepEqual(await list(), []);

  const afterDelete = createDashboard({ historyFile: file });
  const afterRestart = await start(t, afterDelete);
  const next = { ...input, moveNo: 3, points: { red: [[move.x, move.y]], blue: [[0, 0]] } };
  assert.equal((await afterRestart('/v1/move', post(next))).status, 200);
  assert.deepEqual(await (await afterRestart('/api/games', { headers: auth })).json(), []);
  assert.deepEqual(await (await afterRestart('/api/recent-moves', { headers: auth })).json(), []);
});

test('кнопка удаления удаляет все отмеченные партии и сохраняет открытую без галочки', async t => {
  const api = await start(t, createDashboard());
  const markedIds = ['g/1', 'g/2'];
  const openId = 'g/3';
  for (const gameId of [...markedIds, openId]) {
    assert.equal((await api('/v1/move', post({ ...input, gameId }))).status, 200);
  }
  const list = async () => (await api('/api/games', { headers: auth })).json();
  const headers = sessionCookie(await api('/api/dashboard-session', post({}, auth)));
  const response = await api('/developer', { headers });
  assert.equal(response.status, 200);
  const html = await response.text();
  const button = {};
  const callbacks = new Map();
  const byId = id => id === 'delete-game' ? button : {
    addEventListener(event, callback) { callbacks.set(`${id}:${event}`, callback); },
  };
  button.addEventListener = (event, callback) => callbacks.set(`delete-game:${event}`, callback);
  const messages = [];
  const questions = [];
  const context = {
    byId, AbortController, AbortSignal, fetch: (route, options) => api(route, { ...options, headers }),
    game: { id: openId }, selected: openId,
    games: await list(), markedGames: new Set(), deleteRequest: null,
    confirm: question => { questions.push(question); return true; },
    notice: (_id, message) => messages.push(message),
    resetReplay() {}, renderGames() {}, renderGame() {}, async refreshGames() {},
  };
  const scripts = [
    /    const gameDetailPath = .*;/,
    /    async function fetchJson\([\s\S]+?\n    }/,
    /    function renderDeleteButton\([\s\S]+?\n    }/,
    /    byId\('games'\)\.addEventListener\('change',[\s\S]+?\n    \}\);/,
    /    byId\('delete-game'\)\.addEventListener\('click',[\s\S]+?\n    \}\);/,
  ].map(pattern => {
    const match = html.match(pattern);
    assert.ok(match, `Блок скрипта панели ${pattern}`);
    return match[0];
  });
  runInNewContext(scripts.join('\n'), context);
  for (const id of markedIds) callbacks.get('games:change')({ target: { checked: true, dataset: { exportId: id } } });
  assert.equal(button.textContent, 'Удалить выбранные партии (2)');

  await callbacks.get('delete-game:click')();

  assert.match(questions[0], /Количество: 2/);
  assert.deepEqual((await list()).map(game => game.id), [openId]);
  assert.equal(context.markedGames.size, 0);
  assert.equal(context.selected, openId);
  assert.equal(button.disabled, false);
  assert.match(messages.at(-1), /Удалено партий: 2 из 2/);
});

test('история удаляет партии через сутки', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const file = await historyFile(t);
  const dashboard = createDashboard({ historyFile: file });
  const api = await start(t, dashboard);
  assert.equal((await api('/v1/move', post(input))).status, 200);
  dashboard.flush();
  now += 24 * 60 * 60 * 1000 - 1;
  assert.equal(dashboard.list().length, 1);
  now++;
  assert.equal(dashboard.list().length, 0);
  assert.equal(createDashboard({ historyFile: file }).get(input.gameId), null);
});

test('панель сохраняет только домен соперника и показывает цвет бота', async t => {
  const file = await historyFile(t);
  const dashboard = createDashboard({ historyFile: file });
  const api = await start(t, dashboard);
  const opening = { ...input, you: 'blue' };
  assert.equal((await api('/v1/move', post(opening))).status, 200);
  assert.equal(dashboard.list()[0].title, input.gameId);
  const url = 'https://Bot.Example.org:9443/v1/move?key=private-test';
  assert.equal((await api('/v1/move', post({ ...opening, opponent: { url } }))).status, 200);
  dashboard.flush();

  const restored = createDashboard({ historyFile: file });
  const [entry] = restored.list();
  assert.equal(entry.id, input.gameId);
  assert.equal(entry.title, 'bot.example.org · ' + input.gameId);
  assert.equal(entry.opponentDomain, 'bot.example.org');
  assert.equal(entry.you, 'blue');
  // Durations and timestamps may contain the same digits as the URL port.
  assert.doesNotMatch(JSON.stringify(restored.get(entry.id)), /private-test|bot\.example\.org:9443|"port":9443\b/i);

  assert.equal((await api('/v1/move', post({ ...opening, gameId: 'header' },
    { 'X-Arena-Opponent-Domain': 'bot2.example.org' }))).status, 200);
  assert.equal(dashboard.get('header').opponentDomain, 'bot2.example.org');
});

test('снимок после хода включает замкнутый контур, захват и новый счёт', async t => {
  const dashboard = createDashboard();
  const api = await start(t, dashboard);
  const turn = { ...input, gameId: 'capture', moveNo: 8, you: 'blue',
    points: { red: [[2, 2]], blue: [[1, 2], [2, 1], [3, 2]] } };
  const response = await api('/v1/move', post(turn));
  assert.deepEqual(await response.json(), { x: 2, y: 3 });
  const game = await (await api('/api/games/capture', { headers: auth })).json();
  assert.deepEqual(game.snapshot.dead.red, []);
  assert.deepEqual(game.afterResponse.points.blue.at(-1), [2, 3]);
  assert.deepEqual(game.afterResponse.dead.red, [[2, 2]]);
  assert.deepEqual(game.afterResponse.score, { red: 0, blue: 1 });
});

test('password length is not disclosed or restricted; rolling throttling protects sign-in', async t => {
  const longPassword = '9384756102938475';
  const configured = salt.toString('hex') + ':' + scryptSync(longPassword, salt, 32).toString('hex');
  const api = await start(t, createDashboard(), undefined, configured);
  const html = await (await api('/developer')).text();
  assert.doesNotMatch(html, /credential\.maxLength\s*=|credential\.pattern\s*=|maxlength="\d+"/);
  const login = await api('/api/dashboard-session', post({password:longPassword}, {Origin:'https://d03.projectset.ru','Sec-Fetch-Site':'same-origin'}));
  assert.equal(login.status,200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Secure/);
  const cookie = sessionCookie(login);
  assert.equal((await api('/api/status',{headers:cookie})).status,200);
  let error;
  for (const password of ['1','1234','123456789012345','bad-value']) {
    const response = await api('/api/dashboard-session',post({password}));
    assert.equal(response.status,401);
    const body = await response.json();
    if (error) assert.deepEqual(body,error);
    error=body;
  }
  const limited=await api('/api/dashboard-session',post({password:longPassword}));
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers.get('retry-after'))>0);
  // A locked password entry cannot affect arena health or manual token entry.
  assert.equal((await api('/v1/health')).status,200);
  assert.equal((await api('/api/dashboard-session',post({},auth))).status,200);
});
test('page policy allows the exact original scripts but not injected inline code, and rejects mismatched origins', async t => {
  const api=await start(t,createDashboard());
  const login=await api('/api/dashboard-session',post({password}));
  const headers=sessionCookie(login);
  for(const [route, opts] of [['/',{}],['/play',{}],['/developer',{}],['/developer',{headers}]]) {
    const response=await api(route,opts);
    const html=(await response.text()).replace(/\r\n?/g,'\n');
    const policy=response.headers.get('content-security-policy');
    const directive=policy.split(';').map(v=>v.trim()).find(v=>v.startsWith('script-src '));
    assert.ok(directive.includes("'self'"));
    assert.doesNotMatch(directive,/unsafe-inline|unsafe-eval/);
    for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if (!/\bsrc\s*=/i.test(m[1])) assert.ok(directive.includes('sha256-'+createHash('sha256').update(m[2]).digest('base64')));
    }
    assert.match(policy,/script-src-attr 'none'/);
    if(route==='/play')assert.match(policy,/connect-src 'self' http: https:/);
    else assert.match(policy,/connect-src 'self'(?:;|$)/);
  }
  const mismatch=await api('/api/dashboard-session',post({password},{origin:'https://unrelated.invalid','sec-fetch-site':'same-origin'}));
  assert.equal(mismatch.status,403);
});

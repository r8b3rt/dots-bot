import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMove, BOT_VERSION } from '../bot/index.js';
import {
  DASHBOARD_SCHEMA_VERSION, REPLAY_BYTES_PER_GAME, describeAnalysis, moveAnalysis, replayBytes, replayDelta,
} from './dashboard-analysis.js';

const ROOT = fileURLToPath(new URL('../dashboard', import.meta.url));
const WEB_ROOT = fileURLToPath(new URL('../web', import.meta.url));
const TYPES = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
]);

function pageScriptPolicy(html, isPlayer) {
  // Only actual page scripts receive a hash. HTML parsing normalizes CRLF.
  const hashes = [...html.replace(/\r\n?/g, '\n').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(match => !/\bsrc\s*=/i.test(match[1]))
    .map(match => "'sha256-" + createHash('sha256').update(match[2]).digest('base64') + "'");
  const connections = isPlayer ? "'self' http: https:" : "'self'";
  return [
    "default-src 'self'", "script-src 'self' " + hashes.join(' '),
    "script-src-attr 'none'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "worker-src 'self'",
    "connect-src " + connections,
  ].join('; ');
}

export async function serveDashboardFile(req, res, rawPath, { signedIn, passwordAccess, tokenAccess }) {
  if (!['GET', 'HEAD'].includes(req.method) || !rawPath.startsWith('/')) return false;

  let relative;
  try {
    // Проверяем исходный путь до нормализации сегментов классом URL.
    relative = decodeURIComponent(rawPath.slice(1));
  } catch {
    return false;
  }
  if (relative.includes('\0') || relative.includes('\\') || relative.includes('..') ||
      path.isAbsolute(relative) || path.win32.isAbsolute(relative)) return false;

  if (relative === 'favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'no-cache' });
    res.end();
    return true;
  }

  const isDeveloper = relative === 'developer' || relative === 'index.html';
  const isPlayer = relative === 'play';
  const isPage = relative === '' || isDeveloper || isPlayer;
  const isLogin = isDeveloper && !signedIn;
  const type = isPage ? 'text/html; charset=utf-8' : TYPES.get(path.extname(relative));
  if (!type) return false;
  if (!isPage && !['favicon.svg', 'brand-dark.svg', 'brand-light.svg', 'theme.css', 'theme-preference.js', 'ink-flow.css', 'ink-pointer.js', 'atlas.svg', 'menu-replay.js', 'backdrop-motifs.js', 'project-access.js'].includes(relative)) return false;
  const root = isPlayer ? WEB_ROOT : ROOT;
  const rootPrefix = root + path.sep;
  const filename = isLogin ? 'login.html' : isDeveloper || isPlayer ? 'index.html' : relative || 'menu.html';
  const file = path.resolve(root, filename);
  if (!file.startsWith(rootPrefix)) return false;

  const headers = {
    'Cache-Control': isPage ? 'no-store' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': isDeveloper ? 'same-origin' : 'strict-origin-when-cross-origin',
  };
  if (isPage) {
    headers['Content-Security-Policy'] = "base-uri 'self'; object-src 'none'; form-action 'self'";
    headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=()';
  }
  if (isDeveloper) {
    headers['Content-Security-Policy'] += "; frame-ancestors 'self'";
    headers['X-Frame-Options'] = 'SAMEORIGIN';
  }
  let size;
  let body;
  try {
    const target = await realpath(file);
    if (!target.startsWith(rootPrefix)) return false;
    const info = await stat(target);
    if (!info.isFile()) return false;
    size = info.size;
    if (!isPage) {
      const etag = 'W/"'+info.size.toString(16)+'-'+Math.floor(info.mtimeMs).toString(16)+'"';
      headers.ETag = etag;
      if (req.headers['if-none-match']?.split(',').some(value => value.trim() === etag || value.trim() === '*')) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
    }
    if (isPage) {
      let html = await readFile(target, 'utf8');
      if (isLogin || isPlayer) {
        const bodyTag = isLogin
          ? `<body data-password-access="${passwordAccess}" data-token-access="${tokenAccess}" class="entry-page">`
          : '<body data-hosted-player>';
        html = html.replace('<body>', bodyTag).replace(/(src|href)="\.\.\/dashboard\//g, '$1="/');
      }
      headers['Content-Security-Policy'] += '; ' + pageScriptPolicy(html, isPlayer);
      const page = Buffer.from(html);
      size = page.length;
      if (req.method === 'GET') body = page;
    } else if (req.method === 'GET') {
      body = await readFile(target);
    }
  } catch {
    return false;
  }

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body?.length ?? size,
    ...headers,
  });
  res.end(body);
  return true;
}

const MAX_GAMES = 40;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_MOVES = 3000;
const MAX_RECENT_MOVES = 10;
const MODES = new Set(['check', 'practice', 'round']);
const COLORS = ['red', 'blue'];

function readScore(score) {
  return Object.fromEntries(COLORS.map((color) => [color,
    Number.isSafeInteger(score?.[color]) && score[color] >= 0 ? score[color] : null,
  ]));
}

function readDead(dead, { width, height }) {
  return Object.fromEntries(COLORS.map((color) => [color,
    Array.isArray(dead?.[color]) ? dead[color].filter((point) =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isSafeInteger) &&
      point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height) : [],
  ]));
}

function opponentHostname(...candidates) {
  for (const value of candidates) {
    if (typeof value !== 'string' || !value.trim() || value.length > 2048) continue;
    const address = value.trim();
    try {
      const url = new URL(address.includes('://') ? address : `https://${address}`);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      const authority = address.replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0];
      if (!authority.includes('.') && !authority.startsWith('[') && !/^localhost(?::\d+)?$/i.test(authority)) continue;
      const hostname = url.hostname.replace(/\.$/, '');
      if (hostname === 'localhost' || hostname.startsWith('[') ||
          (hostname.includes('.') && hostname.split('.').every(label =>
            /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) return hostname;
    } catch {
      // Необязательное поле. Неверный адрес не меняет название партии.
    }
  }
  return undefined;
}

function positionAfterResponse(snapshot) {
  if (snapshot.status !== 200 || !snapshot.move) return null;
  const { width, height } = snapshot.field;
  if (width * height > 1_000_000) return null;
  const board = new Uint8Array(width * height);
  const index = ([x, y]) => y * width + x;
  for (const [color, code] of [['red', 1], ['blue', 2]]) {
    const dead = new Set(snapshot.dead[color].map(index));
    for (const point of snapshot.points[color]) {
      const at = index(point);
      board[at] = code + (dead.has(at) ? 2 : 0);
    }
  }
  const { x, y } = snapshot.move;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || x >= width || y < 0 || y >= height) return null;
  const color = snapshot.you === 'red' ? 1 : 2;
  const result = applyMove(board, index([x, y]), width, height, color, 3 - color, undefined, 1);
  if (!result) return null;
  const points = { ...snapshot.points, [snapshot.you]: [...snapshot.points[snapshot.you], [x, y]] };
  const dead = {
    red: points.red.filter(point => result.board[index(point)] === 3),
    blue: points.blue.filter(point => result.board[index(point)] === 4),
  };
  return { ...snapshot, points, dead, score: { red: dead.blue.length, blue: dead.red.length }, afterResponse: true };
}

// The last opponent move is never sent as a move request. Only reconstruct it
// when exactly one legal cell remains; a timeout or resignation is still possible.
function terminalPosition(snapshot, after, allowForcedOpponent) {
  if (!after?.points || snapshot.field.width * snapshot.field.height > 10000) return null;
  const { width, height } = snapshot.field;
  const occupied = new Set([...after.points.red, ...after.points.blue].map(([x,y]) => y * width + x));
  if (occupied.size !== after.points.red.length + after.points.blue.length) return null;
  if (occupied.size === width * height) return { ...after, finalFrame: true, source: 'bot_last' };
  if (!allowForcedOpponent || occupied.size !== width * height - 1) return null;
  let index = 0;
  while (occupied.has(index)) index++;
  const point = [index % width, Math.floor(index / width)];
  const enemy = snapshot.you === 'red' ? 'blue' : 'red';
  const position = positionAfterResponse({ ...after, you: enemy, move: { x: point[0], y: point[1] } });
  if (!position) return null;
  return { ...position, you: snapshot.you, moveNo: snapshot.moveNo + 1, move: null,
    last: point, finalFrame: true, source: 'forced_opponent' };
}

// A client that owns the board can send its actual final position. Validate
// dimensions, all coordinates, ownership, score and continuity before storing.
function readFinalPosition(game, report) {
  const snapshot = game.snapshot;
  const p = report?.position;
  const { width, height } = snapshot.field;
  if (!p || p.field?.width !== width || p.field?.height !== height ||
      width * height > 22500 || !Number.isSafeInteger(p.moveNo) ||
      p.moveNo < snapshot.moveNo || p.moveNo > width * height * 4 + 20 ||
      (p.gameId !== undefined && p.gameId !== game.session.gameId) ||
      !['red', 'blue', null].includes(report.winner) ||
      !['board_full','timeout','technical','resignation','stopped'].includes(report.reason)) return null;
  const key = ([x,y]) => y * width + x;
  const valid = q => Array.isArray(q) && q.length === 2 && q.every(Number.isSafeInteger) &&
    q[0] >= 0 && q[0] < width && q[1] >= 0 && q[1] < height;
  const occupied = new Set();
  for (const c of COLORS) {
    if (!Array.isArray(p.points?.[c]) || !Array.isArray(p.dead?.[c]) ||
        p.points[c].length > width * height || p.dead[c].length > p.points[c].length) return null;
    const own = new Set();
    for (const q of p.points[c]) {
      if (!valid(q) || occupied.has(key(q))) return null;
      own.add(key(q)); occupied.add(key(q));
    }
    const dead = new Set();
    for (const q of p.dead[c]) {
      if (!valid(q) || !own.has(key(q)) || dead.has(key(q))) return null;
      dead.add(key(q));
    }
    if (!snapshot.points[c].every(q => own.has(key(q)))) return null;
  }
  if (p.last !== null && (!valid(p.last) || !occupied.has(key(p.last)))) return null;
  const score = { red: p.dead.blue.length, blue: p.dead.red.length };
  if (p.score?.red !== score.red || p.score?.blue !== score.blue) return null;
  if (report.reason === 'board_full' && occupied.size !== width * height) return null;
  const scoreWinner = score.red === score.blue ? null : score.red > score.blue ? 'red' : 'blue';
  if (report.reason === 'board_full' && report.winner !== scoreWinner) return null;
  return { field: { width, height }, points: p.points, dead: p.dead, score,
    you: snapshot.you, moveNo: Math.max(0, p.moveNo - 1), last: p.last, move: null, afterResponse: true, finalFrame: true,
    source: 'reported', winner: report.winner, reason: report.reason };
}

function compareActivity(a, b) {
  return a.session.lastActivityAt - b.session.lastActivityAt || a.session.activityOrder - b.session.activityOrder;
}

function describeGame(game) {
  const { id, gameId, field, startedAt, lastActivityAt } = game.session;
  return {
    id, gameId, title: game.opponentDomain ? `${game.opponentDomain} · ${id}` : id,
    opponentDomain: game.opponentDomain ?? null, field, startedAt: game.historyStartedAt ?? startedAt, lastActivityAt, active: game.session.endedAt === undefined,
    mode: game.mode, you: game.snapshot.you,
    moveCount: game.moves.size, revision: game.sequence, lastMoveAt: game.lastMoveAt,
    score: game.snapshot.score,
  };
}

export function createDashboard({ historyFile } = {}) {
  const startedAt = performance.now();
  const games = new Map();
  let recent = [];
  const deleted = new Map();
  const responses = new WeakMap();
  const analysis = new WeakMap();
  const prefixes = new WeakMap();
  let moves = 0;
  let totalMs = 0;
  let maxMs = 0;
  let fallbacks = 0;
  let errors = 0;
  let recordingErrors = 0;
  let lastRequestAt = null;

  let dirty = false;
  let saveTimer;

  function prune() {
    const oldest = Date.now() - RETENTION_MS;
    for (const [id, game] of games) {
      if (game.lastMoveAt <= oldest) {
        games.delete(id);
        dirty = true;
      }
    }
    for (const [id, entry] of deleted) {
      if (entry.deletedAt <= oldest) {
        deleted.delete(id);
        dirty = true;
      }
    }
    recent = recent.filter(entry => games.has(entry.sessionId));
  }

  function flush() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    prune();
    if (!historyFile || !dirty) return;
    const temporary = historyFile + '.tmp';
    mkdirSync(path.dirname(historyFile), { recursive: true });
    try {
      writeFileSync(temporary, JSON.stringify({
        games: Array.from(games.values(), game => ({ ...game, moves: [...game.moves] })),
        recent, deleted: [...deleted],
      }), { mode: 0o600 });
      renameSync(temporary, historyFile);
      dirty = false;
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  function scheduleSave() {
    if (!historyFile || !dirty || saveTimer) return;
    saveTimer = setTimeout(() => {
      try { flush(); } catch (error) {
        recordingErrors++;
        console.error('Не удалось сохранить историю панели:', error.message);
      }
    }, 500);
    saveTimer.unref();
  }

  if (historyFile) {
    try {
      const saved = JSON.parse(readFileSync(historyFile, 'utf8'));
      const records = saved.games.slice(0, MAX_GAMES).map(game => ({
        ...game, moves: new Map(game.moves.slice(-MAX_MOVES)),
      }));
      const removals = new Map(saved.deleted ?? []);
      recent = (saved.recent ?? []).slice(0, MAX_RECENT_MOVES);
      for (const game of records) games.set(game.session.id, game);
      for (const [id, entry] of removals) deleted.set(id, entry);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        recordingErrors++;
        console.error('Не удалось загрузить историю панели:', error.message);
      }
    }
    prune();
    scheduleSave();
    setInterval(() => { prune(); scheduleSave(); }, 60_000).unref();
  }

  function clean() {
    prune();
    scheduleSave();
  }

  function gameAnalysis(game) {
    let cached = analysis.get(game);
    if (cached?.revision !== game.sequence || cached.endedAt !== game.session.endedAt) {
      const snapshot = game.snapshot;
      if (!responses.has(snapshot) && snapshot.field.width * snapshot.field.height <= 10000) {
        let computed = null;
        try { computed = positionAfterResponse(snapshot); } catch { /* Missing or invalid historic state. */ }
        responses.set(snapshot, computed);
      }
      const after = responses.get(snapshot) ?? (snapshot.scoreAfter ? { score: snapshot.scoreAfter } : null);
      const finalPosition = game.finalPosition ?? terminalPosition(snapshot, after, game.session.sandboxShared);
      cached = {
        finalPosition,
        revision: game.sequence, endedAt: game.session.endedAt, exportedAt: new Date().toISOString(),
        summary: describeAnalysis(game, after, BOT_VERSION, finalPosition),
      };
      analysis.set(game, cached);
    }
    return cached;
  }

  function rememberRecent(game, record) {
    const { gameId, id: sessionId } = game.session;
    const { moveNo, you, last, move, fallback, receivedAt } = record;
    const previous = recent.findIndex(entry => entry.sessionId === sessionId && entry.moveNo === moveNo);
    if (previous !== -1) recent.splice(previous, 1);
    recent.unshift({ gameId, sessionId, moveNo, you, last, move, fallback, receivedAt });
    if (recent.length > MAX_RECENT_MOVES) recent.pop();
  }

  function movePrefix(session, field, moveNo) {
    if(session.sandboxShared)return null;
    for (const previous of games.values()) {
      if (previous.session.gameId !== session.gameId || previous.session.id === session.id) continue;
      const prefix = prefixes.get(previous);
      if (!prefix) continue;
      prefixes.delete(previous);
      if (moveNo !== prefix.moveNo + 2 ||
          field.width !== previous.session.field.width || field.height !== previous.session.field.height) continue;

      // Только подтверждённая смена сессии переносит предшествовавшие точные повторы.
      const records = Array.from(previous.moves).filter(([key]) => key >= prefix.firstKey);
      if (!records.length) continue;
      const transferred = new Set(records.map(([, item]) => item.moveNo));
      recent = recent.filter(entry => entry.sessionId !== previous.session.id || !transferred.has(entry.moveNo));
      for (const [key, record] of records) {
        previous.moves.delete(key);
        previous.replayBytes = Math.max(0, (previous.replayBytes ?? 0) - replayBytes(record));
      }
      previous.sequence++;
      previous.lastMoveAt = Array.from(previous.moves.values()).reduce((latest, item) =>
        Math.max(latest, item.receivedAt), previous.snapshot.receivedAt);
      return { records, snapshot: prefix.snapshot };
    }
    return null;
  }

  function appendMove(game, record) {
    game.sequence++;
    game.moves.set(game.sequence, record);
    game.replayBytes = (game.replayBytes ?? 0) + replayBytes(record);
    if (game.moves.size > MAX_MOVES) {
      const oldest = game.moves.keys().next().value;
      game.replayBytes -= replayBytes(game.moves.get(oldest));
      game.moves.delete(oldest);
    }
  }

  return {
    record({ request, session, mode, opponent, move, fallback, receivedAt, durationMs, status, replayed = false, strategy }) {
      lastRequestAt = Math.max(lastRequestAt ?? receivedAt, receivedAt);
      if (status === 200) {
        moves += 1;
        totalMs += durationMs;
        maxMs = Math.max(maxMs, durationMs);
        fallbacks += Number(fallback);
      } else {
        errors += 1;
      }
      if (!request || !session) return;
      clean();
      if (deleted.has(session.id) || session.historyDeleted) return;

      const { moveNo, you, last, points } = request;
      const { width, height } = request.field;
      const field = { width, height };
      const score = readScore(request.score);
      const arenaMode = MODES.has(mode) ? mode : 'unknown';
      const record = { moveNo, mode: arenaMode, you, field, last: last ?? null, move, durationMs, fallback, score, receivedAt, status,
        ...(!fallback && status === 200 && ['search-v7', 'portfolio', 'pool-baseline', 'pool-race', 'proof-retained', 'development', 'development-pincer', 'portfolio-baseline', 'portfolio-used', 'anchor-route-race', 'trajectory-advisor', 'deadline-checkpoint'].includes(strategy) ? { strategy } : {}) };
      let game = games.get(session.id);
      if (!game) {
        game = { session, moves: new Map(), sequence: 0, mode: 'unknown' };
        const prefix = movePrefix(session, field, moveNo);
        if (prefix) {
          game.historyStartedAt = prefix.records[0][1].receivedAt;
          game.snapshot = prefix.snapshot;
          for (const [, item] of prefix.records) {
            appendMove(game, item);
            rememberRecent(game, item);
          }
        }
      }

      let prefix = prefixes.get(game);
      const opening = you === 'red' ? 1 : 2;
      const beginsPrefix = replayed && moveNo === opening && moveNo < game.snapshot?.moveNo && prefix?.moveNo !== opening;
      const continuesPrefix = replayed && prefix && (moveNo === prefix.moveNo || moveNo === prefix.moveNo + 2);
      if (beginsPrefix) prefix = { firstKey: game.sequence + 1 };
      if (!beginsPrefix && !continuesPrefix) {
        prefixes.delete(game);
        prefix = undefined;
      }

      const snapshot = { ...record, points: { red: points.red, blue: points.blue }, dead: readDead(request.dead, field) };
      let budget = REPLAY_BYTES_PER_GAME - (game.replayBytes ?? 0);
      const previous = prefix ? prefix.snapshot : game.snapshot;
      if (previous && moveNo > previous.moveNo) {
        const delta = replayDelta(previous, snapshot, budget);
        if (delta) {
          record.deadDelta = delta;
          budget -= replayBytes(record);
        }
      }
      let after = null;
      if (width * height <= 10_000) {
        try { after = positionAfterResponse(snapshot); } catch {
          // Ошибка расчёта статистики не исключает ход из истории.
        }
      }
      Object.assign(record, moveAnalysis(request, snapshot, after, budget));
      Object.assign(snapshot, record);
      if (prefix) {
        prefix.moveNo = moveNo;
        // Один временный снимок небольшого поля помогает связать первую дельту новой партии.
        if (points.red.length + points.blue.length <= 400 &&
            snapshot.dead.red.length + snapshot.dead.blue.length <= 400) prefix.snapshot = snapshot;
        else prefix.snapshot = undefined;
        prefixes.set(game, prefix);
      } else if (!game.snapshot || moveNo > game.snapshot.moveNo ||
          (moveNo === game.snapshot.moveNo && receivedAt >= game.snapshot.receivedAt)) {
        if (moveNo === game.snapshot?.moveNo && game.snapshot.deadDelta && !record.deadDelta) {
          snapshot.deadDelta = game.snapshot.deadDelta;
        }
        game.snapshot = snapshot;
        if (after) responses.set(snapshot, { ...snapshot, ...after, points: after.points, dead: after.dead,
          score: after.score, deadDelta: snapshot.deadDelta });
      }
      if (!game.opponentDomain) {
        game.opponentDomain = opponentHostname(
          request.opponentDomain, request.opponentUrl, request.opponentHost, request.opponent?.domain, request.opponent?.host,
          request.opponent?.url, request.opponent?.address, request.opponent, opponent,
        );
      }
      if (arenaMode !== 'unknown') game.mode = arenaMode;
      game.lastMoveAt = Math.max(game.lastMoveAt ?? receivedAt, receivedAt);
      appendMove(game, record);
      games.set(session.id, game);
      if (games.size > MAX_GAMES) {
        const oldest = Array.from(games.values()).reduce((a, b) => compareActivity(a, b) <= 0 ? a : b);
        games.delete(oldest.session.id);
      }

      dirty = true;
      scheduleSave();
      if (status === 200) rememberRecent(game, record);
    },
    flush,
    sessionChanged() {
      dirty = true;
      scheduleSave();
    },
    reportEnd(id, report) {
      const game = games.get(id);
      if (!game) return false;
      const final = readFinalPosition(game, report);
      if (!final) return false;
      if (game.finalPosition) return JSON.stringify(game.finalPosition) === JSON.stringify(final);
      game.finalPosition = final;
      game.sequence++;
      game.session.endedAt ??= Date.now();
      dirty = true;
      scheduleSave();
      return true;
    },
    restore() {
      clean();
      return [
        ...games.values(),
        ...deleted.values(),
      ].sort(compareActivity);
    },
    remove(id, metadata) {
      clean();
      const game = games.get(id);
      if (!game) return false;
      const oldRecent = recent;
      const removed = { ...metadata, session: { ...game.session, historyDeleted: true }, deletedAt: Date.now() };
      deleted.set(id, removed);
      games.delete(id);
      recent = recent.filter(entry => entry.sessionId !== id);
      dirty = true;
      try {
        flush();
      } catch (error) {
        deleted.delete(id);
        games.set(id, game);
        recent = oldRecent;
        scheduleSave();
        throw error;
      }
      game.session.historyDeleted = true;
      return true;
    },
    recordError() {
      recordingErrors += 1;
    },
    status(version) {
      return {
        version, uptimeSeconds: (performance.now() - startedAt) / 1000,
        moves, averageMoveMs: moves ? totalMs / moves : 0, maxMoveMs: maxMs,
        fallbackMoves: fallbacks, errors, recordingErrors, lastRequestAt,
      };
    },
    list() {
      clean();
      return Array.from(games.values()).sort((a, b) => compareActivity(b, a)).map(game => {
        const { gaps, ...summary } = gameAnalysis(game).summary;
        return { ...describeGame(game), ...summary };
      });
    },
    hasSession(id) {
      return games.has(id) || deleted.has(id);
    },
    recent() {
      clean();
      if (!recent.length && games.size) {
        // Старые файлы истории могли не содержать отдельной ленты.
        const latest = [];
        for (const game of games.values()) {
          for (const record of game.moves.values()) {
            if (record.status !== 200 || !record.move) continue;
            const duplicate = latest.findIndex(entry => entry.game === game && entry.record.moveNo === record.moveNo);
            if (duplicate !== -1) latest.splice(duplicate, 1);
            const next = latest.findIndex(entry => entry.record.receivedAt > record.receivedAt);
            latest.splice(next === -1 ? latest.length : next, 0, { game, record });
            if (latest.length > MAX_RECENT_MOVES) latest.shift();
          }
        }
        for (const { game, record } of latest) rememberRecent(game, record);
        if (recent.length) { dirty = true; scheduleSave(); }
      }
      return recent;
    },
    get(id) {
      clean();
      const game = games.get(id);
      if (!game) return null;
      if (!responses.has(game.snapshot)) responses.set(game.snapshot, positionAfterResponse(game.snapshot));
      const { summary, exportedAt, finalPosition } = gameAnalysis(game);
      return {
        ...describeGame(game), ...summary, schemaVersion: DASHBOARD_SCHEMA_VERSION, exportedAt,
        moves: Array.from(game.moves.values(), record => ({ ...record, latencyMs: record.durationMs })),
        snapshot: game.snapshot,
        afterResponse: responses.get(game.snapshot),
        finalPosition: finalPosition ?? null,
      };
    },
  };
}

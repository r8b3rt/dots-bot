import { randomUUID } from 'node:crypto';
import { applyMove } from '../bot/index.js';
import { computeMove } from './compute-move.js';

const TTL = 60 * 60 * 1000;
const MAX_SESSIONS = 64;
const MAX_WORKERS = 2;
const COOKIE = 'dots_site_player';

function websiteRequest(req) {
  if (req.headers['sec-fetch-site'] !== 'same-origin') return false;
  const host = req.headers.host;
  try {
    const origin = new URL(req.headers.origin);
    return ['http:', 'https:'].includes(origin.protocol) && req.headers.origin === origin.origin
      && (origin.origin === 'https://d03.projectset.ru' || origin.host === host);
  } catch { return false; }
}

function playerCookie(req) {
  const match = (req.headers.cookie ?? '').match(/(?:^|;\s*)dots_site_player=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:;|$)/);
  return match?.[1];
}

function move(game, index, elapsed = null) {
  const previous = game.board;
  const color = game.moves.length % 2 + 1;
  const next = applyMove(previous, index, game.n, game.n, color, 3 - color, undefined, 1).board;
  const undo = [];
  for (let i = 0; i < next.length; i++) if (next[i] !== previous[i]) undo.push(i, previous[i]);
  game.moves.push({ index, elapsed, undo: Uint16Array.from(undo) });
  game.board = next;
}

function rewind(game, length) {
  while (game.moves.length > length) {
    const { undo } = game.moves.pop();
    for (let i = 0; i < undo.length; i += 2) game.board[undo[i]] = undo[i + 1];
  }
}

function coordinate(game, index) {
  return [index % game.n, Math.floor(index / game.n)];
}

function indexAt(game, point) {
  if (!Array.isArray(point) || point.length !== 2 ||
      !point.every((v) => Number.isInteger(v) && v >= 0 && v < game.n)) return -1;
  return point[1] * game.n + point[0];
}

function position(game) {
  const name = ['', 'red', 'blue'];
  const points = { red: [], blue: [] };
  const dead = { red: [], blue: [] };
  const score = { red: 0, blue: 0 };
  for (let i = 0; i < game.board.length; i++) {
    const code = game.board[i];
    if (!code) continue;
    const owner = code > 2 ? code - 2 : code;
    const p = coordinate(game, i);
    points[name[owner]].push(p);
    if (code > 2) { dead[name[owner]].push(p); score[name[3 - owner]]++; }
  }
  return {
    gameId: game.id, moveNo: game.moves.length + 1, you: game.human === 'red' ? 'blue' : 'red',
    field: { width: game.n, height: game.n }, points, dead, score,
    last: game.moves.length ? coordinate(game, game.moves.at(-1).index) : null,
    moveTimeoutMs: 2000, timeLeftMs: 900000,
  };
}

export function createSitePlay({ readJson, sendJson, sendError, history }) {
  const sessions = new Map();
  let activeWorkers = 0;

  function finished(game) {
    if (game.moves.length !== game.board.length) return undefined;
    const { red, blue } = position(game).score;
    return { state: "finished", end: { reason: "Поле заполнено", winner: red === blue ? null : red > blue ? "red" : "blue" } };
  }
  async function archive(game, from, terminal) {
    if (!history || !game.usedBot) return;
    try {
      await history.record(game, Math.min(from, game.archivedPly), terminal);
      game.archivedPly = game.moves.length;
    } catch (error) {
      console.error("Не удалось сохранить историю игры сайта:", error.code ?? error.name);
    }
  }
  async function closeGame(game, data) {
    sessions.delete(game.id);
    const { ply, point, resigned } = data;
    const from = Math.min(game.archivedPly, game.moves.length);
    const last = indexAt(game, point);
    // The browser may finish with one human move, or resign after undoing. A
    // final bot move never comes from the browser and cannot be forged here.
    if (Number.isInteger(ply) && ply >= 0 && ply <= game.board.length) {
      if (ply === game.moves.length + 1 && ply % 2 === (game.human === "red" ? 1 : 0) && last >= 0 && !game.board[last]) move(game, last);
      else if (ply < game.moves.length && (ply === 0 || game.moves[ply-1].index === last)) rewind(game, ply);
    }
    const result = finished(game) ?? (resigned === true
      ? { state: "resigned", end: { reason: "Сдача", winner: game.human === "red" ? "blue" : "red" } }
      : { state: "left" });
    await archive(game, Math.min(from,game.moves.length), result);
  }

  return async function handleSitePlay(req, res, pathname) {
    const fail = (status, code, message) => sendError(res, status, code, message);
    if (!websiteRequest(req)) return fail(403, 'website_only', 'Эта партия запускается со страницы игры.');
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return fail(405, 'method_not_allowed', 'Ожидается запрос страницы игры.');
    }
    let body;
    try { body = await readJson(req, 2048); }
    catch (error) { return fail(error.statusCode || 400, error.code || 'invalid_request', error.message); }
    const now = Date.now();
    const browser = playerCookie(req);

    if (pathname === '/play/session') {
      const { n, human } = body ?? {};
      if (!Number.isInteger(n) || n < 1 || n > 150 || !['red', 'blue'].includes(human)) {
        return fail(400, 'invalid_game', 'Проверьте размер поля и цвет.');
      }
      for (const [id, game] of sessions) if (game.expires <= now && !game.busy) sessions.delete(id);
      // Do not let a recently-created or active game be replaced by another browser.
      const owner = browser ?? randomUUID();
      const existing = [...sessions.values()].filter((game) => game.owner === owner);
      if (existing.length >= 4) {
        const disposable = existing.find((game) => !game.busy);
        if (!disposable) return fail(429, 'busy', 'Дождитесь ответа в текущей партии.');
        sessions.delete(disposable.id);
      }
      if (sessions.size >= MAX_SESSIONS) return fail(429, 'busy', 'Сейчас слишком много партий. Попробуйте позже.');
      const id = randomUUID();
      sessions.set(id, { id, owner, n, human, board: new Uint8Array(n * n), moves: [], startedAt: now, archivedPly: 0, expires: now + TTL });
      if (!browser) {
        const secure = req.headers.origin.startsWith('https://') ? '; Secure' : '';
        res.setHeader('Set-Cookie', COOKIE + '=' + owner + '; Path=/play/; HttpOnly; SameSite=Strict' + secure);
      }
      return sendJson(res, 201, { id });
    }
    const game = sessions.get(body?.id);
    if (!browser || !game || game.owner !== browser || game.expires <= now) {
      return fail(410, 'game_expired', 'Партия больше не доступна. Начните новую игру.');
    }
    if (pathname === '/play/session/end') {
      if (game.busy) game.closeRequest ??= body;
      else await closeGame(game, body);
      return sendJson(res, 200, { ok: true });
    }
    if (game.busy) return fail(409, 'busy', 'Бот уже рассчитывает ход.');

    const { ply, point } = body;
    const botRed = game.human === 'blue';
    const limit = game.board.length - 1;
    if (!Number.isInteger(ply) || ply < 0 || ply > limit || ply % 2 !== (botRed ? 0 : 1)) {
      return fail(400, 'invalid_turn', 'Номер хода не совпадает с партией.');
    }
    const base = ply === 0 ? 0 : ply - 1;
    const humanIndex = ply === 0 ? -1 : indexAt(game, point);
    if (base > game.moves.length || (ply > 0 && humanIndex < 0) || (ply === 0 && point !== null)) {
      return fail(400, 'invalid_turn', 'Проверьте свой последний ход.');
    }
    if (game.moves.length > ply && (ply === 0 || game.moves[base].index === humanIndex)) {
      const [x, y] = coordinate(game, game.moves[ply].index);
      if (game.moves.length > ply + 1) {
        rewind(game, ply + 1);
        game.busy = true;
        try { await archive(game, ply + 1); }
        finally { game.busy = false; if (game.closeRequest) await closeGame(game, game.closeRequest); }
      }
      // A queued close may already have rewound or removed this game.
      if (!res.destroyed) return sendJson(res, 200, { x, y });
      return;
    }
    if (activeWorkers >= MAX_WORKERS) return fail(429, 'busy', 'Бот занят. Повторите ход через несколько секунд.');
    if (ply && game.moves[base]?.index !== humanIndex) {
      rewind(game, base);
      if (game.board[humanIndex]) return fail(400, 'invalid_turn', 'Эта точка уже занята.');
      move(game, humanIndex);
    }
    if (game.moves.length !== ply) return fail(400, 'invalid_turn', 'Порядок ходов нарушен.');

    game.busy = true;
    activeWorkers++;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    res.once('close', cancel);
    try {
      const computedAt = Date.now();
      const result = await computeMove(position(game), abort.signal);
      if (abort.signal.aborted) return;
      const i = indexAt(game, [result?.x, result?.y]);
      if (i < 0 || game.board[i]) return fail(503, 'unavailable', 'Не удалось получить допустимый ход. Повторите попытку.');
      move(game, i, Date.now() - computedAt);
      game.usedBot = true;
      game.expires = Date.now() + TTL;
      await archive(game, base, finished(game));
      if (!abort.signal.aborted) sendJson(res, 200, result);
    } catch {
      if (!abort.signal.aborted) fail(503, 'unavailable', 'Бот не успел ответить. Повторите попытку.');
    } finally {
      res.removeListener('close', cancel);
      game.busy = false;
      activeWorkers--;
      if (game.closeRequest) await closeGame(game, game.closeRequest);
    }
  };
}


import { constants } from 'node:fs';
import { lstat, open, mkdir, rename, readdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { applyMove } from '../bot/index.js';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PAGE_SIZE = 25;
const TTL = 60 * 60 * 1000;
const MAX_JOURNAL = 6 * 1024 * 1024;
const O_NOFOLLOW = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0);
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;
const missing = error => ['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code);

async function mapLimited(items, width, visit) {
  const values = [];
  for (let i = 0; i < items.length; i += width) {
    values.push(...await Promise.all(items.slice(i, i + width).map(visit)));
  }
  return values;
}

function scoreBoard(board) {
  const score = { red: 0, blue: 0 };
  for (const cell of board) {
    if (cell === 4) score.red++;
    else if (cell === 3) score.blue++;
  }
  return score;
}

function archivedScore(n, steps, stored) {
  if (stored && ['red', 'blue'].every(c => Number.isInteger(stored[c]) && stored[c] >= 0 && stored[c] <= steps.length)
      && stored.red + stored.blue <= steps.length) return { red: stored.red, blue: stored.blue };
  // Older journals lack score snapshots. Limit work per history request;
  // the full score is always available when replaying the game.
  if (n * n * steps.length > 500_000) return undefined;
  let board = new Uint8Array(n * n);
  for (const [ply, { point: [x,y] }] of steps.entries()) {
    const index = y * n + x;
    if (board[index]) return undefined;
    const color = ply % 2 + 1;
    board = applyMove(board, index, n, n, color, 3 - color, undefined, 1).board;
  }
  return scoreBoard(board);
}

function parse(rows) {
  let first, last;
  const steps = [];
  for (const row of rows) {
    if (!row || !Number.isInteger(row.n) || row.n < 1 || row.n > 150
        || !['red', 'blue'].includes(row.human)
        || !Number.isSafeInteger(row.startedAt) || row.startedAt < 0 || !Number.isSafeInteger(row.at) || row.at < row.startedAt || row.at > 8640000000000000
        || !Number.isInteger(row.from) || row.from < 0 || row.from > steps.length
        || !Array.isArray(row.steps) || row.from + row.steps.length > row.n ** 2
        || (first && (row.n !== first.n || row.human !== first.human || row.startedAt !== first.startedAt))) break;
    if (!row.steps.every(step => step && Array.isArray(step.point) && step.point.length === 2
        && step.point.every(n => Number.isInteger(n) && n >= 0 && n < row.n))) break;
    first ??= row;
    steps.length = row.from;
    for (const step of row.steps) {
      // Only replay fields belong in an export, even if a legacy record says more.
      steps.push({ point: step.point, elapsed: Number.isFinite(step.elapsed) ? step.elapsed : null,
        spent: 0, error: '', random: false });
    }
    last = row;
  }
  return first && { first, last, steps };
}

export function createSiteHistory(directory, { maxJournalBytes = MAX_JOURNAL } = {}) {
  const events = directory ? null : new Map();
  const file = (id) => join(directory, id + '.jsonl');
  let fileIndex, indexPromise, scanWrites;
  let indexExpiresAt = 0;
  const operations = new Map(), removedUntil = new Map();
  let sweepAt = 0;

  function sweepRemoved(now) {
    if (now < sweepAt) return;
    for (const [id, until] of removedUntil) if (until <= now) removedUntil.delete(id);
    sweepAt = now + 60_000;
  }
  async function separately(id, work) {
    const previous = operations.get(id);
    let done;
    const gate = new Promise(resolve => { done = resolve; });
    operations.set(id, gate);
    try { await previous; return await work(); }
    finally {
      if (operations.get(id) === gate) operations.delete(id);
      done();
    }
  }

  async function regularFile(id) {
    const info = await lstat(file(id));
    return info.isFile() ? info : null;
  }

  function* decode(raw) {
    let offset = 0;
    for (let end; (end = raw.indexOf('\n', offset)) >= 0; offset = end + 1) {
      try { yield JSON.parse(raw.slice(offset, end)); }
      catch { break; }
    }
  }

  async function diskRows(id) {
    let fh;
    let raw;
    try {
      const expected = await regularFile(id);
      if (!expected || expected.size > maxJournalBytes) return null;
      fh = await open(file(id), constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      const actual = await fh.stat();
      if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino
          || actual.size > maxJournalBytes) return null;
      // Read only the observed size; a concurrent append cannot enlarge this read.
      const bytes = Buffer.allocUnsafe(actual.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await fh.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      raw = bytes.toString('utf8', 0, offset);
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    } finally { await fh?.close(); }
    // A hard stop can leave the last write incomplete. Decode the valid prefix
    // lazily so untrusted file structure never becomes a second in-memory log.
    return decode(raw);
  }

  async function get(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const rows = events?.get(id) ?? (directory && await diskRows(id));
    const replay = rows && parse(rows);
    if (!replay) return null;
    const { first, last, steps } = replay;
    const { n, human, startedAt } = first;
    const state = ['finished', 'resigned', 'left'].includes(last.state)
      ? last.state : last.at + TTL <= Date.now() ? 'left' : 'active';
    const end = state === 'finished' && ['red','blue',null].includes(last.end?.winner)
      ? { reason: 'Поле заполнено', winner: last.end.winner }
      : state === 'resigned' ? { reason: 'Сдача', winner: human === 'red' ? 'blue' : 'red' } : undefined;
    return {
      version: 1,
      settings: { n, mode: 'project', human, address: 'https://d03.projectset.ru', timeout: 5000, chance: 0 },
      steps,
      end,
      siteMatch: { id, startedAt, updatedAt: last.at, state, ...(last.score ? { score: archivedScore(n, steps, last.score) } : {}) },
    };
  }

  async function diskIndex() {
    if (indexPromise) return await indexPromise;
    if (fileIndex && Date.now() < indexExpiresAt) return fileIndex;
    scanWrites = new Map();
    indexPromise = (async () => {
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); }
      catch (error) { if (missing(error)) return new Map([...scanWrites].filter(([,at]) => at !== null)); throw error; }
      const ids = entries.filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
        .map(entry => entry.name.slice(0, -6)).filter(id => ID.test(id));
      const indexed = await mapLimited(ids, 12, async id => {
        try {
          const info = await regularFile(id);
          return info && [id, info.mtimeMs];
        } catch (error) {
          if (missing(error)) return null;
          throw error;
        }
      });
      const result = new Map(indexed.filter(Boolean));
      for (const [id, at] of scanWrites) {
        if (at === null) result.delete(id);
        else result.set(id, at);
      }
      return result;
    })();
    try {
      fileIndex = await indexPromise;
      indexExpiresAt = Date.now() + 5000;
      return fileIndex;
    } finally { indexPromise = undefined; scanWrites = undefined; }
  }

  function makeRow(game, from, terminal, at) {
    return {
      n: game.n, human: game.human, startedAt: game.startedAt, at, from,
      steps: game.moves.slice(from).map(({ index, elapsed }) => ({
        point: [index % game.n, Math.floor(index / game.n)], elapsed, spent: 0, error: '', random: false,
      })),
      ...(game.board ? { score: scoreBoard(game.board) } : {}),
      ...terminal,
    };
  }
  return {
    async record(game, from, terminal = {}) {
      if (typeof game.id !== 'string' || !ID.test(game.id)) throw new TypeError('Invalid website game identifier');
      return separately(game.id, async () => {
        const now = Date.now();
        sweepRemoved(now);
        if ((removedUntil.get(game.id) ?? 0) > now) return;
        const row = makeRow(game, from, terminal, now);
        if (directory) {
          await mkdir(directory, { recursive: true, mode: 0o700 });
          let info;
          try {
            info = await regularFile(game.id);
            if (!info) throw Error('Website game archive expects a regular file');
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
          const data = JSON.stringify(row) + '\n';
          if ((info?.size ?? 0) + Buffer.byteLength(data) <= maxJournalBytes) {
            const fh = await open(file(game.id), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
            try {
              const actual = await fh.stat();
              if (!actual.isFile() || (info && (actual.dev !== info.dev || actual.ino !== info.ino))) throw Error('Website game archive changed');
              await fh.appendFile(data, 'utf8');
            } finally { await fh.close(); }
          } else {
            // Repeated undo can grow the journal indefinitely. Collapse it to the
            // authoritative current branch, retaining exactly the downloadable replay.
            const complete = JSON.stringify(makeRow(game, 0, terminal, now)) + '\n';
            if (Buffer.byteLength(complete) > maxJournalBytes) throw Error('Website game replay exceeds storage budget');
            const temporary = join(directory, game.id + '.' + randomUUID() + '.tmp');
            try {
              await writeFile(temporary, complete, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
              await rename(temporary, file(game.id));
            } finally { await unlink(temporary).catch(() => {}); }
          }
          fileIndex?.set(game.id, now);
          scanWrites?.set(game.id, now);
        } else {
          const rows = events.get(game.id) ?? [];
          // Standalone embedders without a persistence directory still only need
          // the latest branch, not unbounded undo events.
          if (rows.length >= 1000) events.set(game.id, [makeRow(game, 0, terminal, now)]);
          else { rows.push(row); events.set(game.id, rows); }
        }
      });
    },
    get,
    async remove(id) {
      if (typeof id !== 'string' || !ID.test(id)) return 'missing';
      return separately(id, async () => {
        const replay = await get(id);
        if (!replay) return 'missing';
        if (replay.siteMatch.state === 'active') return 'active';
        if (directory) {
          try { await unlink(file(id)); }
          catch (error) { if (!missing(error)) throw error; }
          fileIndex?.delete(id);
          scanWrites?.set(id, null);
        } else events.delete(id);
        const now = Date.now();
        sweepRemoved(now);
        // A late response from an old game must never recreate a deleted replay.
        removedUntil.set(id, now + 2 * TTL);
        return 'removed';
      });
    },
    async list(offset) {
      const ids = directory ? [...await diskIndex()] : [...events].map(([id, rows]) => [id, rows.at(-1).at]);
      ids.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const items = (await mapLimited(ids.slice(offset, offset + PAGE_SIZE), 4, async ([id]) => {
        const match = await get(id);
        return match && { ...match.siteMatch, n: match.settings.n, mode: match.settings.mode,
          human: match.settings.human, moves: match.steps.length,
          score: archivedScore(match.settings.n, match.steps, match.siteMatch.score),
          ...(match.end ? { winner: match.end.winner } : {}) };
      })).filter(Boolean);
      return { items, next: offset + PAGE_SIZE < ids.length ? offset + PAGE_SIZE : null };
    },
  };
}

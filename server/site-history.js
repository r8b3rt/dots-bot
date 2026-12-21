import { appendFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PAGE_SIZE = 25;
const TTL = 60 * 60 * 1000;

export function createSiteHistory(directory) {
  const events = directory ? null : new Map();
  const file = (id) => join(directory, id + '.jsonl');
  async function get(id) {
    if (!ID.test(id)) return null;
    let rows = events?.get(id);
    if (directory) {
      let raw;
      try { raw = await readFile(file(id), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      // A hard stop can leave the very last write incomplete. Keep prior moves.
      const lines = raw.split('\n').slice(0, -1);
      rows = [];
      for (const line of lines) {
        try { rows.push(JSON.parse(line)); }
        catch { break; }
      }
    }
    if (!rows?.length) return null;
    const steps = [];
    let last;
    for (const row of rows) {
      steps.length = row.from;
      for (const step of row.steps) steps.push(step);
      last = row;
    }
    const { n, human, startedAt } = rows[0];
    const state = last.state ?? (last.at + TTL <= Date.now() ? 'left' : 'active');
    return {
      version: 1,
      settings: { n, mode: 'project', human, address: 'https://d03.projectset.ru', timeout: 5000, chance: 0 },
      steps,
      end: last.end,
      siteMatch: { id, startedAt, updatedAt: last.at, state },
    };
  }
  return {
    async record(game, from, terminal = {}) {
      const row = {
        n: game.n, human: game.human, startedAt: game.startedAt, at: Date.now(), from,
        steps: game.moves.slice(from).map(({ index, elapsed }) => ({
          point: [index % game.n, Math.floor(index / game.n)], elapsed, spent: 0, error: '', random: false,
        })),
        ...terminal,
      };
      if (directory) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await appendFile(file(game.id), JSON.stringify(row) + '\n', { encoding: 'utf8', mode: 0o600 });
      } else {
        const rows = events.get(game.id) ?? [];
        rows.push(row);
        events.set(game.id, rows);
      }
    },
    get,
    async list(offset) {
      let files;
      if (directory) {
        try { files = (await readdir(directory)).filter((name) => name.endsWith('.jsonl') && ID.test(name.slice(0, -6))); }
        catch (error) { if (error.code === 'ENOENT') return { items: [], next: null }; throw error; }
      }
      const ids = files ? await Promise.all(files.map(async (name) => {
        const info = await stat(join(directory, name));
        return [name.slice(0, -6), info.mtimeMs];
      })) : [...events].map(([id, rows]) => [id, rows.at(-1).at]);
      ids.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const items = (await Promise.all(ids.slice(offset, offset + PAGE_SIZE).map(async ([id]) => {
        const match = await get(id);
        return match && { ...match.siteMatch, n: match.settings.n, human: match.settings.human, moves: match.steps.length };
      }))).filter(Boolean);
      return { items, next: offset + PAGE_SIZE < ids.length ? offset + PAGE_SIZE : null };
    },
  };
}

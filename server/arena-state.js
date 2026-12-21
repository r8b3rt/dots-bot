import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function openArenaState(filename, paused = process.env.DOTS_INITIAL_ARENA_PAUSED === '1') {
  function save(enabled) {
    mkdirSync(dirname(filename), { recursive: true });
    const temp = filename + '.tmp';
    writeFileSync(temp, JSON.stringify({ enabled }), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, filename);
  }

  let enabled = !paused;
  try {
    const data = JSON.parse(readFileSync(filename, 'utf8'));
    if (typeof data.enabled !== 'boolean') throw new Error('некорректное состояние');
    enabled = data.enabled;
  } catch (error) {
    if (error.code === 'ENOENT') {
      try { save(enabled); }
      catch (writeError) { console.error('Не удалось сохранить начальное состояние арены:', writeError.message); }
    } else {
      console.error('Не удалось прочитать состояние арены:', error.message);
      enabled = false;
    }
  }
  return { enabled, save };
}

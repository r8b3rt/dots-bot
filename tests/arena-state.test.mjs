import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openArenaState } from '../server/arena-state.js';

test('initial arena pause is seeded once and manual changes survive reopening', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dots-arena-switch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'arena-state.json');
  const first = openArenaState(file, true);
  assert.equal(first.enabled, false);
  assert.equal(openArenaState(file, false).enabled, false);
  first.save(true);
  assert.equal(openArenaState(file, true).enabled, true);
  first.save(false);
  assert.equal(openArenaState(file, false).enabled, false);
});

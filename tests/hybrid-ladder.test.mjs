import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove as hybrid } from '../ai/hybrid.js';
import { DotsGame } from './support/arena-reference.mjs';

const prefix = JSON.parse(readFileSync(new URL('./fixtures/hybrid-seed616-prefix.json', import.meta.url)));

test('гибрид защищает группу от вилки, которая выигрывает один лишний камень', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [ply, expected, immediate, direct, setup, endings] of [
    [74, [10, 7], 2, [9, 7], [10, 7], [[9, 8], [10, 8]]],
    [82, [5, 0], 3, [5, 1], [5, 0], [[4, 0], [4, 1]]],
    [100, [13, 10], 6, [12, 10], [13, 10], [[12, 11], [13, 11]]],
  ]) {
    const arena = DotsGame.fromMoves(20, 20, prefix.slice(0, ply - 1)
      .map(i => [i % 20, Math.floor(i / 20)]));
    const startingScore = arena.score.red;
    const move = hybrid({ ...arena.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 2000 });
    assert.deepEqual([move.x, move.y], expected);
    const blocked = arena.clone();
    assert.ok(blocked.play(...direct).ok);
    assert.ok(blocked.play(...setup).ok);
    for (const reply of blocked.freeCells()) {
      const after = blocked.clone();
      assert.ok(after.play(...reply).ok);
      assert.ok(endings.some(end => {
        const closed = after.clone();
        return closed.play(...end).ok && closed.score.red >= startingScore + immediate + 1;
      }), `полуход ${ply}, ответ ${reply}`);
    }
    assert.ok(arena.play(...expected).ok);
    let loss = 0;
    for (const reply of arena.freeCells()) {
      const after = arena.clone();
      assert.ok(after.play(...reply).ok);
      loss = Math.max(loss, after.score.red - startingScore);
    }
    assert.equal(loss, immediate);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove } from '../bot/index.js';
import { chooseMove as chooseHybridMove } from '../ai/hybrid.js';
import { DotsGame } from './support/arena-reference.mjs';

const read = file => JSON.parse(readFileSync(new URL('./fixtures/' + file, import.meta.url)));
const replays = read('dec14-replays.json');
const prefixes = read('dec13-forced-blocks.json');

test('эталон воспроизводит обе партии против Hardware и запас пустых клеток', () => {
  for (const [id, checkpoints] of [['ba', { 204: 45 }], ['bb', { 138: 11, 140: 15, 146: 20, 160: 24 }]]) {
    const { moves, red, scoreA, scoreB } = replays[id];
    const hardware = red === 'A' ? 1 : 2;
    const arena = new DotsGame(17, 17);
    for (const [ply, i] of moves.entries()) {
      assert.ok(arena.play(i % 17, Math.floor(i / 17)).ok);
      if (checkpoints[ply + 1] === undefined) continue;
      const zone = arena.enclosed(hardware);
      assert.equal(arena.freeCells().filter(p => zone[arena.idx(...p)]).length, checkpoints[ply + 1]);
    }
    assert.equal(arena.scoreOf(hardware), scoreA);
    assert.equal(arena.scoreOf(3 - hardware), scoreB);
  }
});

test('архивные позиции sandbox сохраняют раннюю защиту от захватов', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [id, color, expected] of [[5, 1, { x: 18, y: 9 }], [6, 2, { x: 14, y: 15 }]]) {
    const arena = new DotsGame(20, 20);
    for (const value of prefixes[id]) {
      const i = Math.abs(value) - 1;
      assert.ok(arena.play(i % 20, Math.floor(i / 20), value > 0 ? 1 : 2).ok);
    }
    const request = { ...arena.snapshot(), you: color === 1 ? 'red' : 'blue',
      timeLeftMs: 900000, moveTimeoutMs: 2000 };
    assert.deepEqual(chooseMove(request), expected);
    assert.ok(arena.play(expected.x, expected.y, color).ok);
    for (const reply of arena.freeCells()) {
      const after = arena.clone();
      after.play(...reply, 3 - color);
      assert.equal(after.scoreOf(3 - color), arena.scoreOf(3 - color));
    }
  }
});

test('sandbox_11: синие сохраняют захват 21 точки на ходу 317 по журналу', t => {
  const arena = new DotsGame(20, 20);
  for (const cell of read('dec14-sandbox-11-317.json')) {
    const i = Math.abs(cell) - 1;
    assert.ok(arena.play(i % 20, Math.floor(i / 20), cell > 0 ? 1 : 2).ok);
  }
  assert.deepEqual(arena.score, { red: 32, blue: 19 });
  t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 2000 });
  assert.deepEqual(move, { x: 13, y: 5 });
  assert.ok(arena.play(move.x, move.y, 2).ok);
  assert.deepEqual(arena.score, { red: 32, blue: 40 });
});

test('устойчивый запас в Hardware и sandbox подтверждается всеми ближайшими ответами', t => {
  const hardware = DotsGame.fromMoves(17, 17, replays.bb.moves.slice(0, 106)
    .map(i => [i % 17, Math.floor(i / 17)]));
  const sandbox = new DotsGame(20, 20);
  for (const cell of read('dec14-sandbox-10-143.json')) {
    const i = Math.abs(cell) - 1;
    assert.ok(sandbox.play(i % 20, Math.floor(i / 20), cell > 0 ? 1 : 2).ok);
  }
  t.mock.method(performance, 'now', () => 0);
  for (const [arena, oldMove, expected, improvement] of [
    [hardware, [9, 14], [10, 8], 4],
    [sandbox, [16, 15], [8, 8], 2],
  ]) {
    const color = 1;
    const floor = move => {
      const after = arena.clone();
      assert.ok(after.play(...move, color).ok);
      let score = Infinity;
      let reserve = Infinity;
      for (const reply of after.freeCells()) {
        const leaf = after.clone();
        assert.ok(leaf.play(...reply, 3 - color).ok);
        const ours = leaf.enclosed(color);
        const theirs = leaf.enclosed(3 - color);
        const balance = leaf.freeCells().reduce((sum, p) => {
          const i = leaf.idx(...p);
          return sum + ours[i] - theirs[i];
        }, 0);
        score = Math.min(score, leaf.scoreOf(color) - leaf.scoreOf(3 - color));
        reserve = Math.min(reserve, balance);
      }
      return { score, reserve };
    };
    const request = { ...arena.snapshot(), you: 'red', timeLeftMs: 900000, moveTimeoutMs: 2000 };
    for (const choose of [chooseMove, chooseHybridMove]) {
      const move = choose(request);
      assert.deepEqual([move.x, move.y], expected);
    }
    const before = floor(oldMove);
    const after = floor(expected);
    assert.ok(after.score >= before.score);
    assert.equal(after.reserve - before.reserve, improvement);
  }
});

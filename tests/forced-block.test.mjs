import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

const prefixes = JSON.parse(readFileSync(new URL('./fixtures/dec13-forced-blocks.json', import.meta.url)));

for (const [game, played, setup, block, fork, ends, loss] of [
  [5, [13, 5], [18, 9], [17, 8], [19, 8], [[18, 7], [19, 7]], 8],
  [6, [8, 16], [14, 15], [13, 14], [13, 15], [[12, 11], [13, 11], [13, 12], [13, 13]], 26],
]) {
  test(`sandbox#${game}: перекрыть подготовку до вынужденного блока и потери ${loss} точек`, t => {
    const arena = new DotsGame(20, 20);
    // Signed one-based indices preserve the recorded color even at log discontinuities.
    for (const cell of prefixes[game]) {
      const i = Math.abs(cell) - 1;
      assert.ok(arena.play(i % 20, Math.floor(i / 20), cell > 0 ? 1 : 2).ok);
    }
    const position = { ...arena.snapshot(), you: game === 5 ? 'red' : 'blue', moveTimeoutMs: 2000, timeLeftMs: 900000 };
    t.mock.method(performance, 'now', () => 0);
    assert.deepEqual(chooseMove(position), { x: setup[0], y: setup[1] });
    assert.ok(arena.play(...played).ok);
    assert.deepEqual(chooseMove({ ...arena.snapshot(), you: arena.turn === 1 ? 'red' : 'blue',
      moveTimeoutMs: 2000, timeLeftMs: 900000 }), { x: setup[0], y: setup[1] });
    assert.ok(arena.play(...setup).ok);
    const forcingSide = 3 - arena.turn;
    for (const reply of arena.freeCells()) {
      if (reply[0] === block[0] && reply[1] === block[1]) continue;
      const after = arena.clone();
      after.play(...reply);
      assert.ok(after.play(...block).ok);
      assert.ok(after.scoreOf(forcingSide) - arena.scoreOf(forcingSide) >= 4);
    }
    for (const move of [block, fork]) assert.ok(arena.play(...move).ok);
    const attacker = 3 - arena.turn;
    const before = arena.scoreOf(attacker);
    for (const reply of arena.freeCells()) {
      const after = arena.clone();
      after.play(...reply);
      assert.ok(ends.some(end => {
        const closed = after.clone();
        return closed.play(...end).ok && closed.scoreOf(attacker) >= before + loss;
      }), `Ответ ${reply}`);
    }
  });
}

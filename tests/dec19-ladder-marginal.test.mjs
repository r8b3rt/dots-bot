import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chooseMove } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

for (const suffix of ['', '-archived']) {
  const fixture = JSON.parse(fs.readFileSync(new URL(`./fixtures/dec19-ladder-marginal${suffix}.json`, import.meta.url)));
  test(`a longer clock keeps the proven defense against a marginal ladder exchange (${suffix || 'alternate'})`, () => {
    const {width, height, turn, moves, direct, sacrifice, directFloor, sacrificeFloor} = fixture;
    const g = new DotsGame(width, height);
    for (const [x, y, side] of moves) assert.equal(g.play(x, y, side).ok, true);
    assert.equal(g.turn, turn);
    const position = { ...g.snapshot(), you: turn === 1 ? 'red' : 'blue', timeLeftMs: 90000 };
    function chooseWithWorkClock(request) {
      let ticks = 0;
      const saved = Object.getOwnPropertyDescriptor(performance, 'now');
      Object.defineProperty(performance, 'now', {configurable: true, value: () => ++ticks * .005});
      try { return chooseMove(request); }
      finally {
        if (saved) Object.defineProperty(performance, 'now', saved);
        else delete performance.now;
      }
    }
    for (const moveTimeoutMs of [125, 750, 1100]) {
      const p = chooseWithWorkClock({...position, moveTimeoutMs});
      assert.deepEqual([p.x, p.y], direct);
    }
    const mirrored = new DotsGame(width, height);
    for (const [x, y, side] of moves) mirrored.play(width - 1 - x, y, side);
    const m = chooseWithWorkClock({...mirrored.snapshot(), you: position.you, timeLeftMs: 90000, moveTimeoutMs: 1100});
    assert.deepEqual([m.x, m.y], [width - 1 - direct[0], direct[1]]);
    function floor(move) {
      const child = g.clone();
      assert.equal(child.play(...move).ok, true);
      return Math.min(...child.freeCells().map(cell => {
        const after = child.clone();
        assert.equal(after.play(...cell).ok, true);
        return after.scoreOf(turn) - after.scoreOf(3 - turn);
      }));
    }
    assert.equal(floor(direct), directFloor);
    assert.equal(floor(sacrifice), sacrificeFloor);
  });
}

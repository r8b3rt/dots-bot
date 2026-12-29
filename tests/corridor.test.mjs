import test from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { chooseMove } from '../bot/index.js';

test('a forced extension into a double closure is worse than conceding one stone', () => {
  const size = 50, x = size / 2, y = size - 12;
  for (const open of [false, true]) {
    const game = new DotsGame(size, size);
    for (let row = y; row < size - 1; row++) {
      assert.ok(game.play(x - 1, row, 2).ok);
      if (!open || row === y) assert.ok(game.play(x + 2, row, 2).ok);
    }
    assert.ok(game.play(x, y - 1, 2).ok);
    assert.ok(game.play(x + 1, y, 2).ok);
    assert.ok(game.play(x, y, 1).ok);
    const extension = [x, y + 1];
    const line = game.clone();
    assert.ok(line.play(...extension, 1).ok);
    assert.ok(line.play(x, y + 2, 2).ok);
    // Verify each independent closure on the reference board.
    for (const row of [y + 1, y + 2, y + 3]) {
      const finish = line.clone();
      assert.ok(finish.play(x + 1, row, 2).ok);
      assert.equal(finish.score.blue, open && row > y + 1 ? 0 : 2);
    }
    const m = chooseMove({...game.snapshot(), you:'red', moveTimeoutMs:1000, timeLeftMs:900000});
    assert.ok(game.play(m.x, m.y, 1).ok);
    assert.equal(game.score.blue, 0);
    if (open) assert.deepEqual([m.x, m.y], extension);
    else {
      assert.ok(game.play(...extension, 2).ok);
      assert.equal(game.score.blue, 1);
    }
  }
});

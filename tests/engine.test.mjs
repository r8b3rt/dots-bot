import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseMove } from '../bot/index.js';
import { wallCuts } from '../bot/walls.js';
import { DotsGame } from './support/arena-reference.mjs';

test('every rectangular field from 1×1 to 100×100 accepts an opening and a timed-out reply', () => {
  for (let width = 1; width <= 100; width++) {
    for (let height = 1; height <= 100; height++) {
      const r = { field: { width, height }, points: { red: [], blue: [] }, you: 'red', moveTimeoutMs: 0 };
      const first = chooseMove(r);
      assert.deepEqual(first, { x: width >> 1, y: height >> 1 });
      r.points.red.push([first.x, first.y]);
      const reply = chooseMove({ ...r, you: 'blue' });
      if (width * height === 1) assert.equal(reply, null);
      else {
        assert.notDeepEqual(reply, first);
        assert.ok(reply.x >= 0 && reply.x < width && reply.y >= 0 && reply.y < height);
      }
    }
  }
});

test('a remote capture and its defence survive cropping and a distant group', () => {
  for (const [width, height] of [[100, 100], [100, 7], [8, 92], [41, 54]]) {
    for (const you of ['red', 'blue']) {
      const x = width - 3, y = height - 3;
      const game = new DotsGame(width, height);
      for (const p of [[x - 1, y], [x + 1, y], [x, y + 1]]) game.play(...p, 1);
      game.play(x, y, 2);
      if (width === 100) game.play(1, 1, 2);
      const request = { ...game.snapshot(), you, moveTimeoutMs: 240, timeLeftMs: 900000 };
      const before = structuredClone(request);
      const m = chooseMove(request, { checkpoint: p => assert.ok(game.isFree(p.x, p.y)) });
      assert.deepEqual(m, { x, y: y - 1 });
      assert.deepEqual(request, before);
    }
  }
});

test('openings through a long wall are shared by connected victims', () => {
  const b = new Uint8Array(49);
  const cross = Array.from(b, (_, i) => [i-7, i+7, i-1, i+1].filter(j =>
    j >= 0 && j < 49 && Math.abs(j%7 - i%7) <= 1));
  for (const i of [16,17,18,22,26,30,31,32]) b[i] = 1;
  b[23] = b[24] = 2;
  b[17] = b[31] = 0;
  const [cut] = wallCuts(b, cross, 1, () => false);
  assert.equal(cut.size, 2);
  // Each corridor also admits a plug one step farther out.
  assert.deepEqual(cut.mandatory, []);
  b[10] = b[38] = 2;
  const [fixed] = wallCuts(b, cross, 1, () => false).filter(c => c.size === 2);
  assert.deepEqual(fixed.mandatory.sort((a,b) => a-b), [17,31]);
  assert.deepEqual(cut.exits.sort((a,b) => a-b), [17,31]);
});

test('small endings match exhaustive arena play for both colours', () => {
  function solve(game, side) {
    if (game.full) return game.scoreOf(side) - game.scoreOf(3 - side);
    return Math.max(...game.freeCells().map(p => {
      const next = game.clone();
      next.play(...p, side);
      return -solve(next, 3 - side);
    }));
  }
  for (const side of [1, 2]) {
    const game = DotsGame.fromMoves(4, 4, [[0,1],[1,1],[1,0],[2,2],[2,1],[3,1],[0,2],[2,3],[3,2],[0,0],[3,0]]);
    const best = solve(game, side);
    const m = chooseMove({ ...game.snapshot(), you: side === 1 ? 'red' : 'blue', moveTimeoutMs: 500 });
    assert.ok(game.play(m.x, m.y, side).ok);
    assert.equal(-solve(game, 3 - side), best);
  }
});

test('repeatable search and legal replies on 20×20 and 40×40', () => {
  for (const size of [20, 40]) {
    const game = DotsGame.fromMoves(size, size, [[9,9],[10,10],[6,12],[8,10],[9,10],[8,11],[11,12]]);
    const request = { ...game.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 1000 };
    const first = chooseMove(request);
    assert.ok(game.isFree(first.x, first.y));
    assert.deepEqual(chooseMove(structuredClone(request)), first);
  }
});

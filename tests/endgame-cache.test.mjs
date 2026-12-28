import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove } from '../bot/index.js';
import { solveEndgame } from './support/v6/endgame.js';

function reference(player, g, memo) {
  if (g.full) return g.scoreOf(player) - g.scoreOf(3 - player);
  const key = g.turn + String.fromCharCode(...g.owner, ...g.dead);
  if (memo.has(key)) return memo.get(key);
  let best = g.turn === player ? -Infinity : Infinity;
  for (const [x, y] of g.freeCells()) {
    const next = g.clone();
    assert.equal(next.play(x, y).ok, true);
    const value = reference(player, next, memo);
    best = g.turn === player ? Math.max(best, value) : Math.min(best, value);
  }
  memo.set(key, best);
  return best;
}

for (const [width, height, empty] of [[5, 7, 9], [7, 5, 10]]) {
  test(`exact cached endgame matches the independent referee on ${width}×${height}`, () => {
    const game = new DotsGame(width, height);
    for (let i = 0; i < width * height - empty; i++) {
      const free = game.freeCells();
      game.play(...free[(i * 243197 + i * i * 39) % free.length]);
    }
    const turn = game.turn;
    const { board } = buildBoard({ ...game.snapshot(), you: turn === 1 ? 'red' : 'blue' });
    const cachedPaths = new Set();
    const simulate = (p, i, c) => {
      const key = c + String.fromCharCode(...p) + ':' + i;
      assert.equal(cachedPaths.has(key), false, 'a cached transition was recalculated');
      cachedPaths.add(key);
      return applyMove(p, i, width, height, c, 3 - c, undefined, turn).board;
    };
    const exact = solveEndgame(board, simulate, Infinity, empty);
    assert.equal(exact.solved, true);
    const memo = new Map(), expected = reference(turn, game, memo);
    assert.equal(exact.value, expected);
    const after = game.clone();
    assert.equal(after.play(exact.move % width, Math.floor(exact.move / width)).ok, true);
    assert.equal(reference(turn, after, memo), expected);
    assert.equal(solveEndgame(board, simulate, -Infinity, empty), null);
  });
}

test('cache handles a board larger than a single key chunk', () => {
  const width = 65, height = 65;
  const board = new Uint8Array(width * height).fill(1);
  board[63] = board[4096] = 0;
  const exact = solveEndgame(board, (p, i, c) =>
    applyMove(p, i, width, height, c, 3 - c, undefined, 1).board, Infinity);
  assert.equal(exact.solved, true);
  assert.ok(exact.move === 63 || exact.move === 4096);
});

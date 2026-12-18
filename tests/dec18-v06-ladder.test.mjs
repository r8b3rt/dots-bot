import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove, buildBoard, applyMove, materialScore, reserveMargin } from '../bot/index.js';
import { findForcingLadder } from '../bot/ladder-v6.js';
import { DotsGame } from './support/arena-reference.mjs';
import { withDeterministicClock } from './support/deterministic-clock.mjs';

const games = JSON.parse(readFileSync(new URL('./fixtures/dec18-forcing-ladders.json', import.meta.url), 'utf8'));
for (const fixture of games) {
  for (const mirror of [false, true]) {
    const { width, height, you, moves, ply } = fixture;
    test(`форсированная цепочка прерывается до первого захвата: ${fixture.id}, ход ${ply}${mirror ? ', зеркало' : ''}`, () => {
      const x = value => mirror ? width - 1 - value : value;
      const game = new DotsGame(width, height);
      for (const [color, a, b] of moves) assert.ok(game.play(x(a), b, color).ok);
      assert.equal(game.turn, 2);
      const req = { ...game.snapshot(), you, timeLeftMs: 900000, moveTimeoutMs: 1950 };
      const { board } = buildBoard(req);
      const focus = game.idx(...game.last);
      const before = materialScore(board);
      const previous = applyMove(board, game.idx(x(fixture.played[0]), fixture.played[1]), width, height, 1, 2, undefined, 2).board;
      const loss = 6;
      assert.ok(findForcingLadder(previous, width, height, 2, focus, loss, Infinity).length >= 5);
      const move = withDeterministicClock(() => chooseMove(req));
      assert.ok(game.play(move.x, move.y).ok);
      const { board: after } = buildBoard({ ...game.snapshot(), you });
      assert.ok(materialScore(after) >= before);
      assert.ok(reserveMargin(after, width, height) >= reserveMargin(previous, width, height));
      assert.deepEqual(findForcingLadder(after, width, height, 2, focus, loss, Infinity), []);
    });
  }
}

test('при исчерпании бюджета той же позиции возвращается легальный ход', () => {
  const fixture = games[0];
  const game = new DotsGame(fixture.width, fixture.height);
  for (const [color, x, y] of fixture.moves) assert.ok(game.play(x, y, color).ok);
  const move = chooseMove({ ...game.snapshot(), you: 'blue', timeLeftMs: 1, moveTimeoutMs: 1 });
  assert.ok(game.isFree(move.x, move.y));
});

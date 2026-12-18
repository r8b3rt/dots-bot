import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove, buildBoard, reserveMargin } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';
import { withDeterministicClock } from './support/deterministic-clock.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/dec18-rottenfish-blue-collapse.json', import.meta.url), 'utf8'));
const margin = g => g.score.blue - g.score.red;

const cases = [
  { label: '20×20', width: 20, height: 20, at: (x, y) => [x, y] },
  { label: '20×20, зеркало', width: 20, height: 20, at: (x, y) => [19 - x, y] },
  { label: '20×24', width: 20, height: 24, at: (x, y) => [x, y + 2] },
  { label: '23×21', width: 23, height: 21, at: (x, y) => [x + 2, y + 1] },
];
for (const { label, width, height, at } of cases) {
  test(`Rottenfish · развилка на 324-м ходу не рушит выигрыш (${label})`, () => {
    const game = DotsGame.fromMoves(width, height, fixture.moves.map(([a, b]) => at(a, b)));
    assert.deepEqual(game.score, { red: 10, blue: 45 });

    // The historical play creates two independent finishing squares.
    const historical = game.clone();
    assert.ok(historical.play(...at(4, 4)).ok);
    assert.ok(historical.play(...at(4, 3)).ok);
    assert.ok(historical.play(...at(5, 2)).ok);
    assert.ok(historical.play(...at(5, 4)).ok);
    assert.deepEqual(historical.score, { red: 99, blue: 1 });

    const replyFloor = Math.min(...game.freeCells().map(([a, b]) => {
      const afterPass = game.clone();
      assert.ok(afterPass.play(a, b, 1).ok);
      return margin(afterPass);
    }));
    assert.ok(replyFloor > 0);
    const req = { ...game.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 950 };
    const before = buildBoard(req);
    const move = withDeterministicClock(() => chooseMove(req));
    assert.ok([[4, 3], [5, 2], [5, 4]].map(([a, b]) => at(a, b)).some(([a, b]) => a === move.x && b === move.y), JSON.stringify(move));
    assert.ok(game.play(move.x, move.y).ok);
    const after = buildBoard({ ...game.snapshot(), you: 'blue' });
    assert.ok(reserveMargin(after.board, after.width, after.height) >= reserveMargin(before.board, before.width, before.height));
    for (const [a, b] of game.freeCells()) {
      const firstReply = game.clone();
      assert.ok(firstReply.play(a, b).ok);
      assert.ok(margin(firstReply) >= replyFloor);
    }
  });
}

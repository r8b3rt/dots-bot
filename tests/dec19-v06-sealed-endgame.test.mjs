import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBoard, applyMove, chooseMove } from '../bot/index.js';
import { solveSealedEndgame } from '../bot/sealed-endgame-v6.js';
import { solveEndgame } from '../bot/endgame.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec19-sealed-endgame.json', import.meta.url), 'utf8'));

for (const fixture of fixtures) {
  for (const reflected of [false, true]) {
    test(`изолированный резерв ${fixture.id}/${fixture.ply}, зеркало=${reflected}`, () => {
      const w = 20, h = 20;
      const game = new DotsGame(w, h);
      for (const [x, y, color] of fixture.moves) {
        assert.ok(game.play(reflected ? w - 1 - x : x, y, color).ok);
      }
      const req = { ...game.snapshot(), you: fixture.you, moveTimeoutMs: 550, timeLeftMs: 900000 };
      const { board } = buildBoard(req);
      const red = fixture.you === 'red' ? 1 : 2;
      const simulate = (p, i, c, masks) => applyMove(p, i, w, h, c, 3 - c, masks?.[3 - c], red).board;
      const result = solveSealedEndgame(board, w, h, simulate, Infinity);
      assert.equal(solveSealedEndgame(board, w, h, simulate, -Infinity), null);
      if (fixture.value === null) {
        assert.equal(result, null);
        return;
      }
      assert.equal(result.value, fixture.value);
      assert.equal(board[result.move], 0);
      assert.equal(result.solved, true);
      if (game.freeCount <= 9) {
        const exhaustive = solveEndgame(board, simulate, Infinity, 9);
        assert.equal(exhaustive.solved, true);
        assert.equal(result.value, exhaustive.value);
      }
    });
  }
}

test('точный подсчёт включён в ход бота до полного перебора', () => {
  const fixture = fixtures.find(f => f.id === 'sandbox#58' && f.ply === 390);
  const a = new DotsGame(20, 20);
  for (const [x, y, color] of fixture.moves) assert.ok(a.play(x, y, color).ok);
  const request = { ...a.snapshot(), you: fixture.you, moveTimeoutMs: 550, timeLeftMs: 900000 };
  assert.deepEqual(chooseMove(request), { x: 11, y: 1 });
});

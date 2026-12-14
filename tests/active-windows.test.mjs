import assert from 'node:assert/strict';
import test from 'node:test';
import { coversCell, planActiveWindows } from '../ai/active-windows.js';
import { tacticalWindowSeeds } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

function position(groups) {
  const game = new DotsGame(100, 100);
  for (const [x, y] of groups) {
    game.play(x, y, 1);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1]]) game.play(x + dx, y + dy, 2);
  }
  return { ...game.snapshot(), you: 'red' };
}

test('окна сохраняют удалённую клетку защиты и оставляют координаты на исходном поле', () => {
  const request = position([[93, 93]]);
  const goal = 94 * 100 + 93;
  assert.ok(tacticalWindowSeeds(request).tactical.includes(goal));
  const windows = planActiveWindows(request);
  assert.ok(windows.some(({ core }) => coversCell(core, goal, 100)));
  assert.ok(windows.every(({ left, top }) => left % 2 === 0 && top % 2 === 0));
  assert.ok(windows.every(({ right, left }) => right - left < 100));
});

test('разнесённые угрозы переключают модель на целое поле', () => {
  const windows = planActiveWindows(position([[5, 5], [94, 5], [5, 94], [94, 94]]));
  const full = { left: 0, top: 0, right: 100, bottom: 100 };
  assert.deepEqual(windows, [{ ...full, core: full }]);
});

test('если последний ход вне доступного окна, сохраняется всё поле', () => {
  const game = DotsGame.fromMoves(20, 20, [[1, 0], [19, 19]]);
  const bounds = { left: 0, top: 0, right: 20, bottom: 20 };
  assert.deepEqual(planActiveWindows({ ...game.snapshot(), you: 'red' }), [{ ...bounds, core: bounds }]);
});

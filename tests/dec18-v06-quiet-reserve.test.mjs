import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeReserve, scanField } from '../bot/reserve-v6.js';

function rectangle(board, width, left, top, right, bottom, color) {
  for (let x = left; x <= right; x++) {
    board[top * width + x] = color;
    board[bottom * width + x] = color;
  }
  for (let y = top + 1; y < bottom; y++) {
    board[y * width + left] = color;
    board[y * width + right] = color;
  }
}

for (const [width, height] of [[15, 8], [19, 13]]) {
  for (const red of [1, 2]) {
    test(`большие и раздельные резервы: быстрый расчёт совпадает с перебором (${width}×${height}, red=${red})`, () => {
      const board = new Uint8Array(width * height);
      rectangle(board, width, 1, 1, 5, 6, 1);
      rectangle(board, width, 7, 1, 10, 4, 1);
      rectangle(board, width, 11, 1, width - 2, 6, 2);
      const field = scanField(board, width, height, red);
      const fast = analyzeReserve(board, width, height, red, field);
      const exhaustive = analyzeReserve(board, width, height, red, field, undefined, true);
      assert.deepEqual(fast, exhaustive);
      assert.equal(fast.sides[1].retained, 16);
      assert.equal(fast.sides[2].retained, 4 * (width - 14));
    });
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove } from '../bot/index.js';
import { demos } from '../dashboard/menu-replay.js';

test('мини-партии: все ходы и захваты совпадают с движком Dots', () => {
  const size = 9;
  for (const [demo, { moves, captures }] of demos.entries()) {
    let board = new Int8Array(size * size);
    for (const [index, [x, y]] of moves.entries()) {
      const label = 'партия ' + (demo + 1) + ', ход ' + (index + 1);
      const n = index + 1, player = n % 2 ? 1 : 2;
      assert.ok(x >= 0 && x < size && y >= 0 && y < size, label);
      const result = applyMove(board, y * size + x, size, size, player, 3 - player, undefined, 1);
      assert.ok(result && !result.selfCaptured, label);
      const changed = [...result.board].flatMap((value, i) => value !== board[i] && board[i] !== 0 ? [i] : []);
      const cap = captures[n];
      assert.deepEqual(changed, (cap?.dead ?? []).map(([cx, cy]) => cy * size + cx).sort((a,b) => a-b), label);
      if (cap) {
        const color = cap.color === 'red' ? 1 : 2;
        assert.equal(color, player, label);
        assert.equal(result.captured, cap.dead.length, label);
        for (const i of changed) assert.equal(result.board[i], 5 - color, label);
        for (const [cx, cy] of cap.contour) assert.equal(result.board[cy * size + cx], color, label);
        for (const [i, [cx, cy]] of cap.contour.entries()) {
          const [nx, ny] = cap.contour[(i + 1) % cap.contour.length];
          assert.equal(Math.max(Math.abs(nx - cx), Math.abs(ny - cy)), 1, label);
        }
      }
      board = result.board;
    }
  }
});

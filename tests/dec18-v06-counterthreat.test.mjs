import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBoard, chooseMove, applyMove, materialScore, reserveMargin } from '../bot/index.js';
import { sparseCounterthreat } from './support/v6/counterthreat-v6.js';
import { scanField } from './support/v6/reserve-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec18-sparse-counterthreat.json', import.meta.url), 'utf8'));

function stableClock(operation) {
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  let ticks = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => (++ticks) * 0.015 });
  try {
    return operation();
  } finally {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else delete performance.now;
  }
}

for (const fixture of fixtures) {
  for (const mirrored of [false, true]) {
    test(`встречная угроза через одну соседнюю точку: ${fixture.id} ${mirrored ? 'зеркало' : ''}`, () => {
      const w = 20, h = 20;
      const at = x => mirrored ? w - 1 - x : x;
      const g = new DotsGame(w, h);
      for (const [x, y, color] of fixture.moves) assert.ok(g.play(at(x), y, color).ok);
      const req = { ...g.snapshot(), you: fixture.you, moveTimeoutMs: 950, timeLeftMs: 900000 };
      const { board } = buildBoard(req);
      const red = fixture.you === 'red' ? 1 : 2;
      const root = scanField(board, w, h, red);
      const index = at(17) + 13 * w;
      assert.equal(sparseCounterthreat(board, w, h, red, root, Infinity), index);
      assert.equal(sparseCounterthreat(board, w, h, red, root, -Infinity), -1);
      const next = applyMove(board, index, w, h, 1, 2, root.masks[2], red).board;
      const targets = scanField(next, w, h, red);
      assert.ok(targets.captures[1][0].count >= 18);
      assert.equal(targets.captures[2].length, 0);
      assert.equal(materialScore(next), materialScore(board));
      assert.ok(reserveMargin(next, w, h) >= reserveMargin(board, w, h));
      const blocked = applyMove(next, targets.captures[1][0].index, w, h, 2, 1, targets.masks[1], red).board;
      assert.equal(scanField(blocked, w, h, red).captures[1].length, 0);
      if (!mirrored) assert.deepEqual(stableClock(() => chooseMove(req)), { x: 17, y: 13 });
    });
  }
}

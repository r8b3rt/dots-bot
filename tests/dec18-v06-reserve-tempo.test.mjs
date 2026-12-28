import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBoard } from '../bot/index.js';
import { analyzeReserve, scanField, waitingBalance } from './support/v6/reserve-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec18-reserve-tempo.json', import.meta.url), 'utf8'));
for (const [fixture, expected] of fixtures.map((f, i) => [f, [8, 3][i]])) {
  test(`резерв под разрезом не исчезает из очередности: ${fixture.id}, ход ${fixture.ply}`, () => {
    const { width, height, moves, you } = fixture;
    const g = DotsGame.fromMoves(width, height, moves);
    const { board } = buildBoard({ ...g.snapshot(), you });
    const red = you === 'red' ? 1 : 2;
    const field = scanField(board, width, height, red);
    const reserve = analyzeReserve(board, width, height, red, field);
    assert.ok(reserve.sides[1].safe.length > reserve.sides[1].retained);
    assert.equal(reserve.neutral + reserve.sides[1].retained + reserve.sides[2].retained, g.freeCount);
    assert.equal(waitingBalance(reserve, 1), expected);
  });
}

test('быстрая оценка темпа совпадает с поочерёдной симуляцией', () => {
  for (let ours = 0; ours <= 20; ours++) {
    for (let theirs = 0; theirs <= 20; theirs++) {
      for (let neutral = 0; neutral <= 4; neutral++) {
        for (const turn of [1, 2]) {
          const left = [0, ours, theirs];
          let next = neutral % 2 ? 3 - turn : turn;
          let expected = 0;
          while (left[1] + left[2]) {
            if (left[next]) left[next]--;
            else {
              left[3 - next]--;
              expected += next === 1 ? -1 : 1;
            }
            next = 3 - next;
          }
          assert.equal(waitingBalance({ neutral, sides: [null, { retained: ours }, { retained: theirs }] }, turn), expected);
        }
      }
    }
  }
});

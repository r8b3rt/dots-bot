import assert from 'node:assert/strict';
import test from 'node:test';
import { searchResnetMove } from '../ai/resnet-search.mjs';
import { DotsGame } from './support/arena-reference.mjs';
import { seededRandom } from './support/arena.mjs';

const uniform = {
  async evaluate(request) {
    return { logits: new Float32Array(request.field.width * request.field.height), value: 0 };
  },
};

test('самоигра сохраняет посещения дерева и легальные цели после хода', async () => {
  const game = DotsGame.fromMoves(10, 10, [[4, 4], [6, 6]]);
  const first = await searchResnetMove(game, uniform, 2000, 100, { random: seededRandom(42), temperature: 1 });
  assert.equal(first.simulations, 100);
  assert.equal(first.visits.reduce((sum, [, count]) => sum + count, 0), 100);
  assert.ok(game.play(first.move.x, first.move.y).ok);
  assert.ok(first.root.edges);
  const previous = first.root.visits;
  const second = await searchResnetMove(game, uniform, 2000, 20, { root: first.root });
  assert.equal(second.reusedVisits, previous);
  assert.equal(second.visits.reduce((sum, [, count]) => sum + count, 0), previous + second.simulations);
  assert.ok(second.visits.every(([index, count]) => !game.owner[index] && count > 0));
  assert.ok(game.isFree(second.move.x, second.move.y));
});

test('точный эндшпиль выбирает захват и не обращается к модели', async () => {
  const game = DotsGame.fromMoves(3, 3, [[1, 0], [1, 1], [0, 1], [0, 0], [1, 2], [2, 0]]);
  const result = await searchResnetMove(game, { evaluate() { throw new Error('unexpected inference'); } }, 800, 100);
  assert.equal(result.exact, true);
  assert.deepEqual(result.move, { x: 2, y: 1 });
  assert.ok(game.play(result.move.x, result.move.y).ok);
  assert.equal(game.score.red, 1);
});

test('крупная угроза обязательно проверяется даже при слабом приоритете нейросети', async () => {
  const game = new DotsGame(10, 10);
  for (const [x, y] of [[4, 4], [5, 4], [4, 5]]) game.play(x, y, 1);
  for (let y = 3; y <= 6; y++) {
    for (let x = 3; x <= 6; x++) {
      if ((x === 3 || x === 6 || y === 3 || y === 6) && (x !== 5 || y !== 3)) game.play(x, y, 2);
    }
  }
  const gap = 3 * game.w + 5;
  const model = { async evaluate() {
    const logits = new Float32Array(100);
    logits[gap] = -100;
    return { logits, value: 0 };
  } };
  const result = await searchResnetMove(game, model, 2000, 16);
  assert.ok(result.visits.some(([index]) => index === gap));
});

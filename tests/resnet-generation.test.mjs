import assert from 'node:assert/strict';
import test from 'node:test';
import { arenaSummary, shouldAdvanceGuide, shouldConfirm, shouldPromote } from '../ai/resnet-generation.mjs';

const sizes = [10, 15, 20];
const series = fields => fields.flatMap((margins, index) => margins.map(margin => ({ size: sizes[index], margin })));

test('арена учитывает ничьи и требует отдельного подтверждения', () => {
  const first = series([[1, 0], [1, -1], [1, 1]]);
  assert.deepEqual(arenaSummary(first), { games: 6, wins: 4, draws: 1, losses: 1, score: 0.75, margin: 3 });
  assert.equal(shouldConfirm(first), true);
  assert.equal(shouldPromote(first, sizes), false);
  assert.equal(shouldPromote([...first, ...first], sizes), true);
});

test('арена отклоняет регрессию на одном размере и слабого претендента', () => {
  const collapsed = series([[-4, -3, -2, -1], [1, 1, 1, 1], [1, 1, 1, 1]]);
  assert.equal(shouldPromote(collapsed, sizes), false);
  assert.equal(shouldConfirm(series([[-1, 0], [-1, 1], [-1, 0]])), false);
});

test('сильный MCTS-наставник сохраняется отдельно, но провал на 20×20 запрещён', () => {
  assert.equal(shouldAdvanceGuide(series([[1, 1, 1, 1], [1, 1, -1, 1], [1, -1, 1, -1]]), sizes), true);
  assert.equal(shouldAdvanceGuide(series([[1, 1, 1, 1], [1, 1, 1, 1], [1, -1, -1, -1]]), sizes), false);
});

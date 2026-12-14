import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { chooseMove } from '../bot/index.js';
import { adviser } from '../ai/local-advisers.js';
import { loadAdvice } from '../ai/hybrid.js';
import { cellFeatures, createNeuralAdvice, createWeights, trainPair, validateCheckpoint, widenCheckpoint } from '../ai/neural.js';
import { encodePosition } from '../ai/position.js';
import { reviewMoves } from '../ai/teacher-review.js';
import { requestBudget, responseLimit } from '../bot/time-budget.js';

const crisis = JSON.parse(readFileSync(new URL('./fixtures/hardware-245.json', import.meta.url)));
test('расширение модели сохраняет оценки старой сети и обучается на внешнем кольце', () => {
  const weights = createWeights(() => 0.75);
  weights.arbiter.fill(-0.02);
  const source = { version: 1, size: 20, cycle: 1, nextGame: 3, weights };
  const widened = widenCheckpoint(source, () => 0.65);
  const position = { ...new DotsGame(20, 20).snapshot(), you: 'red' };
  position.points.red = [[5, 5]];
  const originalAdvice = createNeuralAdvice(source, position);
  const widenedAdvice = createNeuralAdvice(widened, position);
  for (let index = 0; index < 400; index++) assert.equal(widenedAdvice(null, index), originalAdvice(null, index));

  const input = encodePosition(position);
  const near = cellFeatures(input, 5 * 20 + 8, 2);
  const far = cellFeatures(input, 5 * 20 + 9, 2);
  assert.deepEqual(near.slice(0, 127), far.slice(0, 127));
  assert.notDeepEqual(near, far);
  trainPair(widened.weights, 'policy', near, far, 1);
  assert.ok(widened.weights.policy.slice(16).some(value => value !== 0));
  assert.notEqual(widenedAdvice(null, 5 * 20 + 8), widenedAdvice(null, 5 * 20 + 9));
  assert.throws(() => validateCheckpoint({ ...source, version: 2 }), /формат/);
});

test('углублённый разбор проверяет обе ветки и сохраняет исходную позицию', () => {
  const game = DotsGame.fromMoves(4, 4, [[1, 1], [2, 2]]);
  const before = game.snapshot();
  const played = { x: 0, y: 1 };
  const teacher = { x: 1, y: 0 };
  const audit = reviewMoves(game, 'review-test', 1, { 1: 'red', 2: 'blue' }, played, teacher, 80);
  assert.deepEqual(audit.probes.slice(0, 2).map(branch => branch.move), [played, teacher]);
  assert.ok(audit.probes.length <= 3);
  for (const { line, margin, move } of audit.probes) {
    const branch = game.clone();
    assert.ok(branch.play(move.x, move.y).ok);
    assert.equal(line.length, 4);
    for (const reply of line) {
      const result = branch.play(reply.x, reply.y);
      assert.ok(result.ok);
      assert.deepEqual(reply.lost, result.killed.filter(point => point.color === 1).map(({ x, y }) => [x, y]));
    }
    assert.equal(margin, branch.scoreOf(1) - branch.scoreOf(2));
  }
  assert.deepEqual(game.snapshot(), before);
});

test('разбор перепроверяет фактическое окружение и ход, перекрывающий его', () => {
  const game = DotsGame.fromMoves(7, 7, [[3, 3], [3, 2], [0, 0], [2, 3], [6, 6], [4, 3]]);
  const played = { x: 0, y: 1 };
  const capture = { x: 3, y: 4 };
  const audit = reviewMoves(game, 'review-defense', 1, { 1: 'red', 2: 'blue' }, played, played, 80, capture);
  assert.deepEqual(audit.probes[0].line[0], { ...capture, lost: [[3, 3]] });
  const blocking = audit.probes.filter(({ move }) => move.x === capture.x && move.y === capture.y);
  assert.equal(blocking.length, 1);
  assert.deepEqual(blocking[0].line[0].lost, []);
});

test('Hardware, ход 245: все режимы достигают лучшей возможной разницы после ответа', () => {
  const arena = new DotsGame(20, 20);
  for (const [name, code] of [['red', 1], ['blue', 2]]) {
    for (const [x, y] of crisis.points[name]) arena.owner[arena.idx(x, y)] = code;
    for (const [x, y] of crisis.dead[name]) arena.dead[arena.idx(x, y)] = 1;
  }
  function worstReply(x, y) {
    const next = arena.clone();
    assert.ok(next.play(x, y, 1).ok);
    let worst = Infinity;
    for (const cell of next.freeCells()) {
      const reply = next.clone();
      reply.play(...cell, 2);
      worst = Math.min(worst, reply.scoreOf(1) - reply.scoreOf(2));
    }
    return worst;
  }
  const best = Math.max(...arena.freeCells().map(([x, y]) => worstReply(x, y)));
  assert.equal(best, -69);
  for (const mode of ['autonomous', 'strategist', 'critic', 'hybrid']) {
    const advice = loadAdvice(mode);
    assert.equal(typeof advice, mode === 'autonomous' ? 'undefined' : 'function');
    const move = chooseMove(crisis, { advice });
    assert.equal(worstReply(move.x, move.y), best);
  }
  const weights = createWeights(() => 0.75);
  weights.policy.fill(-100);
  weights.arbiter.fill(100);
  const model = { size: 20, weights };
  const advice = createNeuralAdvice(model, crisis);
  for (const [x, y] of arena.freeCells()) assert.ok(Math.abs(advice(arena.owner, arena.idx(x, y))) <= 8);
  const move = chooseMove(crisis, { advice });
  assert.equal(worstReply(move.x, move.y), best);
  assert.equal(createNeuralAdvice({ ...model, size: 8 }, crisis), undefined);
});
test('ошибка одного советника сохраняет второй, отсутствие обоих сохраняет поиск', () => {
  const model = { policy: [0, 0, 0, 0, 0, 0], risk: [NaN] };
  assert.equal(adviser(model, 'hybrid')([0], 0, 1, 1), 6);
  assert.equal(adviser({}, 'hybrid'), undefined);
  assert.equal(adviser(model, 'critic'), undefined);
});
test('лимит на запрос учитывает настройки, арену и часы партии', () => {
  for (const limit of [1000, 2000, 3000]) assert.equal(requestBudget({}, responseLimit(limit)), limit);
  assert.equal(requestBudget({ moveTimeoutMs: 600, timeLeftMs: 450 }, 1000), 450);
  for (const bad of ['', -1, '1.5', 'abc', Infinity]) assert.throws(() => responseLimit(bad));
});

test('медленная передача тела запроса получает 408 в общем бюджете', async t => {
  const { request } = await import('node:http');
  const { once } = await import('node:events');
  const { createBotServer } = await import('../server/index.js');
  const previous = process.env.MAX_RESPONSE_TIME_MS;
  process.env.MAX_RESPONSE_TIME_MS = '100';
  t.after(() => {
    if (previous === undefined) delete process.env.MAX_RESPONSE_TIME_MS;
    else process.env.MAX_RESPONSE_TIME_MS = previous;
  });
  const server = createBotServer({ botToken: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = request({ hostname: '127.0.0.1', port: server.address().port, path: '/v1/move',
    method: 'POST', headers: { 'Content-Type': 'application/json' } });
  t.after(() => client.destroy());
  const response = once(client, 'response');
  client.write('{');
  const [res] = await response;
  assert.equal(res.statusCode, 408);
  res.resume();
  client.end();
});

test('sandbox_18: занимает клетку подготовки окружения до появления вилки', () => {
  const request = JSON.parse(readFileSync(new URL('./fixtures/sandbox-18-110.json', import.meta.url)));
  assert.deepEqual(chooseMove(request), { x: 17, y: 5 });
});

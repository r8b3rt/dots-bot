import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chooseMove as teacher } from '../bot/index.js';
import { encodePosition } from '../ai/position.js';
import {
  MODEL_PATH, arbitrate, cellFeatures, createWeights, loadCheckpoint, proposeMove, trainPair, validateCheckpoint,
} from '../ai/neural.js';
import { loadArena, seededRandom } from '../tests/support/arena.mjs';

function integer(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name}: ${min}–${max}`);
  return value;
}

const size = integer('DOTS_TRAIN_SIZE', 8, 4, 100);
const pairs = integer('DOTS_TRAIN_PAIRS', 4, 1, 1000);
const cycles = integer('DOTS_TRAIN_CYCLES', 0, 0, Number.MAX_SAFE_INTEGER);
const moveTimeoutMs = integer('DOTS_TRAIN_MOVE_MS', 100, 10, 60_000);
const idleMs = integer('DOTS_TRAIN_IDLE_MS', 2000, 0, 60_000);
const modelPath = resolve(process.env.DOTS_NEURAL_MODEL || MODEL_PATH);
const endpoint = process.env.DOTS_TRAIN_OPPONENT_URL && new URL(process.env.DOTS_TRAIN_OPPONENT_URL);
const token = process.env.DOTS_TRAIN_OPPONENT_TOKEN;
if (endpoint && !['http:', 'https:'].includes(endpoint.protocol)) throw new Error('URL соперника должен использовать HTTP(S)');
const { DotsGame, RED, BLUE, NAME, opp } = process.env.DOTS_ENGINE ? await loadArena() :
  await import('../tests/support/arena-reference.mjs');
const run = randomUUID();
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function opponent(request) {
  if (!endpoint) return teacher(request);
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(moveTimeoutMs + 1000),
  });
  if (!response.ok) throw new Error(`Соперник вернул HTTP ${response.status}`);
  return response.json();
}

function requestFor(game, gameId) {
  return { ...game.snapshot(), gameId, moveNo: game.order.length + 1, you: NAME[game.turn], moveTimeoutMs };
}

function play(game, move) {
  if (!game.play(move?.x, move?.y).ok) throw new Error('Игрок вернул недопустимый ход');
}

function margin(game, color) {
  return game.scoreOf(color) - game.scoreOf(opp(color));
}

async function rollout(position, move, color, gameId) {
  const game = position.clone();
  play(game, move);
  while (!game.full && !stopping) {
    const request = requestFor(game, gameId);
    play(game, game.turn === color ? teacher(request) : await opponent(request));
  }
  return Math.sign(margin(game, color));
}

async function episode(weights, pair, color, examples) {
  const random = seededRandom(Math.imul(pair, 0x9e3779b1));
  const game = new DotsGame(size, size);
  const gameId = `${run}-${pair}-${color}`;
  for (let opening = 0; opening < 2; opening++) {
    const free = game.freeCells();
    const [x, y] = free[Math.floor(random() * free.length)];
    play(game, { x, y });
  }
  const branchFrom = Math.floor(size ** 2 * (0.33 + 0.33 * random()));
  let compared = false;
  const index = ({ x, y }) => y * size + x;
  while (!game.full && !stopping) {
    const request = requestFor(game, gameId);
    if (game.turn !== color) {
      play(game, await opponent(request));
      continue;
    }
    const baseline = teacher(request);
    if (!game.isFree(baseline?.x, baseline?.y)) throw new Error('Учитель вернул недопустимый ход');
    const input = encodePosition(request);
    const proposed = proposeMove(weights, input);
    const selected = arbitrate(weights, input, proposed, baseline);
    const free = game.freeCells().filter(([x, y]) => x !== baseline.x || y !== baseline.y);
    if (free.length) {
      const [x, y] = free[Math.floor(random() * free.length)];
      examples.policy.push([cellFeatures(input, index(baseline)), cellFeatures(input, index({ x, y })), 1]);
    }
    if (!compared && game.order.length >= branchFrom && index(proposed) !== index(baseline)) {
      compared = true;
      const prediction = await rollout(game, proposed, color, `${gameId}-neural`);
      const reference = await rollout(game, baseline, color, `${gameId}-teacher`);
      if (!stopping && prediction !== reference) {
        examples.arbiter.push([cellFeatures(input, index(proposed)), cellFeatures(input, index(baseline)), Number(prediction > reference)]);
      }
    }
    play(game, selected);
  }
  return margin(game, color);
}

let state;
try {
  state = loadCheckpoint(modelPath);
  if (state.size !== size) throw new Error(`Контрольная точка создана для ${state.size}×${state.size}; задайте другой DOTS_NEURAL_MODEL`);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = { version: 1, size, cycle: 0, nextGame: 1, weights: createWeights(seededRandom(44849)) };
}
await mkdir(dirname(modelPath), { recursive: true });

for (let completed = 0; !stopping && (cycles === 0 || completed < cycles); completed++) {
  const examples = { policy: [], arbiter: [] };
  const margins = [];
  for (let pair = 0; pair < pairs && !stopping; pair++) {
    for (const color of [RED, BLUE]) {
      if (stopping) break;
      margins.push(await episode(state.weights, state.nextGame + pair, color, examples));
    }
  }
  if (stopping) break;
  for (const [head, rows] of Object.entries(examples)) {
    for (const row of rows) trainPair(state.weights, head, ...row);
  }
  state.cycle++;
  state.nextGame += pairs;
  validateCheckpoint(state);
  const temporary = `${modelPath}.${run}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, modelPath);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(JSON.stringify({ cycle: state.cycle, games: margins.length, nextSeed: state.nextGame,
    policyExamples: examples.policy.length, arbiterExamples: examples.arbiter.length,
    wins: margins.filter(value => value > 0).length, draws: margins.filter(value => value === 0).length,
    losses: margins.filter(value => value < 0).length, checkpoint: modelPath }));
  if (!stopping && (cycles === 0 || completed + 1 < cycles)) await delay(idleMs);
}

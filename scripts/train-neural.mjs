import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as yieldToEvents, setTimeout as delay } from 'node:timers/promises';
import { chooseMove as teacher } from '../bot/index.js';
import { encodePosition } from '../ai/position.js';
import {
  MODEL_PATH, cellFeatures, createNeuralAdvice, createWeights, loadCheckpoint, proposeMove, trainPair, validateCheckpoint,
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
const evalPairs = integer('DOTS_TRAIN_EVAL_PAIRS', 1, 1, 20);
const evalMoveMs = integer('DOTS_TRAIN_EVAL_MOVE_MS', 800, 10, 60_000);
const modelPath = resolve(process.env.DOTS_NEURAL_MODEL || MODEL_PATH);
const championPath = resolve(process.env.DOTS_NEURAL_CHAMPION || `${modelPath}.champion.json`);
if (championPath.toLowerCase() === modelPath.toLowerCase()) throw new Error('Укажите разные файлы для кандидата и проверенных весов');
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

function startGame(pair) {
  const random = seededRandom(Math.imul(pair, 0x9e3779b1));
  const game = new DotsGame(size, size);
  for (let opening = 0; opening < 2; opening++) {
    const free = game.freeCells();
    const [x, y] = free[Math.floor(random() * free.length)];
    play(game, { x, y });
  }
  return { game, random };
}

function modelMove(state, request) {
  return teacher(request, { advice: createNeuralAdvice(state, request) });
}

async function rollout(position, move, color, gameId) {
  const game = position.clone();
  play(game, move);
  while (!game.full && !stopping) {
    const request = requestFor(game, gameId);
    play(game, game.turn === color ? teacher(request) : await opponent(request));
    if (game.order.length % 16 === 0) await yieldToEvents();
  }
  return margin(game, color);
}

async function episode(state, pair, color, examples) {
  const { weights } = state;
  const { game, random } = startGame(pair);
  const gameId = `${run}-${pair}-${color}`;
  const branchFrom = Math.floor(size ** 2 * (0.55 + 0.2 * random()));
  let compared = false;
  const index = ({ x, y }) => y * size + x;
  while (!game.full && !stopping) {
    if (game.order.length % 16 === 0) await yieldToEvents();
    if (stopping) break;
    const request = requestFor(game, gameId);
    if (game.turn !== color) {
      play(game, await opponent(request));
      continue;
    }
    const baseline = teacher(request);
    if (!game.isFree(baseline?.x, baseline?.y)) throw new Error('Учитель вернул недопустимый ход');
    const input = encodePosition(request);
    const proposed = proposeMove(weights, input);
    const selected = modelMove(state, request);
    const free = game.freeCells().filter(([x, y]) => x !== baseline.x || y !== baseline.y);
    if (free.length) {
      const randomCell = free[Math.floor(random() * free.length)];
      const negative = index(proposed) !== index(baseline) && random() < 0.5 ? proposed :
        { x: randomCell[0], y: randomCell[1] };
      examples.policy.push([cellFeatures(input, index(baseline)), cellFeatures(input, index(negative)), 1]);
    }
    const alternative = index(selected) !== index(baseline) ? selected : proposed;
    if (!compared && game.order.length >= branchFrom && index(alternative) !== index(baseline)) {
      compared = true;
      const prediction = await rollout(game, alternative, color, `${gameId}-neural`);
      if (stopping) break;
      const reference = await rollout(game, baseline, color, `${gameId}-teacher`);
      if (!stopping && prediction !== reference) {
        const target = (1 + Math.tanh((prediction - reference) / 4)) / 2;
        examples.arbiter.push([cellFeatures(input, index(alternative)), cellFeatures(input, index(baseline)), target]);
      }
    }
    play(game, selected);
  }
  return margin(game, color);
}

async function evaluate(candidate, reference, firstSeed) {
  const result = { wins: 0, draws: 0, losses: 0, margin: 0, timeouts: 0 };
  for (let pair = 0; pair < evalPairs; pair++) {
    for (const color of [RED, BLUE]) {
      const { game } = startGame(firstSeed - pair);
      while (!game.full && !stopping) {
        const request = { ...requestFor(game, `${run}-eval-${firstSeed}-${pair}-${color}`), moveTimeoutMs: evalMoveMs };
        const player = game.turn === color ? candidate : reference;
        const started = performance.now();
        const move = player ? modelMove(player, request) : teacher(request);
        if (performance.now() - started > evalMoveMs) result.timeouts++;
        play(game, move);
        // Let signal handlers run even when both players are synchronous.
        if (game.order.length % 16 === 0) await yieldToEvents();
      }
      if (stopping) return result;
      const difference = margin(game, color);
      result.margin += difference;
      result[difference > 0 ? 'wins' : difference < 0 ? 'losses' : 'draws']++;
    }
  }
  return result;
}

async function save(path, state) {
  validateCheckpoint(state);
  const temporary = `${path}.${run}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function loadOptional(path) {
  try {
    const checkpoint = loadCheckpoint(path);
    if (checkpoint.size !== size) throw new Error(`Контрольная точка создана для ${checkpoint.size}×${checkpoint.size}: ${path}`);
    return checkpoint;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const qualifies = result => result.timeouts === 0 && result.wins > result.losses && result.margin > 0;

const state = loadOptional(modelPath) ??
  { version: 1, size, cycle: 0, nextGame: 1, weights: createWeights(seededRandom(44849)) };
let champion = loadOptional(championPath);
await mkdir(dirname(modelPath), { recursive: true });
await mkdir(dirname(championPath), { recursive: true });

for (let completed = 0; !stopping && (cycles === 0 || completed < cycles); completed++) {
  const examples = { policy: [], arbiter: [] };
  const margins = [];
  for (let pair = 0; pair < pairs && !stopping; pair++) {
    for (const color of [RED, BLUE]) {
      if (stopping) break;
      margins.push(await episode(state, state.nextGame + pair, color, examples));
    }
  }
  if (stopping) break;
  for (const [head, rows] of Object.entries(examples)) {
    for (const row of rows) trainPair(state.weights, head, ...row, head === 'policy' ? 0.005 : 0.03);
  }
  state.cycle++;
  state.nextGame += pairs;
  await save(modelPath, state);
  console.log(JSON.stringify({ cycle: state.cycle, games: margins.length, nextSeed: state.nextGame,
    policyExamples: examples.policy.length, arbiterExamples: examples.arbiter.length,
    wins: margins.filter(value => value > 0).length, draws: margins.filter(value => value === 0).length,
    losses: margins.filter(value => value < 0).length, checkpoint: modelPath }));
  const firstSeed = -1 - (state.cycle - 1) * evalPairs;
  const baseline = await evaluate(state, null, firstSeed);
  const previous = !stopping && champion && qualifies(baseline) ? await evaluate(state, champion, firstSeed) : null;
  const promoted = !stopping && qualifies(baseline) && (!champion || (previous && qualifies(previous)));
  if (promoted) {
    await save(championPath, state);
    champion = structuredClone(state);
  }
  console.log(JSON.stringify({ evaluation: state.cycle, firstSeed, baseline, previous, promoted: Boolean(promoted),
    championCycle: champion?.cycle ?? null }));
  if (!stopping && (cycles === 0 || completed + 1 < cycles)) await delay(idleMs);
}

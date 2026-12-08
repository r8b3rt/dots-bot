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
const selfPlayEvery = integer('DOTS_TRAIN_SELFPLAY_EVERY', 0, 0, 1000);
const reviewLimit = integer('DOTS_TRAIN_REVIEW_POSITIONS', 3, 1, 12);
const lossReviewMs = integer('DOTS_TRAIN_LOSS_REVIEW_MS', moveTimeoutMs, moveTimeoutMs, 60_000);
const selfPlayOpponent = process.env.DOTS_TRAIN_SELFPLAY_OPPONENT ?? 'champion';
if (!['champion', 'previous', 'mixed'].includes(selfPlayOpponent)) {
  throw new Error('DOTS_TRAIN_SELFPLAY_OPPONENT: champion, previous или mixed');
}
const archives = (process.env.DOTS_TRAIN_ARCHIVES ?? '').split(';').filter(Boolean).map(path => {
  const model = loadCheckpoint(path);
  if (model.size !== size) throw new Error(`Архив рассчитан на другой размер: ${path}`);
  return model;
});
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
  const result = game.play(move?.x, move?.y);
  if (!result.ok) throw new Error('Игрок вернул недопустимый ход');
  return result;
}

function margin(game, color) {
  return game.scoreOf(color) - game.scoreOf(opp(color));
}

function startGame(pair) {
  const random = seededRandom(Math.imul(pair, 0x9e3779b1));
  const game = new DotsGame(size, size);
  const replay = [];
  for (let opening = 0; opening < 2; opening++) {
    const free = game.freeCells();
    const [x, y] = free[Math.floor(random() * free.length)];
    play(game, { x, y });
    replay.push([x, y]);
  }
  return { game, random, replay };
}

function modelMove(state, request) {
  return teacher(request, { advice: createNeuralAdvice(state, request) });
}

async function rollout(position, move, color, gameId, playOpponent, budget) {
  const game = position.clone();
  play(game, move);
  while (!game.full && !stopping) {
    const request = { ...requestFor(game, gameId), moveTimeoutMs: budget };
    play(game, game.turn === color ? teacher(request) : await playOpponent(request));
    if (game.order.length % 16 === 0) await yieldToEvents();
  }
  return margin(game, color);
}

async function episode(state, pair, color, examples, champion) {
  const { weights } = state;
  const { game, random, replay } = startGame(pair);
  const gameId = `${run}-${pair}-${color}`;
  const leagueSlot = pair % 4;
  const selfPlay = selfPlayEvery > 0 && pair % selfPlayEvery === 0 && !(selfPlayOpponent === 'mixed' && leagueSlot === 2);
  const opponentKind = selfPlayOpponent === 'mixed' ? (leagueSlot === 3 ? 'archive' : 'previous') : selfPlayOpponent;
  const frozen = archives[Math.floor(pair / 4) % archives.length] ?? champion;
  const savedOpponent = opponentKind === 'previous' ? state.previous : opponentKind === 'archive' ? frozen : champion;
  const referenceModel = selfPlay ? (savedOpponent ?? state) : null;
  const playOpponent = referenceModel ? request => modelMove(referenceModel, request) : opponent;
  const source = referenceModel ? {
    opponent: savedOpponent ? opponentKind : 'mirror', opponentCycle: referenceModel.cycle,
    ...(savedOpponent && opponentKind === 'previous' && {
      opponentSeed: referenceModel.nextGame, opponentColor: referenceModel.nextColor,
    }),
  } : { opponent: endpoint ? 'http' : 'teacher' };
  const reviews = Array(reviewLimit);
  const recentDecisions = [];
  let worstLoss;
  const index = ({ x, y }) => y * size + x;
  while (!game.full && !stopping) {
    if (game.order.length % 16 === 0) await yieldToEvents();
    if (stopping) break;
    const request = requestFor(game, gameId);
    if (game.turn !== color) {
      const move = await playOpponent(request);
      const { killed } = play(game, move);
      replay.push([move.x, move.y]);
      const lost = killed.filter(point => point.color === color).length;
      if (lost >= 3 && recentDecisions.length) {
        const decision = recentDecisions.at(-1);
        if (!worstLoss || lost > worstLoss.lost) worstLoss = { ...decision, lost };
      }
      continue;
    }
    const baseline = teacher(request);
    if (!game.isFree(baseline?.x, baseline?.y)) throw new Error('Учитель вернул недопустимый ход');
    const input = encodePosition(request);
    const proposed = proposeMove(weights, input);
    const selected = modelMove(state, request);
    const changed = index(selected) !== index(baseline);
    const alternative = changed ? selected : proposed;
    const free = game.freeCells().filter(([x, y]) => {
      const cell = y * size + x;
      return cell !== index(baseline) && cell !== index(alternative);
    });
    if (free.length) {
      const [x, y] = free[Math.floor(random() * free.length)];
      examples.policy.push([cellFeatures(input, index(baseline)), cellFeatures(input, y * size + x), 1]);
    }
    if (changed) recentDecisions.push({ position: game.clone(), input, alternative, baseline });
    if (recentDecisions.length && game.order.length - recentDecisions[0].position.order.length >= 6) recentDecisions.shift();
    const progress = game.order.length / (size * size);
    const slot = Math.floor((progress - 0.5) * 2 * reviewLimit);
    if (slot >= 0 && slot < reviewLimit && index(alternative) !== index(baseline)) {
      const priority = Number(changed) + random();
      if (!reviews[slot] || priority > reviews[slot].priority) {
        reviews[slot] = { position: game.clone(), input, alternative, baseline, priority };
      }
    }
    play(game, selected);
    replay.push([selected.x, selected.y]);
  }
  let reviewed = 0;
  const prioritized = worstLoss ? [worstLoss, ...reviews.filter(review => review &&
    review.position.order.length !== worstLoss.position.order.length)].slice(0, reviewLimit) : reviews;
  for (const review of prioritized) {
    if (stopping) break;
    if (!review) continue;
    const { position, input, alternative, baseline } = review;
    const branch = `${gameId}-${position.order.length}`;
    const budget = review === worstLoss ? lossReviewMs : moveTimeoutMs;
    const prediction = await rollout(position, alternative, color, `${branch}-neural`, playOpponent, budget);
    if (stopping) break;
    const reference = await rollout(position, baseline, color, `${branch}-teacher`, playOpponent, budget);
    if (stopping) break;
    reviewed++;
    if (prediction !== reference) {
      const target = (1 + Math.tanh((prediction - reference) / 4)) / 2;
      const row = [cellFeatures(input, index(alternative)), cellFeatures(input, index(baseline)), target];
      examples.compared.push(row);
      if (review === worstLoss) examples.lossReplay = [Array.from(row[0]), Array.from(row[1]), target];
    }
  }
  const difference = margin(game, color);
  const lossDecision = worstLoss && { ply: worstLoss.position.order.length,
    played: worstLoss.alternative, teacher: worstLoss.baseline };
  return { difference, reviewed, lossReview: worstLoss?.lost ?? 0, lossDecision,
    replay: difference <= -20 ? replay : undefined, ...source };
}

async function evaluate(candidate, reference, firstSeed) {
  const result = { wins: 0, draws: 0, losses: 0, margin: 0, timeouts: 0, bigLosses: 0, bigWins: 0 };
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
      if (difference <= -20) result.bigLosses++;
      if (difference >= 20) result.bigWins++;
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

const qualifies = result => result.timeouts === 0 && result.wins > result.losses && result.margin > 0 && result.bigLosses <= result.bigWins;

const state = loadOptional(modelPath) ??
  { version: 1, size, cycle: 0, nextGame: 1, weights: createWeights(seededRandom(44849)) };
state.nextColor ??= 'red';
state.batchGames ??= 0;
state.pendingEvaluation ??= false;
state.lossReplay ??= [];
if (state.previous) validateCheckpoint(state.previous);
if (!['red', 'blue'].includes(state.nextColor) || !Number.isSafeInteger(state.batchGames) ||
    state.batchGames < 0 || typeof state.pendingEvaluation !== 'boolean' ||
    (state.nextColor === 'blue') !== (state.batchGames % 2 === 1) ||
    (state.pendingEvaluation && (state.cycle === 0 || state.batchGames !== 0))) {
  throw new Error('Повреждён прогресс обучения в файле весов');
}
let champion = loadOptional(championPath);
await mkdir(dirname(modelPath), { recursive: true });
await mkdir(dirname(championPath), { recursive: true });

for (let completed = 0; !stopping && (cycles === 0 || completed < cycles); completed++) {
  while (!stopping && !state.pendingEvaluation) {
    const examples = { policy: [], compared: [] };
    const seed = state.nextGame;
    const color = state.nextColor === 'red' ? RED : BLUE;
    const { difference, ...review } = await episode(state, seed, color, examples, champion);
    if (stopping) break;
    if (selfPlayOpponent !== 'champion') {
      state.previous = { version: state.version, size, cycle: state.cycle, nextGame: seed,
        nextColor: NAME[color], weights: structuredClone(state.weights) };
    } else {
      delete state.previous;
    }
    for (const row of examples.policy) trainPair(state.weights, 'policy', ...row, 0.005);
    for (const row of examples.compared) {
      trainPair(state.weights, 'policy', ...row, 0.02);
      trainPair(state.weights, 'arbiter', ...row, 0.03);
    }
    const replayCount = Math.min(2, state.lossReplay.length);
    for (let i = 0; i < replayCount; i++) {
      const index = (Math.imul(seed, 31) + color + i) >>> 0;
      const row = state.lossReplay[index % state.lossReplay.length];
      trainPair(state.weights, 'policy', ...row, 0.01);
      trainPair(state.weights, 'arbiter', ...row, 0.015);
    }
    if (examples.lossReplay) state.lossReplay = [...state.lossReplay, examples.lossReplay].slice(-64);
    state.batchGames++;
    state.nextColor = NAME[opp(color)];
    if (color === BLUE) {
      state.nextGame++;
      if (state.batchGames >= pairs * 2) {
        state.cycle++;
        state.batchGames = 0;
        state.pendingEvaluation = true;
      }
    }
    await save(modelPath, state);
    console.log(JSON.stringify({ game: seed, color: NAME[color], cycle: state.cycle, margin: difference,
      nextSeed: state.nextGame, nextColor: state.nextColor, policyExamples: examples.policy.length,
      policyReviewExamples: examples.compared.length, arbiterExamples: examples.compared.length, replayExamples: replayCount,
      ...review, checkpoint: modelPath }));
  }
  if (stopping) break;
  const firstSeed = -1 - (state.cycle - 1) * evalPairs;
  const baseline = await evaluate(state, null, firstSeed);
  const previous = !stopping && champion && champion.cycle < state.cycle && qualifies(baseline)
    ? await evaluate(state, champion, firstSeed) : null;
  if (stopping) break;
  const promoted = qualifies(baseline) && (!champion || (previous && qualifies(previous)));
  if (promoted) {
    const { previous: _previous, lossReplay: _lossReplay, ...snapshot } = state;
    champion = structuredClone({ ...snapshot, pendingEvaluation: false });
    await save(championPath, champion);
  }
  state.pendingEvaluation = false;
  await save(modelPath, state);
  console.log(JSON.stringify({ evaluation: state.cycle, firstSeed, baseline, previous, promoted: Boolean(promoted),
    championCycle: champion?.cycle ?? null }));
  if (!stopping && (cycles === 0 || completed + 1 < cycles)) await delay(idleMs);
}

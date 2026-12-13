import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as yieldToEvents, setTimeout as delay } from 'node:timers/promises';
import { chooseMove as teacher } from '../bot/index.js';
import { encodePosition } from '../ai/position.js';
import { reviewMoves } from '../ai/teacher-review.js';
import {
  MODEL_PATH, cellFeatures, createNeuralAdvice, createWeights, loadCheckpoint, proposeMove, trainPair, validateCheckpoint,
  widenCheckpoint,
} from '../ai/neural.js';
import { loadArena, seededRandom } from '../tests/support/arena.mjs';

function integer(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name}: ${min}–${max}`);
  return value;
}

const size = integer('DOTS_TRAIN_SIZE', 8, 4, 100);
const warmStart = process.env.DOTS_TRAIN_WARM_START;
const modelVersion = process.env.DOTS_TRAIN_MODEL_VERSION || warmStart
  ? integer('DOTS_TRAIN_MODEL_VERSION', 2, 1, 2) : undefined;
if (warmStart && modelVersion !== 2) throw new Error('Перенос весов поддерживается только в модель версии 2');
const pairs = integer('DOTS_TRAIN_PAIRS', 4, 1, 1000);
const cycles = integer('DOTS_TRAIN_CYCLES', 0, 0, Number.MAX_SAFE_INTEGER);
const moveTimeoutMs = integer('DOTS_TRAIN_MOVE_MS', 100, 10, 60_000);
const idleMs = integer('DOTS_TRAIN_IDLE_MS', 2000, 0, 60_000);
const evalPairs = integer('DOTS_TRAIN_EVAL_PAIRS', 1, 1, 20);
const evalMoveMs = integer('DOTS_TRAIN_EVAL_MOVE_MS', 800, 10, 60_000);
const selfPlayEvery = integer('DOTS_TRAIN_SELFPLAY_EVERY', 0, 0, 1000);
const reviewLimit = integer('DOTS_TRAIN_REVIEW_POSITIONS', 3, 1, 12);
const lossReviewMs = integer('DOTS_TRAIN_LOSS_REVIEW_MS', moveTimeoutMs, moveTimeoutMs, 60_000);
const deepReviewMs = integer('DOTS_TRAIN_DEEP_REVIEW_MS', 0, 0, 60_000);
const teacherStride = integer('DOTS_TRAIN_TEACHER_STRIDE', 1, 1, 20);
const fullReviewLimit = integer('DOTS_TRAIN_FULL_REVIEW_LIMIT', reviewLimit, 0, 12);
const fastReviews = fullReviewLimit < reviewLimit;
const reviewCaptureDefenses = process.env.DOTS_TRAIN_CAPTURE_DEFENSE === '1';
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

function deepLesson(position, alternative, baseline, color, id, version, budget = deepReviewMs, learnWins = false, captureReply) {
  const audit = reviewMoves(position, id, color, NAME, alternative, baseline, budget, captureReply);
  const played = audit.probes[0];
  // Compare checked alternatives only when the short continuations differ in material.
  const best = audit.probes.slice(1).reduce((a, b) => !a || b.margin > a.margin ? b : a, null);
  const gain = best ? best.margin - played.margin : 0;
  let row = null;
  if (gain >= 2 || (learnWins && gain <= -2)) {
    const input = encodePosition({ ...position.snapshot(), you: NAME[color] });
    const features = ({ x, y }) => Array.from(cellFeatures(input, y * size + x, version));
    row = [features(best.move), features(played.move), (1 + Math.tanh(gain / 4)) / 2];
  }
  return { audit, gain, row };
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
  const started = performance.now();
  const { weights, version } = state;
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
  let teacherSearches = 0;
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
        if (!worstLoss || lost > worstLoss.lost) {
          const immediate = decision.position.order.length === game.order.length - 2;
          const reviewDefense = version === 2 && reviewCaptureDefenses;
          worstLoss = { ...decision, lost, captureReply: reviewDefense && immediate ? move : undefined,
            earlier: reviewDefense && fastReviews ? recentDecisions.find(entry => entry !== decision) : undefined };
        }
      }
      continue;
    }
    const selected = modelMove(state, request);
    let baseline;
    let alternative = selected;
    if (Math.floor(game.order.length / 2) % teacherStride === 0) {
      baseline = teacher(request);
      teacherSearches++;
      if (!game.isFree(baseline?.x, baseline?.y)) throw new Error('Учитель вернул недопустимый ход');
      const input = encodePosition(request);
      if (!fastReviews && index(selected) === index(baseline)) alternative = proposeMove(weights, input, Infinity, version);
      const free = game.freeCells().filter(([x, y]) => {
        const cell = y * size + x;
        return cell !== index(baseline) && cell !== index(alternative);
      });
      if (free.length) {
        const [x, y] = free[Math.floor(random() * free.length)];
        examples.policy.push([cellFeatures(input, index(baseline), version), cellFeatures(input, y * size + x, version), 1]);
      }
    }
    const changed = baseline && index(selected) !== index(baseline);
    const recent = fastReviews || changed ? { position: game.clone(), alternative, baseline } : null;
    if (recent) recentDecisions.push(recent);
    if (recentDecisions.length && game.order.length - recentDecisions[0].position.order.length >= 6) recentDecisions.shift();
    const progress = game.order.length / (size * size);
    const slot = Math.floor((progress - 0.5) * 2 * reviewLimit);
    if (slot >= 0 && slot < reviewLimit && (fastReviews || !baseline || index(alternative) !== index(baseline))) {
      const priority = Number(Boolean(changed)) + random();
      if (!reviews[slot] || priority > reviews[slot].priority) {
        reviews[slot] = { ...(recent ?? { position: game.clone(), alternative, baseline }), priority };
      }
    }
    play(game, selected);
    replay.push([selected.x, selected.y]);
  }
  let reviewed = 0;
  let fullReviews = 0;
  let shortReviews = 0;
  let deepReview;
  let lossDecision;
  const defenseReviews = worstLoss ? [worstLoss, worstLoss.earlier].filter(Boolean) : [];
  const prioritized = [...defenseReviews, ...reviews.filter(review => review &&
    !defenseReviews.some(entry => entry.position.order.length === review.position.order.length))].slice(0, reviewLimit);
  for (const review of prioritized) {
    if (stopping) break;
    if (!review) continue;
    const { position, alternative } = review;
    const branch = `${gameId}-${position.order.length}`;
    let baseline = review.baseline;
    if (!baseline) {
      baseline = teacher(requestFor(position, branch));
      teacherSearches++;
    }
    if (review === worstLoss) lossDecision = { ply: position.order.length, played: alternative, teacher: baseline };
    if (fastReviews || (review === worstLoss && deepReviewMs)) {
      const budget = defenseReviews.includes(review) && deepReviewMs ? deepReviewMs : moveTimeoutMs * 2;
      const { audit, row, gain } = deepLesson(position, alternative, baseline, color, branch, version, budget, fastReviews, review.captureReply);
      shortReviews++;
      if (review === worstLoss) deepReview = { ...audit, gain };
      if (row) {
        examples.compared.push(row);
        if (defenseReviews.includes(review) && gain > 0) examples.lossReplay = row;
        reviewed++;
        continue;
      }
      if (index(alternative) === index(baseline)) baseline = audit.deep ?? baseline;
    }
    if (fullReviews >= fullReviewLimit || index(alternative) === index(baseline)) {
      reviewed++;
      continue;
    }
    fullReviews++;
    const budget = review === worstLoss ? lossReviewMs : moveTimeoutMs;
    const prediction = await rollout(position, alternative, color, `${branch}-neural`, playOpponent, budget);
    if (stopping) break;
    const reference = await rollout(position, baseline, color, `${branch}-teacher`, playOpponent, budget);
    if (stopping) break;
    reviewed++;
    if (prediction !== reference) {
      const target = (1 + Math.tanh((prediction - reference) / 4)) / 2;
      const input = encodePosition({ ...position.snapshot(), you: NAME[color] });
      const row = [cellFeatures(input, index(alternative), version), cellFeatures(input, index(baseline), version), target];
      examples.compared.push(row);
      if (review === worstLoss) examples.lossReplay = [Array.from(row[0]), Array.from(row[1]), target];
    }
  }
  const difference = margin(game, color);
  return { difference, reviewed, fullReviews, shortReviews, teacherSearches, elapsedMs: Math.round(performance.now() - started),
    lossReview: worstLoss?.lost ?? 0, lossDecision, deepReview,
    replay: difference <= -20 ? replay : undefined, ...source };
}

async function evaluate(candidate, reference, firstSeed, failures) {
  const result = { wins: 0, draws: 0, losses: 0, margin: 0, timeouts: 0, bigLosses: 0, bigWins: 0 };
  for (let pair = 0; pair < evalPairs; pair++) {
    for (const color of [RED, BLUE]) {
      const { game, replay } = startGame(firstSeed - pair);
      let largestCapture;
      while (!game.full && !stopping) {
        const request = { ...requestFor(game, `${run}-eval-${firstSeed}-${pair}-${color}`), moveTimeoutMs: evalMoveMs };
        const player = game.turn === color ? candidate : reference;
        const started = performance.now();
        const move = player ? modelMove(player, request) : teacher(request);
        if (performance.now() - started > evalMoveMs) result.timeouts++;
        const { killed } = play(game, move);
        replay.push([move.x, move.y]);
        if (game.turn === color && failures) {
          const lost = killed.filter(point => point.color === color).length;
          if (lost >= 3 && (!largestCapture || lost > largestCapture.lost)) {
            largestCapture = { ply: replay.length, lost };
          }
        }
        // Let signal handlers run even when both players are synchronous.
        if (game.order.length % 16 === 0) await yieldToEvents();
      }
      if (stopping) return result;
      const difference = margin(game, color);
      result.margin += difference;
      if (difference <= -20) result.bigLosses++;
      if (difference >= 20) result.bigWins++;
      if (failures && difference <= -20) failures.push({ seed: firstSeed - pair, color, difference, replay, largestCapture });
      result[difference > 0 ? 'wins' : difference < 0 ? 'losses' : 'draws']++;
    }
  }
  return result;
}

function diagnoseFailure(failure, version) {
  const { replay, color, seed, largestCapture } = failure;
  if (!largestCapture) return null;
  const game = new DotsGame(size, size);
  const firstPly = Math.max(2, largestCapture.ply - 10);
  let first;
  let divergences = 0;
  for (let ply = 0; ply < largestCapture.ply; ply++) {
    const [x, y] = replay[ply];
    if (ply >= firstPly && game.turn === color) {
      const id = `${run}-diagnostic-${seed}-${color}-${ply}`;
      const baseline = teacher({ ...requestFor(game, id), moveTimeoutMs: evalMoveMs });
      if (x !== baseline.x || y !== baseline.y) {
        const check = { ply, ...deepLesson(game, { x, y }, baseline, color, id, version) };
        if (check.row) return check;
        first ??= check;
        if (++divergences === 2) break;
      }
    }
    play(game, { x, y });
  }
  return first ?? null;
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

const version = modelVersion ?? 1;
const random = seededRandom(44849);
const state = loadOptional(modelPath) ?? (warmStart ? widenCheckpoint(loadCheckpoint(warmStart), random) :
  { version, size, cycle: 0, nextGame: 1, weights: createWeights(random, version) });
if (state.size !== size || (modelVersion && state.version !== modelVersion)) {
  throw new Error('Размер поля или версия обучаемой модели не совпадает с настройками');
}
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
    console.log(JSON.stringify({ game: seed, color: NAME[color], cycle: state.cycle, modelVersion: state.version, margin: difference,
      nextSeed: state.nextGame, nextColor: state.nextColor, policyExamples: examples.policy.length,
      policyReviewExamples: examples.compared.length, arbiterExamples: examples.compared.length, replayExamples: replayCount,
      ...review, checkpoint: modelPath }));
  }
  if (stopping) break;
  const firstSeed = -1 - (state.cycle - 1) * evalPairs;
  const failures = [];
  const baseline = await evaluate(state, null, firstSeed, deepReviewMs ? failures : undefined);
  const previous = !stopping && champion && champion.cycle < state.cycle && qualifies(baseline)
    ? await evaluate(state, champion, firstSeed) : null;
  if (stopping) break;
  const promoted = qualifies(baseline) && (!champion || (previous && qualifies(previous)));
  if (promoted) {
    const { previous: _previous, lossReplay: _lossReplay, ...snapshot } = state;
    champion = structuredClone({ ...snapshot, pendingEvaluation: false });
    await save(championPath, champion);
  }
  if (failures.length) {
    const worst = failures.reduce((a, b) => b.difference < a.difference ? b : a);
    const diagnostic = diagnoseFailure(worst, state.version);
    for (const failure of failures) {
      console.log(JSON.stringify({ evaluationLoss: state.cycle, ...failure, color: NAME[failure.color],
        ...(failure === worst && diagnostic && { diagnostic: { ply: diagnostic.ply, gain: diagnostic.gain, ...diagnostic.audit } }) }));
    }
    if (diagnostic?.row) state.lossReplay = [...state.lossReplay, diagnostic.row].slice(-64);
  }
  state.pendingEvaluation = false;
  await save(modelPath, state);
  console.log(JSON.stringify({ evaluation: state.cycle, firstSeed, baseline, previous, promoted: Boolean(promoted),
    championCycle: champion?.cycle ?? null }));
  if (!stopping && (cycles === 0 || completed + 1 < cycles)) await delay(idleMs);
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { availableParallelism } from 'node:os';
import { chooseMove as teacher } from '../bot/index.js';
import { encodePosition, PLANE_NAMES } from '../ai/position.js';
import { DotsGame, RED, BLUE, NAME, opp } from '../tests/support/arena-reference.mjs';
import { seededRandom } from '../tests/support/arena.mjs';
import { loadOnnxAdvice } from '../ai/onnx-advice.js';
import { remoteOpponent } from '../ai/remote-opponent.mjs';
import { searchResnetMove } from '../ai/resnet-search.mjs';
import { RESNET_FIELD_SIZES } from '../ai/resnet-fields.mjs';
import { reviewMoves } from '../ai/teacher-review.js';

const [model, path, pairsArg = '2', seedArg = '610001', budgetArg = '60', sizeArg = '15', colorArg = 'both'] = process.argv.slice(2);
const [pairs, seed, budget] = [pairsArg, seedArg, budgetArg].map(Number);
const size = Number(sizeArg);
assert(model && path && [pairs, seed, budget].every(value => Number.isSafeInteger(value) && value > 0) &&
  RESNET_FIELD_SIZES.includes(size) && ['red', 'blue', 'both'].includes(colorArg),
  'node scripts/generate-teacher-replay.mjs MODEL.onnx REPLAY.jsonl [starts] [seed] [move_ms] [10|15|20] [red|blue|both]');
const learnerColors = colorArg === 'both' ? [BLUE, RED] : [colorArg === 'red' ? RED : BLUE];
assert(Number.isSafeInteger(seed + pairs - 1), 'Диапазон seed выходит за пределы безопасных целых');
process.env.DOTS_ONNX_MODEL = model;
const selfPlay = process.env.DOTS_RESNET_SELFPLAY === '1';
const evaluateOnly = process.env.DOTS_RESNET_EVALUATION === '1';
const external = process.env.DOTS_RESNET_OPPONENT_URL;
const arenaPath = process.env.DOTS_RESNET_ARENA_MODEL;
const arenaHybrid = !!arenaPath && process.env.DOTS_RESNET_ARENA_MODE === 'hybrid';
assert(!(selfPlay && external), 'Choose one opponent mode');
assert(!arenaPath || (selfPlay && evaluateOnly), 'Arena requires self-play evaluation');
const opponent = external ? remoteOpponent(external, process.env.DOTS_RESNET_OPPONENT_TOKEN) : teacher;
const threads = Number(process.env.DOTS_ONNX_THREADS ?? Math.min(6, availableParallelism()));
const searchModel = selfPlay ? await loadOnnxAdvice(model, threads) : null;
const arenaModel = arenaPath ? await loadOnnxAdvice(arenaPath, threads) : null;
const reuseTree = selfPlay && (process.env.DOTS_RESNET_REUSE_TREE ?? (arenaPath ? '1' : '0')) === '1';
const player = selfPlay && !arenaHybrid ? null : await import('../tests/support/onnx-player.mjs');
const simulations = Number(process.env.DOTS_RESNET_SIMULATIONS ?? 100);
const deepSimulations = Number(process.env.DOTS_RESNET_DEEP_SIMULATIONS ?? simulations);
const tacticalSimulations = Number(process.env.DOTS_RESNET_TACTICAL_SIMULATIONS ?? simulations);
assert(Number.isSafeInteger(simulations) && simulations > 0);
assert(Number.isSafeInteger(deepSimulations) && deepSimulations >= simulations);
assert(Number.isSafeInteger(tacticalSimulations) && tacticalSimulations >= simulations);
const runId = randomUUID();
const reviewLosses = !evaluateOnly && !selfPlay && !external;
const reviewSelfPlay = !evaluateOnly && selfPlay && process.env.DOTS_RESNET_REVIEW_SELFPLAY === '1';
const minimumLoss = size === 10 ? 1 : 3;
const minimumGain = size === 10 ? 1 : 2;
const teacherBudget = Math.min(400, budget);
const lessonPhases = 9;
const cells = size * size;
const stride = 1;
await mkdir(dirname(path), { recursive: true });
const buffer = await open(path, 'wx');
try {
  for (let pair = 0; pair < pairs; pair++) {
    for (const learner of learnerColors) {
      const start = seed + pair;
      const random = seededRandom(start);
      const exploration = seededRandom((start ^ (learner === RED ? 0x9e3779b9 : 0x85ebca6b)) >>> 0);
      const searchBudgetRandom = seededRandom((start ^ (learner === RED ? 0x27d4eb2d : 0x165667b1)) >>> 0);
      const game = new DotsGame(size, size);
      const positions = [];
      const losses = [];
      const captureLosses = [];
      const phaseDecisions = new Map();
      let searchRoot;
      const arenaRoots = {};
      let inferenceMs;
      const statistics = { moves: 0, simulations: 0, reusedVisits: 0, inferences: 0, exactMoves: 0, milliseconds: 0, maxMoveMs: 0 };
      let previousDecision;
      let selfplayPrevious;
      for (let ply = 0; ply < 2; ply++) {
        const free = game.freeCells();
        assert(game.play(...free[Math.floor(random() * free.length)]).ok);
      }
      while (!game.full) {
        const turn = game.turn;
        const ply = game.order.length;
        const request = { ...game.snapshot(), you: NAME[turn], gameId: `resnet-${runId}-${start}-${learner}`,
          moveNo: game.order.length + 1, moveTimeoutMs: budget };
        const searchStarted = performance.now();
        const moveSimulations = !evaluateOnly && searchBudgetRandom() < 0.25 ? deepSimulations : simulations;
        const turnModel = arenaModel && turn !== learner ? arenaModel : searchModel;
        const search = selfPlay && !arenaHybrid ? await searchResnetMove(game, turnModel, budget, moveSimulations, {
          root: reuseTree ? (arenaModel ? arenaRoots[turn] : searchRoot) : undefined, inferenceMs,
          tacticalSimulations, earlyStop: !evaluateOnly,
          random: !evaluateOnly && ply < (reviewSelfPlay ? 0.25 : 0.75) * cells ? exploration : undefined,
          temperature: !evaluateOnly && ply < Math.min(24, Math.ceil(0.15 * cells)) ? 1 : 0,
        }) : null;
        if (search) {
          searchRoot = search.root;
          if (arenaModel && reuseTree) {
            arenaRoots[turn] = search.root;
            const index = search.move.y * size + search.move.x;
            arenaRoots[opp(turn)] = arenaRoots[opp(turn)]?.edges?.find(edge => edge.index === index)?.node;
          }
          inferenceMs = search.inferenceMs;
          statistics.moves++;
          statistics.simulations += search.simulations;
          statistics.reusedVisits += search.reusedVisits;
          statistics.inferences += search.inferences;
          statistics.exactMoves += Number(!!search.exact);
          const elapsed = performance.now() - searchStarted;
          statistics.milliseconds += elapsed;
          statistics.maxMoveMs = Math.max(statistics.maxMoveMs, elapsed);
        }
        const move = search ? search.move : arenaHybrid ? await player.chooseOnnxMove(request, undefined, undefined, turnModel)
          : turn === learner ? await player.chooseOnnxMove(request) : await opponent(request);
        assert(game.isFree(move?.x, move?.y), 'Игрок вернул недопустимый ход');
        if (evaluateOnly || (ply - 2) % stride !== 0) {
          assert(game.play(move.x, move.y).ok);
          continue;
        }
        const { planes, legalMask } = encodePosition(request);
        const features = PLANE_NAMES.map((_, plane) => {
          const active = [];
          for (let index = 0; index < cells; index++) if (planes[plane * cells + index]) active.push(index);
          return active;
        });
        const index = move?.y * size + move?.x;
        assert.equal(legalMask[index], 1, 'Игрок вернул недопустимый ход');
        const row = { ply, turn, features, policy: search ? search.visits : turn !== learner ? index : null,
          ...(reviewSelfPlay && Number.isFinite(search?.searchValue) && { searchValue: Math.max(-1, Math.min(1, search.searchValue)) }) };
        const decision = reviewSelfPlay ? { position: game.clone(), row, move, color: turn } : null;
        if (reviewLosses && turn === learner) {
          previousDecision = { position: game.clone(), row, move };
          const phase = Math.floor(ply * lessonPhases / cells);
          if (!phaseDecisions.has(phase) && ply >= (phase + 0.5) * cells / lessonPhases) {
            phaseDecisions.set(phase, previousDecision);
          }
        }
        const result = game.play(move.x, move.y);
        assert(result.ok);
        if (reviewSelfPlay && selfplayPrevious) {
          const lost = result.killed.filter(point => point.color === selfplayPrevious.color).length;
          if (lost > 0) captureLosses.push({ ply, color: NAME[selfplayPrevious.color], lost });
          if (lost >= (size === 10 ? 2 : 3)) {
            losses.push({ ...selfplayPrevious, reply: move, lost });
            losses.sort((a, b) => b.lost - a.lost);
            losses.splice(size === 20 ? 6 : 3);
          }
        }
        selfplayPrevious = decision;
        if (reviewLosses && turn !== learner && previousDecision) {
          const lost = result.killed.filter(point => point.color === learner).length;
          if (lost > 0) captureLosses.push({ ply, lost });
          if (lost >= minimumLoss) {
            losses.push({ ...previousDecision, reply: move, lost });
            losses.sort((a, b) => b.lost - a.lost);
            losses.splice(3);
          }
          previousDecision = null;
        }
        positions.push(row);
      }
      for (const { position, row, move, reply, color = learner } of losses) {
        const audit = reviewMoves(position, `lesson-${runId}-${row.ply}`, color, NAME, move, null, teacherBudget, reply);
        const better = audit.probes.slice(1).sort((a, b) => b.margin - a.margin)[0];
        if (better && better.margin - audit.probes[0].margin >= minimumGain) {
          const target = better.move.y * size + better.move.x;
          row.policy = selfPlay ? [[target, 1]] : target;
          row.correction = true;
        }
      }
      for (const { position, row, move } of phaseDecisions.values()) {
        if (row.policy !== null) continue;
        const answer = teacher({ ...position.snapshot(), you: NAME[learner], gameId: `label-${runId}-${row.ply}`,
          moveNo: row.ply + 1, moveTimeoutMs: teacherBudget });
        if (position.isFree(answer?.x, answer?.y) && (answer.x !== move.x || answer.y !== move.y)) {
          row.policy = answer.y * size + answer.x;
          row.teacherLabel = true;
        }
      }
      const margin = game.scoreOf(RED) - game.scoreOf(BLUE);
      const row = {
        version: 1, size, stride, seed: start, learner: NAME[learner], margin,
        ...(selfPlay ? { source: arenaModel ? 'arena' : 'selfplay' } : external ? { source: new URL(external).hostname } : {}),
        ...(arenaModel && { arenaMode: arenaHybrid ? 'hybrid' : 'mcts' }),
        ...(selfPlay && { search: statistics }),
        positions: positions.map(({ turn, ...position }) =>
          ({ ...position, value: Math.sign(turn === RED ? margin : -margin) })),
      };
      await buffer.appendFile(JSON.stringify(row) + '\n');
      writeSync(1, JSON.stringify({ seed: start, size, learner: NAME[learner], source: row.source, positions: positions.length,
        policyTargets: positions.filter(position => position.policy !== null).length,
        corrections: positions.filter(position => position.correction).length,
        teacherLabels: positions.filter(position => position.teacherLabel).length,
        ...(selfPlay && { search: statistics }),
        ...((reviewLosses || reviewSelfPlay) && { captureLosses, reviewedLosses: losses.length }),
        margin: game.scoreOf(learner) - game.scoreOf(opp(learner)) }) + '\n');
    }
  }
} finally {
  await buffer.close();
}
await writeFile(`${path}.done`, '', { flag: 'wx' });
// This one-shot worker owns the native ONNX session. Exit after all output
// has been persisted so native session teardown cannot delay the queue.
process.exit(0);

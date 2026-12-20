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
assert(!(selfPlay && external), 'Choose one opponent mode');
const opponent = external ? remoteOpponent(external, process.env.DOTS_RESNET_OPPONENT_TOKEN) : teacher;
const searchModel = selfPlay ? await loadOnnxAdvice(model, Number(process.env.DOTS_ONNX_THREADS ?? Math.min(6, availableParallelism()))) : null;
const player = selfPlay ? null : await import('../tests/support/onnx-player.mjs');
const simulations = Number(process.env.DOTS_RESNET_SIMULATIONS ?? 100);
assert(Number.isSafeInteger(simulations) && simulations > 0);
const runId = randomUUID();
const reviewLosses = !evaluateOnly && !selfPlay && !external;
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
      const game = new DotsGame(size, size);
      const positions = [];
      const losses = [];
      const captureLosses = [];
      const phaseDecisions = new Map();
      let searchRoot;
      let inferenceMs;
      const statistics = { moves: 0, simulations: 0, reusedVisits: 0, inferences: 0, exactMoves: 0, milliseconds: 0, maxMoveMs: 0 };
      let previousDecision;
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
        const search = selfPlay ? await searchResnetMove(game, searchModel, budget, simulations, {
          root: searchRoot, inferenceMs,
          random: !evaluateOnly && ply < 0.75 * cells ? exploration : undefined,
          temperature: !evaluateOnly && ply < Math.min(24, Math.ceil(0.15 * cells)) ? 1 : 0,
        }) : null;
        if (search) {
          searchRoot = search.root;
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
        const move = search ? search.move : turn === learner ? await player.chooseOnnxMove(request) : await opponent(request);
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
        const row = { ply, turn, features, policy: search ? search.visits : turn !== learner ? index : null };
        if (reviewLosses && turn === learner) {
          previousDecision = { position: game.clone(), row, move };
          const phase = Math.floor(ply * lessonPhases / cells);
          if (!phaseDecisions.has(phase) && ply >= (phase + 0.5) * cells / lessonPhases) {
            phaseDecisions.set(phase, previousDecision);
          }
        }
        const result = game.play(move.x, move.y);
        assert(result.ok);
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
      for (const { position, row, move, reply } of losses) {
        const audit = reviewMoves(position, `lesson-${runId}-${row.ply}`, learner, NAME, move, null, teacherBudget, reply);
        const better = audit.probes.slice(1).sort((a, b) => b.margin - a.margin)[0];
        if (better && better.margin - audit.probes[0].margin >= minimumGain) {
          row.policy = better.move.y * size + better.move.x;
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
        ...(selfPlay ? { source: 'selfplay' } : external ? { source: new URL(external).hostname } : {}),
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
        ...(reviewLosses && { captureLosses }),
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

import assert from 'node:assert/strict';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chooseMove as teacher } from '../bot/index.js';
import { encodePosition, PLANE_NAMES } from '../ai/position.js';
import { DotsGame, RED, BLUE, NAME, opp } from '../tests/support/arena-reference.mjs';
import { seededRandom } from '../tests/support/arena.mjs';

const [model, path, pairsArg = '2', seedArg = '610001', budgetArg = '60', sizeArg = '15', colorArg = 'both'] = process.argv.slice(2);
const [pairs, seed, budget] = [pairsArg, seedArg, budgetArg].map(Number);
const size = Number(sizeArg);
assert(model && path && [pairs, seed, budget].every(value => Number.isSafeInteger(value) && value > 0) &&
  [10, 15, 50].includes(size) && ['red', 'blue', 'both'].includes(colorArg),
  'node scripts/generate-teacher-replay.mjs MODEL.onnx REPLAY.jsonl [starts] [seed] [move_ms] [10|15|50] [red|blue|both]');
const learnerColors = colorArg === 'both' ? [RED, BLUE] : [colorArg === 'red' ? RED : BLUE];
assert(Number.isSafeInteger(seed + pairs - 1), 'Диапазон seed выходит за пределы безопасных целых');
process.env.DOTS_ONNX_MODEL = model;
const { chooseOnnxMove } = await import('../tests/support/onnx-player.mjs');
const cells = size * size;
const stride = size === 50 ? 5 : 1;
await mkdir(dirname(path), { recursive: true });
const buffer = await open(path, 'wx');
try {
  for (let pair = 0; pair < pairs; pair++) {
    for (const learner of learnerColors) {
      const start = seed + pair;
      const random = seededRandom(start);
      const game = new DotsGame(size, size);
      const positions = [];
      for (let ply = 0; ply < 2; ply++) {
        const free = game.freeCells();
        assert(game.play(...free[Math.floor(random() * free.length)]).ok);
      }
      while (!game.full) {
        const turn = game.turn;
        const ply = game.order.length;
        const request = { ...game.snapshot(), you: NAME[turn], gameId: `teacher-${start}-${learner}`,
          moveNo: game.order.length + 1, moveTimeoutMs: budget };
        const move = turn === learner ? await chooseOnnxMove(request)
          : teacher(request);
        assert(game.isFree(move?.x, move?.y), 'Игрок вернул недопустимый ход');
        if ((ply - 2) % stride !== 0) {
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
        assert(game.play(move.x, move.y).ok);
        positions.push({ ply, turn, features, policy: turn !== learner ? index : null });
      }
      const margin = game.scoreOf(RED) - game.scoreOf(BLUE);
      const row = {
        version: 1, size, stride, seed: start, learner: NAME[learner], margin,
        positions: positions.map(({ turn, ...position }) =>
          ({ ...position, value: Math.sign(turn === RED ? margin : -margin) })),
      };
      await buffer.appendFile(JSON.stringify(row) + '\n');
      console.log(JSON.stringify({ seed: start, size, learner: NAME[learner], positions: positions.length,
        policyTargets: positions.filter(position => position.policy !== null).length,
        margin: game.scoreOf(learner) - game.scoreOf(opp(learner)) }));
    }
  }
} finally {
  await buffer.close();
}

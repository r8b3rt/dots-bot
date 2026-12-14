import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { DotsGame } from '../tests/support/arena-reference.mjs';
import { seededRandom } from '../tests/support/arena.mjs';

const [modelPath, repetitions = '3', threadCount = '1', mode = 'windows'] = process.argv.slice(2);
const samples = Number(repetitions);
const threads = Number(threadCount);
assert(modelPath && Number.isSafeInteger(samples) && samples > 0 && Number.isSafeInteger(threads) && threads > 0 &&
  ['windows', 'full'].includes(mode),
  'node scripts/benchmark-onnx-move.mjs MODEL.onnx [samples_per_position] [onnx_threads] [windows|full]');

const loadStarted = performance.now();
process.env.DOTS_ONNX_MODEL = modelPath;
process.env.DOTS_ONNX_THREADS = String(threads);
const { chooseOnnxMove } = await import('../tests/support/onnx-player.mjs');
const loadMs = performance.now() - loadStarted;
const random = seededRandom(5161);
const game = new DotsGame(100, 100);
const timings = [];
console.log(JSON.stringify({ cpu: cpus()[0]?.model, logicalCpus: cpus().length, threads, mode, loadMs }));
for (const plies of [40, 1000, 5000, 8500]) {
  const free = game.freeCells();
  while (game.order.length < plies) {
    const index = Math.floor(random() * free.length);
    assert(game.play(...free[index]).ok);
    free[index] = free.at(-1);
    free.pop();
  }
  const request = { ...game.snapshot(), you: game.turn === 1 ? 'red' : 'blue', moveTimeoutMs: 1000 };
  for (let sample = 0; sample < samples; sample++) {
    const started = performance.now();
    let inferenceMs;
    let coverage;
    const move = await chooseOnnxMove(request, elapsed => { inferenceMs = elapsed; }, {
      activeWindows: mode === 'windows',
      onWindows: details => { coverage = details; },
    });
    assert(game.isFree(move?.x, move?.y), 'Движок вернул недопустимый ход');
    const moveMs = performance.now() - started;
    timings.push(moveMs);
    console.log(JSON.stringify({ plies, sample, inferenceMs, moveMs, move, ...coverage }));
  }
}
timings.sort((a, b) => a - b);
const p95Ms = timings[Math.ceil(timings.length * 0.95) - 1];
const maxMs = timings.at(-1);
console.log(JSON.stringify({ samples: timings.length, p95Ms, maxMs, underOneSecond: maxMs < 1000 }));

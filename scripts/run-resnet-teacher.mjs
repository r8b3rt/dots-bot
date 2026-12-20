import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RESNET_FIELD_SIZES as sizes, RESNET_MOVE_MS, resnetOpeningSeed } from '../ai/resnet-fields.mjs';
import { watchCompletedReplay } from './completed-replay.mjs';

const [output, initialWeights, initialOnnx, minutesArg = '120', seedArg = '620001'] = process.argv.slice(2);
const minutes = Number(minutesArg);
const seed = Number(seedArg);
assert(output && initialWeights && initialOnnx && Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 1440 &&
  Number.isSafeInteger(seed) && seed > 0, 'Usage: node scripts/run-resnet-teacher.mjs OUTPUT INITIAL.pt INITIAL.onnx [minutes] [seed]');

const started = Date.now();
const selfPlay = process.env.DOTS_RESNET_SELFPLAY === '1';
const continuous = selfPlay && process.env.DOTS_RESNET_CONTINUOUS === '1';
const resumeRound = Number(process.env.DOTS_RESNET_RESUME_ROUND ?? 0);
const replayGames = Number(process.env.DOTS_RESNET_REPLAY_GAMES ?? (selfPlay ? 64 : 16));
assert(Number.isSafeInteger(resumeRound) && resumeRound >= 0);
assert(Number.isSafeInteger(replayGames) && replayGames >= 1 && replayGames <= 512);
const gameLimit = Number(process.env.DOTS_RESNET_GAME_LIMIT ?? 0);
assert(Number.isSafeInteger(gameLimit) && gameLimit >= 0);
const deadline = continuous || gameLimit ? null : process.env.DOTS_TEACHER_DEADLINE
  ? Date.parse(process.env.DOTS_TEACHER_DEADLINE) : started + minutes * 60_000;
assert(continuous || gameLimit || Number.isFinite(deadline) && deadline > started && deadline - started <= 86_400_000,
  'Invalid deadline');
const firstSize = Number(process.env.DOTS_TEACHER_FIRST_SIZE ?? 10);
assert(sizes.includes(firstSize), 'Unsupported starting board size');
const python = process.env.DOTS_TEACHER_PYTHON ?? 'python3';
const statusPath = join(output, 'latest.json');
const replayPaths = process.env.DOTS_TEACHER_PRIOR_REPLAY ? [process.env.DOTS_TEACHER_PRIOR_REPLAY] : [];
let current = { round: resumeRound, weights: initialWeights, onnx: initialOnnx,
  ...(replayPaths[0] && { replay: replayPaths[0] }) };
let child;
let reason;
let created = false;
function stop(message) {
  reason ??= message;
  child?.kill();
}
const timer = deadline ? setTimeout(() => stop('time-limit'), deadline - Date.now()) : null;
const stopFile = process.env.DOTS_RESNET_STOP_FILE ?? (continuous ? join(output, 'STOP') : null);
process.on('SIGINT', () => stop('interrupted'));
process.on('SIGTERM', () => stop('interrupted'));

async function run(command, args) {
  if (reason) throw new Error(reason);
  await new Promise((resolve, reject) => {
    child = spawn(command, args, { stdio: 'inherit', windowsHide: true });
    const finishReplay = watchCompletedReplay(child, args[0] === 'scripts/generate-teacher-replay.mjs' ? args[2] : null);
    child.once('error', error => { finishReplay(); reject(error); });
    child.once('close', (code, signal) => {
      child = undefined;
      const reaped = finishReplay();
      if (code === 0 || reaped) resolve();
      else reject(new Error(`${command} exited with ${code ?? signal}`));
    });
  });
}

async function publish(state) {
  const temp = `${statusPath}.tmp`;
  const record = JSON.stringify({ ...state, moveTimeoutMs: RESNET_MOVE_MS, started: new Date(started), deadline: deadline ? new Date(deadline) : null,
    updated: new Date() });
  await writeFile(temp, record + '\n');
  await rename(temp, statusPath);
  await appendFile(join(output, 'progress.jsonl'), record + '\n');
}

try {
  await mkdir(output);
  created = true;
  await publish({ ...current, state: 'running' });
  for (let round = resumeRound + 1; !reason; round++) {
    if (stopFile && existsSync(stopFile)) {
      reason = 'interrupted';
      break;
    }
    const pair = Math.floor((round - 1) / 2);
    const roundSeed = resnetOpeningSeed(seed + pair);
    const size = sizes[(sizes.indexOf(firstSize) + pair) % sizes.length];
    const color = round % 2 === 1 ? 'blue' : 'red';
    const replay = join(output, `games-${round}.jsonl`);
    const slot = round % 2;
    const weights = join(output, `weights-${slot}.pt`);
    const onnx = join(output, `model-${slot}.onnx`);
    const bufferPath = join(output, `replay-window-${slot}.jsonl`);
    await publish({ ...current, state: 'running', activeSize: size, activeColor: color });
    await run(process.execPath, ['scripts/generate-teacher-replay.mjs', current.onnx, replay, '1', String(roundSeed), String(RESNET_MOVE_MS), String(size), color]);
    replayPaths.push(replay);
    if (replayPaths.length > replayGames) {
      const expired = replayPaths.shift();
      if (continuous && expired !== process.env.DOTS_TEACHER_PRIOR_REPLAY) await unlink(expired);
    }
    const window = await Promise.all(replayPaths.slice(-replayGames).map(path => readFile(path, 'utf8')));
    const games = window.join('').trimEnd().split('\n').slice(-replayGames);
    await writeFile(bufferPath, games.join('\n') + '\n');
    const steps = (size === 10 ? 8 : 12) + (selfPlay ? 4 : 0);
    await run(python, ['ai/train_resnet_teacher.py', bufferPath, weights, '--init', current.weights,
      '--steps', String(steps), '--batch', selfPlay ? '12' : '8', '--seed', String(seed + round - 1), '--first-size', String(size)]);
    await run(python, ['ai/export_resnet.py', onnx, '--checkpoint', weights]);
    current = { round, weights, onnx, replay: bufferPath, lastTrainingSeed: roundSeed, lastSize: size, lastColor: color };
    await publish({ ...current, state: 'running' });
    if (round - resumeRound === gameLimit) reason = 'game-limit';
  }
} catch (error) {
  if (!reason) {
    reason = 'error';
    console.error(error);
    process.exitCode = 1;
  }
} finally {
  clearTimeout(timer);
  if (created) await publish({ ...current, state: 'stopped', reason });
}

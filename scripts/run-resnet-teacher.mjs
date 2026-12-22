import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RESNET_FIELD_SIZES as sizes, RESNET_MOVE_MS, resnetOpeningSeed } from '../ai/resnet-fields.mjs';
import { watchCompletedReplay } from './completed-replay.mjs';
import { arenaSummary, shouldConfirm, shouldPromote } from '../ai/resnet-generation.mjs';

const [output, initialWeights, initialOnnx, minutesArg = '120', seedArg = '620001'] = process.argv.slice(2);
const minutes = Number(minutesArg);
const seed = Number(seedArg);
assert(output && initialWeights && initialOnnx && Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 1440 &&
  Number.isSafeInteger(seed) && seed > 0, 'Usage: node scripts/run-resnet-teacher.mjs OUTPUT INITIAL.pt INITIAL.onnx [minutes] [seed]');

const started = Date.now();
const selfPlay = process.env.DOTS_RESNET_SELFPLAY === '1';
const continuous = selfPlay && process.env.DOTS_RESNET_CONTINUOUS === '1';
const generations = continuous && process.env.DOTS_RESNET_GENERATIONS !== '0';
const generationGames = Number(process.env.DOTS_RESNET_GENERATION_GAMES ?? 36);
const arenaPairs = Number(process.env.DOTS_RESNET_ARENA_PAIRS ?? 2);
const resumeRound = Number(process.env.DOTS_RESNET_RESUME_ROUND ?? 0);
const replayGames = Number(process.env.DOTS_RESNET_REPLAY_GAMES ?? (generations ? 96 : selfPlay ? 64 : 16));
assert(Number.isSafeInteger(resumeRound) && resumeRound >= 0);
assert(Number.isSafeInteger(replayGames) && replayGames >= 1 && replayGames <= 512);
assert(Number.isSafeInteger(generationGames) && generationGames >= 6 && generationGames % 6 === 0);
assert(Number.isSafeInteger(arenaPairs) && arenaPairs >= 1 && arenaPairs <= 20);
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
let current = { round: resumeRound, modelRound: resumeRound, weights: initialWeights, onnx: initialOnnx,
  ...(replayPaths[0] && { replay: replayPaths[0] }) };
let champion;
let championSlot = 0;
let generation = 1;
let generationTraining = [];
let lastArena;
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

async function runOnce(command, args, extraEnv) {
  if (reason) throw new Error(reason);
  await new Promise((resolve, reject) => {
    const replay = args[0] === 'scripts/generate-teacher-replay.mjs' ? args[2] : null;
    child = spawn(command, args, { stdio: 'inherit', windowsHide: true, env: { ...process.env, ...extraEnv } });
    const finishReplay = watchCompletedReplay(child, replay);
    const timeoutMs = replay ? Number(args[3]) * (args[7] === 'both' ? 2 : 1) * Number(args[6]) ** 2 * Number(args[5]) + 120_000 : 300_000;
    const watchdog = setTimeout(() => child?.kill(), timeoutMs);
    child.once('error', error => { clearTimeout(watchdog); finishReplay(); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(watchdog);
      child = undefined;
      const reaped = finishReplay();
      if (code === 0 || reaped || (replay && existsSync(`${replay}.done`))) resolve();
      else reject(new Error(`${command} exited with ${code ?? signal}`));
    });
  });
}

async function run(command, args, extraEnv) {
  try {
    await runOnce(command, args, extraEnv);
  } catch (error) {
    if (!generations || reason) throw error;
    const replay = args[0] === 'scripts/generate-teacher-replay.mjs' ? args[2] : null;
    if (replay && existsSync(replay)) await rename(replay, `${replay}.failed`);
    console.error(`Retrying ${args[0]}: ${error.message}`);
    await runOnce(command, args, extraEnv);
  }
}

async function publish(state) {
  const temp = `${statusPath}.tmp`;
  const record = JSON.stringify({ ...state, ...(generations && { generation, champion, generationGames,
    generationCompleted: generationTraining.length, lastArena }),
    moveTimeoutMs: RESNET_MOVE_MS, started: new Date(started), deadline: deadline ? new Date(deadline) : null,
    updated: new Date() });
  await writeFile(temp, record + '\n');
  await rename(temp, statusPath);
  await appendFile(join(output, 'progress.jsonl'), record + '\n');
}

async function saveChampion(candidate, slot) {
  const weights = join(output, `champion-${slot}.pt`);
  const onnx = join(output, `champion-${slot}.onnx`);
  await copyFile(candidate.weights, weights);
  await copyFile(candidate.onnx, onnx);
  return { round: candidate.round, weights, onnx };
}

async function playArena(stage) {
  const games = [];
  for (const size of sizes) {
    if (stopFile && existsSync(stopFile)) {
      reason = 'interrupted';
      break;
    }
    const arenaSeed = resnetOpeningSeed(seed + 5_000_000 + generation * 1000 + stage * 100 + size);
    const replay = join(output, `arena-${generation}-${stage}-${size}.jsonl`);
    await publish({ ...current, state: 'checking', arenaStage: stage, activeSize: size });
    await run(process.execPath, ['scripts/generate-teacher-replay.mjs', current.onnx, replay, String(arenaPairs),
      String(arenaSeed), String(RESNET_MOVE_MS), String(size), 'both'], {
      DOTS_RESNET_EVALUATION: '1', DOTS_RESNET_ARENA_MODEL: champion.onnx, DOTS_RESNET_REUSE_TREE: '1',
      DOTS_RESNET_ARENA_MODE: stage === 1 ? 'mcts' : 'hybrid',
      DOTS_RESNET_SIMULATIONS: '160', DOTS_RESNET_DEEP_SIMULATIONS: '160', DOTS_RESNET_TACTICAL_SIMULATIONS: '160',
    });
    for (const line of (await readFile(replay, 'utf8')).trim().split('\n')) {
      const game = JSON.parse(line);
      assert(game.source === 'arena' && game.positions.length === 0);
      games.push({ size, seed: game.seed, color: game.learner, mode: game.arenaMode, margin: game.learner === 'red' ? game.margin : -game.margin });
    }
  }
  return games;
}

async function gate() {
  const games = await playArena(1);
  if (!reason && shouldConfirm(games)) games.push(...await playArena(2));
  if (reason) return;
  const hybrid = arenaSummary(games.filter(game => game.mode === 'hybrid'));
  const promoted = games.length === sizes.length * arenaPairs * 4 && hybrid.score >= 0.5 && shouldPromote(games, sizes);
  const training = sizes.map(size => {
    const rows = generationTraining.filter(game => game.size === size);
    return { size, games: rows.length, draws: rows.filter(game => game.margin === 0).length,
      meanAbsoluteMargin: rows.reduce((sum, game) => sum + Math.abs(game.margin), 0) / rows.length,
      meanMoveMs: rows.reduce((sum, game) => sum + game.search.milliseconds / game.search.moves, 0) / rows.length };
  });
  const result = { generation, candidateRound: current.round, championRound: champion.round, promoted,
    ...arenaSummary(games), mcts: arenaSummary(games.filter(game => game.mode === 'mcts')), hybrid, training, gamesDetail: games };
  if (promoted) {
    championSlot = 1 - championSlot;
    champion = await saveChampion(current, championSlot);
  } else {
    current = { ...current, modelRound: champion.round, weights: champion.weights, onnx: champion.onnx };
  }
  await appendFile(join(output, 'arena-results.jsonl'), JSON.stringify(result) + '\n');
  console.log(JSON.stringify({ arenaResult: result }));
  lastArena = result;
  generationTraining = [];
  generation++;
  await publish({ ...current, state: 'running', lastArena: result });
}

try {
  await mkdir(output);
  created = true;
  if (generations) champion = await saveChampion(current, championSlot);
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
    const trainingSimulations = { 10: 28, 15: 32, 20: 36 }[size];
    await run(process.execPath, ['scripts/generate-teacher-replay.mjs', generations ? champion.onnx : current.onnx,
      replay, '1', String(roundSeed), String(RESNET_MOVE_MS), String(size), color], generations ? {
      DOTS_RESNET_EVALUATION: '0', DOTS_RESNET_ARENA_MODEL: '', DOTS_RESNET_ARENA_MODE: '', DOTS_RESNET_REUSE_TREE: '0',
      DOTS_RESNET_SIMULATIONS: String(trainingSimulations), DOTS_RESNET_DEEP_SIMULATIONS: '80',
      DOTS_RESNET_TACTICAL_SIMULATIONS: '64',
    } : undefined);
    replayPaths.push(replay);
    if (replayPaths.length > replayGames) {
      const expired = replayPaths.shift();
      if (continuous && expired !== process.env.DOTS_TEACHER_PRIOR_REPLAY) await unlink(expired);
    }
    const window = await Promise.all(replayPaths.slice(-replayGames).map(path => readFile(path, 'utf8')));
    const games = window.join('').trimEnd().split('\n').slice(-replayGames);
    if (generations) {
      const { size, margin, search } = JSON.parse(games.at(-1));
      generationTraining.push({ size, margin, search });
    }
    await writeFile(bufferPath, games.join('\n') + '\n');
    const steps = (size === 10 ? 8 : 12) + (selfPlay ? 4 : 0);
    await run(python, ['ai/train_resnet_teacher.py', bufferPath, weights, '--init', current.weights,
      '--steps', String(steps), '--batch', selfPlay ? '12' : '8', '--seed', String(seed + round - 1), '--first-size', String(size)]);
    await run(python, ['ai/export_resnet.py', onnx, '--checkpoint', weights]);
    current = { round, modelRound: round, weights, onnx, replay: bufferPath, lastTrainingSeed: roundSeed, lastSize: size, lastColor: color };
    await publish({ ...current, state: 'running' });
    if (generations && (round - resumeRound) % generationGames === 0) await gate();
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

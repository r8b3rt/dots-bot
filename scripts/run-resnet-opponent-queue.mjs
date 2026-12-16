import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { RESNET_FIELD_SIZES as sizes, RESNET_MOVE_MS, resnetOpeningSeed } from '../ai/resnet-fields.mjs';
import { watchCompletedReplay } from './completed-replay.mjs';

const [initialStatus, output, ...opponents] = process.argv.slice(2);
assert(initialStatus && output, 'Usage: node scripts/run-resnet-opponent-queue.mjs STATUS OUTPUT [URL ...]');
const urls = opponents.map(value => new URL(value));
assert(urls.every(url => url.protocol === 'https:' && !url.username && !url.password), 'Use HTTPS bot URLs without credentials');
const local = { name: 'local-algorithm' };
const opponentsToBeat = [local, ...urls.map(url => ({ name: url.hostname, url }))];
const gatePairs = Number(process.env.DOTS_RESNET_GATE_PAIRS ?? 2);
const seedOffset = Number(process.env.DOTS_RESNET_QUEUE_SEED_OFFSET ?? 0);
const localInterval = 4 * 60 * 60 * 1000;
const firstCheck = process.env.DOTS_RESNET_FIRST_CHECK ? Date.parse(process.env.DOTS_RESNET_FIRST_CHECK)
  : Date.now() + localInterval;
assert(Number.isFinite(firstCheck), 'Invalid first validation time');
assert(Number.isSafeInteger(gatePairs) && gatePairs > 0 && gatePairs <= 20);
assert(Number.isSafeInteger(seedOffset) && seedOffset >= 0);

await mkdir(output);
let stage;
let stopping = false;
const wake = new AbortController();
const stopFile = join(output, 'STOP');
function stop() {
  if (stopping) return;
  stopping = true;
  wake.abort();
  if (!existsSync(stopFile)) void writeFile(stopFile, '').catch(error => console.error(error));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
const stopWatcher = setInterval(() => {
  if (existsSync(stopFile)) stop();
}, 1000);

async function status(state, data = {}) {
  const record = JSON.stringify({ state, stage, moveTimeoutMs: RESNET_MOVE_MS, updated: new Date(), ...data }) + '\n';
  const temp = join(output, 'latest.tmp');
  await writeFile(temp, record);
  await rename(temp, join(output, 'latest.json'));
  await appendFile(join(output, 'progress.jsonl'), record);
}

async function finished(path) {
  for (;;) {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (saved.state === 'stopped' && ['time-limit', 'gated-handoff'].includes(saved.reason)) {
      assert(saved.round > 0, 'Stage did not export a trained checkpoint');
      return saved;
    }
    if (saved.state !== 'running' || Date.now() > Date.parse(saved.deadline) + 60_000) {
      throw new Error(`Training did not finish normally: ${path}`);
    }
    await sleep(5000, undefined, { signal: wake.signal });
  }
}

async function run(script, args, env) {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...env, DOTS_RESNET_STOP_FILE: stopFile },
      stdio: 'inherit', windowsHide: true,
    });
    const finishReplay = watchCompletedReplay(child, script === 'scripts/generate-teacher-replay.mjs' ? args[1] : null);
    child.once('error', error => { finishReplay(); reject(error); });
    child.once('close', (code, signal) => {
      resolve(finishReplay() ? 0 : code ?? signal);
    });
  });
  if (existsSync(stopFile)) stop();
  if (result !== 0 && !stopping) throw new Error(`${script} exited with ${result}; see queue stderr`);
}

const env = { ...process.env };
for (const key of ['DOTS_TEACHER_DEADLINE', 'DOTS_TEACHER_FIRST_SIZE', 'DOTS_TEACHER_PRIOR_REPLAY',
  'DOTS_RESNET_SELFPLAY', 'DOTS_RESNET_CONTINUOUS', 'DOTS_RESNET_OPPONENT_URL', 'DOTS_RESNET_OPPONENT_TOKEN',
  'DOTS_RESNET_GAME_LIMIT', 'DOTS_RESNET_EVALUATION']) {
  delete env[key];
}

function opponentEnv(opponent) {
  if (!opponent.url) return env;
  const tokenKey = `DOTS_OPPONENT_TOKEN_${opponent.name.split('.')[0].toUpperCase()}`;
  return { ...env, DOTS_RESNET_OPPONENT_URL: opponent.url.href, DOTS_RESNET_OPPONENT_TOKEN: env[tokenKey] ?? '' };
}

async function gate(candidate, opponent, cycle, index, label = 'candidate') {
  const result = { opponent: opponent.name, passed: true, games: [] };
  for (const size of sizes) {
    for (let pair = 0; pair < gatePairs; pair++) {
      const seed = resnetOpeningSeed(seedOffset + 2_000_000 + cycle * 10_000 + index * 1000 + size * 20 + pair);
      for (const color of ['blue', 'red']) {
        if (stopping) return { ...result, passed: false };
        const replay = join(output, `gate-${cycle}-${index}-${label}-${size}-${pair}-${color}.jsonl`);
        await status('checking', { cycle, checkpoint: candidate.onnx, opponent: opponent.name, size, seed, color, label });
        await run('scripts/generate-teacher-replay.mjs',
          [candidate.onnx, replay, '1', String(seed), String(RESNET_MOVE_MS), String(size), color],
          { ...opponentEnv(opponent), DOTS_RESNET_EVALUATION: '1' });
        if (stopping) return { ...result, passed: false };
        const game = JSON.parse(await readFile(replay, 'utf8'));
        const margin = color === 'red' ? game.margin : -game.margin;
        result.games.push({ size, seed, color, margin });
        if (margin <= 0) result.passed = false;
      }
    }
  }
  return result;
}

function compareResults(candidate, champion) {
  const wins = result => result.games.filter(game => game.margin > 0).length;
  const margin = result => result.games.reduce((total, game) => total + game.margin, 0);
  return wins(candidate) - wins(champion) || margin(candidate) - margin(champion);
}

try {
  stage = 'local-teacher';
  await status('waiting', { checkpointStatus: initialStatus });
  let latest = await finished(initialStatus);
  let block = 0;
  let priorBlock;
  let priorReplay = latest.replay;
  async function trainBlock(opponent, cycle, phase, nextCheck) {
    if (stopping) return;
    stage = opponent.name;
    const path = join(output, `training-${++block}`);
    const checkpointStatus = join(path, 'latest.json');
    await status('running', { checkpointStatus, opponent: opponent.name, cycle, phase, nextCheck });
    await run('scripts/run-resnet-teacher.mjs',
      [path, latest.weights, latest.onnx, '60', String(seedOffset + 800001 + block * 3)],
      { ...opponentEnv(opponent), DOTS_RESNET_GAME_LIMIT: '6',
        ...(priorReplay && { DOTS_TEACHER_PRIOR_REPLAY: priorReplay }) });
    if (stopping) return;
    latest = JSON.parse(await readFile(checkpointStatus, 'utf8'));
    assert(latest.reason === 'game-limit' && latest.round === 6, 'Opponent training block did not finish normally');
    if (priorBlock) {
      // Retire only checkpoints produced by this queue, preserving all game logs.
      for (const file of ['weights-0.pt', 'weights-1.pt', 'model-0.onnx', 'model-1.onnx']) {
        await rm(join(priorBlock, file), { force: true });
      }
    }
    priorBlock = path;
    priorReplay = latest.replay ?? join(path, 'replay-window.jsonl');
  }

  let cycle = 1;
  for (const [index, opponent] of opponentsToBeat.entries()) {
    if (stopping) break;
    const championWeights = join(output, `champion-${index}.pt`);
    const initialOnnx = join(output, `champion-${index}-initial.onnx`);
    await copyFile(latest.weights, championWeights);
    await copyFile(latest.onnx, initialOnnx);
    let champion = { ...latest, weights: championWeights, onnx: initialOnnx };
    let nextCheck = index === 0 ? firstCheck : Date.now() + localInterval;
    const phase = index === 0 ? 'local-only' : 'external-opponent';
    while (!stopping) {
      do {
        await trainBlock(opponent, cycle, phase, new Date(nextCheck));
      } while (!stopping && Date.now() < nextCheck);
      if (stopping) break;
      stage = index === 0 ? 'local-validation' : 'external-validation';
      nextCheck = Date.now() + localInterval;
      const validatedModel = join(output, `validation-${cycle}.onnx`);
      await copyFile(latest.onnx, validatedModel);
      const result = await gate({ ...latest, onnx: validatedModel }, opponent, cycle, index);
      if (stopping) break;
      const championResult = result.passed ? null : await gate(champion, opponent, cycle, index, 'champion');
      if (stopping) break;
      const promote = result.passed || compareResults(result, championResult) > 0;
      const compared = champion.onnx;
      if (promote) {
        const temp = `${championWeights}.tmp`;
        await copyFile(latest.weights, temp);
        await rename(temp, championWeights);
        champion = { ...latest, weights: championWeights, onnx: validatedModel };
      }
      await appendFile(join(output, 'gates.jsonl'),
        JSON.stringify({ cycle, phase, checkpoint: validatedModel, results: [result],
          championCheckpoint: compared, championResult, decision: promote ? 'promoted' : 'retained' }) + '\n');
      // The next training block starts from the winner of the paired comparison.
      // Keep newly collected experience even when rejecting the weight update.
      latest = champion;
      cycle++;
      if (result.passed) break;
    }
    if (stopping) break;
  }
  if (!stopping) {
    stage = 'selfplay';
    const path = join(output, 'selfplay');
    await status('running', { checkpointStatus: join(path, 'latest.json') });
    await run('scripts/run-resnet-teacher.mjs', [path, latest.weights, latest.onnx, '60', String(seedOffset + 900001)],
      { ...env, DOTS_RESNET_SELFPLAY: '1', DOTS_RESNET_CONTINUOUS: '1' });
  }
  await status('stopped');
} catch (error) {
  if (stopping) await status('stopped');
  else {
    await status('blocked', { reason: error.message });
    console.error(error);
    process.exitCode = 1;
  }
} finally {
  clearInterval(stopWatcher);
}

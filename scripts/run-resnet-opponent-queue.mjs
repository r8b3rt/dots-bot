import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [initialStatus, output, ...opponents] = process.argv.slice(2);
assert(initialStatus && output && opponents.length, 'Usage: node scripts/run-resnet-opponent-queue.mjs STATUS OUTPUT URL ...');
const urls = opponents.map(value => new URL(value));
assert(urls.every(url => url.protocol === 'https:' && !url.username && !url.password), 'Use HTTPS bot URLs without credentials');
const stageMinutes = Number(process.env.DOTS_RESNET_OPPONENT_MINUTES ?? 60);
assert(Number.isSafeInteger(stageMinutes) && stageMinutes > 0 && stageMinutes <= 1440);

await mkdir(output);
let stage;
let child;
let stopping = false;
const wake = new AbortController();
function stop() {
  stopping = true;
  wake.abort();
  child?.kill('SIGINT');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

async function status(state, data = {}) {
  const record = JSON.stringify({ state, stage, updated: new Date(), ...data }) + '\n';
  const temp = join(output, 'latest.tmp');
  await writeFile(temp, record);
  await rename(temp, join(output, 'latest.json'));
  await appendFile(join(output, 'progress.jsonl'), record);
}

async function finished(path) {
  for (;;) {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (saved.state === 'stopped' && saved.reason === 'time-limit') {
      assert(saved.round > 0, 'Stage did not export a trained checkpoint');
      return saved;
    }
    if (saved.state !== 'running' || Date.now() > Date.parse(saved.deadline) + 60_000) {
      throw new Error(`Training did not finish normally: ${path}`);
    }
    await sleep(5000, undefined, { signal: wake.signal });
  }
}

async function train(path, weights, onnx, seed, env) {
  const result = await new Promise((resolve, reject) => {
    child = spawn(process.execPath, ['scripts/run-resnet-teacher.mjs', path, weights, onnx,
      String(stageMinutes), String(seed)], { env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      child = undefined;
      resolve(code ?? signal);
    });
  });
  if (result !== 0 && !stopping) throw new Error(`Trainer exited with ${result}; see stderr and ${path}/latest.json`);
}

const env = { ...process.env };
for (const key of ['DOTS_TEACHER_DEADLINE', 'DOTS_TEACHER_FIRST_SIZE', 'DOTS_TEACHER_PRIOR_REPLAY',
  'DOTS_RESNET_SELFPLAY', 'DOTS_RESNET_CONTINUOUS', 'DOTS_RESNET_OPPONENT_URL', 'DOTS_RESNET_OPPONENT_TOKEN']) {
  delete env[key];
}

try {
  stage = 'local-teacher';
  await status('waiting', { checkpointStatus: initialStatus });
  let latest = await finished(initialStatus);
  for (const [index, url] of urls.entries()) {
    if (stopping) break;
    stage = url.hostname;
    const path = join(output, `opponent-${index + 1}`);
    await status('running', { checkpointStatus: join(path, 'latest.json'), opponent: url.href });
    const tokenKey = `DOTS_OPPONENT_TOKEN_${url.hostname.split('.')[0].toUpperCase()}`;
    await train(path, latest.weights, latest.onnx, 800001 + index * 10000,
      { ...env, DOTS_RESNET_OPPONENT_URL: url.href, DOTS_RESNET_OPPONENT_TOKEN: env[tokenKey] ?? '' });
    if (stopping) break;
    latest = await finished(join(path, 'latest.json'));
  }
  if (!stopping) {
    stage = 'selfplay';
    const path = join(output, 'selfplay');
    await status('running', { checkpointStatus: join(path, 'latest.json') });
    await train(path, latest.weights, latest.onnx, 900001,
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
}

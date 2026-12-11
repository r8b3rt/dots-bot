import { parentPort, workerData } from 'node:worker_threads';
import { chooseMove } from '../bot/index.js';

const { request, deadline } = workerData;
const mode = process.env.DOTS_AI_MODE;
let advice;
if (['strategist', 'critic', 'hybrid'].includes(mode)) {
  try {
    const { loadAdvice } = await import('../ai/hybrid.js');
    advice = loadAdvice(mode);
  } catch {
    // The deployment may omit the entire ai directory.
  }
}
if (mode === 'neural' && request.field?.infinite !== true && performance.now() < deadline) {
  try {
    const { loadCheckpoint, createNeuralAdvice } = await import('../ai/neural.js');
    advice = createNeuralAdvice(loadCheckpoint(), request);
  } catch {
    // The algorithm can run without a usable checkpoint.
  }
}
request.moveTimeoutMs = Math.max(0, deadline - performance.now());
const checkpoint = move => parentPort.postMessage({ move });
parentPort.postMessage({ final: true, move: chooseMove(request, { advice, checkpoint }) });

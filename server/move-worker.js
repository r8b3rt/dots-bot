import { parentPort, workerData } from 'node:worker_threads';
import { chooseMove } from '../bot/index.js';
import { neuralReserve } from '../bot/time-budget.js';

const { request, deadline } = workerData;
const mode = process.env.DOTS_AI_MODE;
let advice;
if (['strategist', 'critic', 'hybrid'].includes(process.env.DOTS_AI_MODE)) {
  try {
    const { loadAdvice } = await import('../ai/hybrid.js');
    advice = loadAdvice(process.env.DOTS_AI_MODE);
  } catch {
    // The deployment may omit the entire ai directory.
  }
}
request.moveTimeoutMs = Math.max(0, deadline - performance.now());
const checkpoint = move => parentPort.postMessage({ move });
if (mode === 'neural') request.moveTimeoutMs -= neuralReserve(request.moveTimeoutMs);
let move = chooseMove(request, { advice, checkpoint });
if (mode === 'neural' && move && performance.now() < deadline) {
  checkpoint(move);
  try {
    const { loadCheckpoint, chooseNeuralMove } = await import('../ai/neural.js');
    move = chooseNeuralMove(loadCheckpoint(), request, move, deadline);
  } catch {
    // Keep the algorithm's move when the checkpoint is missing or unusable.
  }
}
parentPort.postMessage({ final: true, move });

import { parentPort, workerData } from 'node:worker_threads';
import { chooseMove } from '../bot/index.js';

const { request, deadline } = workerData;
request.moveTimeoutMs = Math.max(0, deadline - performance.now());
const move = chooseMove(request, { checkpoint: move => parentPort.postMessage({ move }) });
parentPort.postMessage({ final: true, move, strategy: 'search-v7' });

import { parentPort, workerData } from 'node:worker_threads';
import { chooseMove } from '../bot/index.js';

const { request, deadline } = workerData;
request.moveTimeoutMs = Math.max(0, deadline - performance.now());
const checkpoint = move => parentPort.postMessage({ move });
let strategy = 'portfolio';
const move = chooseMove(request, { checkpoint, onDecision: tag => { strategy = tag; } });
parentPort.postMessage({ final: true, move, strategy });

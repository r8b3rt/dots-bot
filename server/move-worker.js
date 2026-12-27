import { parentPort, workerData } from 'node:worker_threads';
import { chooseMove } from '../bot/index.js';


const { request, deadline, baselineDeadline, advisor } = workerData;
const select = advisor ? (await import('../bot/trajectory-hybrid.js')).chooseMoveWithAdvisor : chooseMove;
request.moveTimeoutMs = Math.max(0, deadline - performance.now());
const checkpoint = move => parentPort.postMessage({ move });
let strategy = 'portfolio';
const move = select(request, { checkpoint, baselineBudget: Math.max(0, (baselineDeadline ?? deadline)-performance.now()), onDecision: tag => { strategy = tag; } });
parentPort.postMessage({ final: true, move, strategy });

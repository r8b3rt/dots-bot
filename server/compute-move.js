import { Worker } from 'node:worker_threads';
import { requestBudget, sendReserve } from '../bot/time-budget.js';
import {openingAdvisorBudget} from '../bot/opening-budget.js';

export function computeMove(request, signal, started = performance.now(), onDecision = () => {}) {
  if (signal.aborted) return Promise.reject(signal.reason);
  const baseline = requestBudget(request);
  const budget = openingAdvisorBudget(request);
  const deadline = started + budget - sendReserve(budget);
  const remaining = () => deadline - performance.now();
  if (remaining() <= 0) return Promise.reject(new Error('Исчерпан бюджет запроса'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./move-worker.js', import.meta.url), { workerData: { request, deadline, baselineDeadline: started + baseline - sendReserve(baseline), advisor: budget > baseline } });
    let settled = false;
    let timer;
    const finish = (error, move) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      void worker.terminate();
      if (error) reject(error);
      else resolve(move);
    };
    const cancel = () => finish(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    let candidate;
    timer = setTimeout(() => candidate ? (onDecision('deadline-checkpoint'), finish(null, candidate)) : finish(new Error('Превышен лимит расчёта хода')), Math.max(1, remaining()));
    worker.on('message', message => {
      if (message.final) {
        if (['portfolio', 'pool-baseline', 'pool-race', 'proof-retained', 'development', 'development-pincer', 'portfolio-baseline', 'portfolio-used', 'anchor-route-race', 'trajectory-advisor', 'deadline-checkpoint'].includes(message.strategy)) onDecision(message.strategy);
        finish(null, message.move);
      }
      else candidate = message.move;
    });
    worker.once('error', error => finish(error));
    worker.once('exit', code => finish(new Error(`Поток расчёта завершился без ответа (${code})`)));
  });
}

import { chooseMove as algorithm } from '../../bot/index.js';
import { loadOnnxAdvice } from '../../ai/onnx-advice.js';
import { requestBudget, sendReserve } from '../../bot/time-budget.js';

const modelPath = process.env.DOTS_ONNX_MODEL;
if (!modelPath) throw new Error('Укажите DOTS_ONNX_MODEL');
const model = await loadOnnxAdvice(modelPath, Number(process.env.DOTS_ONNX_THREADS ?? 1));

export async function chooseOnnxMove(request, onInference, options, adviser = model) {
  const started = performance.now();
  const advice = await adviser.evaluate(request, options);
  const elapsed = performance.now() - started;
  onInference?.(elapsed);
  const budget = requestBudget(request);
  if (process.env.DOTS_RESNET_LEGACY_ADVICE === '1') {
    return algorithm({ ...request, moveTimeoutMs: Math.max(0, budget - sendReserve(budget) - elapsed) }, { advice });
  }
  return algorithm(request, {
    advice,
    deadlineMs: started + budget - sendReserve(budget),
    rootAdviceWeight: 18,
  });
}

export function chooseMove(request) {
  return chooseOnnxMove(request);
}


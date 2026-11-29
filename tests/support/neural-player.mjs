import { chooseMove as algorithm } from '../../bot/index.js';
import { neuralReserve } from '../../bot/time-budget.js';
import { chooseNeuralMove, loadCheckpoint } from '../../ai/neural.js';

const reference = new URL(import.meta.url).searchParams.get('role') === 'opponent';
const state = loadCheckpoint(reference ? process.env.DOTS_NEURAL_REFERENCE_MODEL : undefined);

export function chooseMove(request) {
  if (request.field.width !== state.size || request.field.height !== state.size) {
    throw new Error(`Веса рассчитаны на ${state.size}×${state.size}. Проверьте DOTS_SIZES`);
  }
  const budget = Math.min(request.moveTimeoutMs, request.timeLeftMs);
  const deadline = performance.now() + budget;
  const baseline = algorithm({ ...request, moveTimeoutMs: budget - neuralReserve(budget) });
  return baseline && performance.now() < deadline ? chooseNeuralMove(state, request, baseline, deadline) : baseline;
}

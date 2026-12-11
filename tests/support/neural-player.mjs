import { chooseMove as algorithm } from '../../bot/index.js';
import { createNeuralAdvice, loadCheckpoint } from '../../ai/neural.js';

const reference = new URL(import.meta.url).searchParams.get('role') === 'opponent';
const state = loadCheckpoint(reference ? process.env.DOTS_NEURAL_REFERENCE_MODEL : undefined);

export function chooseMove(request) {
  if (request.field.width !== state.size || request.field.height !== state.size) {
    throw new Error(`Веса рассчитаны на ${state.size}×${state.size}. Проверьте DOTS_SIZES`);
  }
  return algorithm(request, { advice: createNeuralAdvice(state, request) });
}

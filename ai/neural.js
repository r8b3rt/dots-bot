import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { encodePosition, selectLegalMove } from './position.js';

export const MODEL_PATH = 'models/dots-neural.json';
const INPUTS = 5 * 25 + 2;
const HIDDEN = 16;

export function createWeights(random) {
  return {
    hidden: Array.from({ length: HIDDEN }, () =>
      Array.from({ length: INPUTS + 1 }, () => (random() - 0.5) * 0.2)),
    policy: Array.from({ length: HIDDEN }, () => (random() - 0.5) * 0.2),
    arbiter: Array(HIDDEN).fill(0),
  };
}

export function validateCheckpoint(state) {
  const vector = (values, length) => Array.isArray(values) && values.length === length && values.every(Number.isFinite);
  const weights = state?.weights;
  if (state?.version !== 1 || !Number.isSafeInteger(state.size) || state.size < 4 || state.size > 100 ||
      !Number.isSafeInteger(state.cycle) || state.cycle < 1 ||
      !Number.isSafeInteger(state.nextGame) || state.nextGame < 0 ||
      !Array.isArray(weights?.hidden) || weights.hidden.length !== HIDDEN ||
      !weights.hidden.every(row => vector(row, INPUTS + 1)) ||
      !vector(weights.policy, HIDDEN) || !vector(weights.arbiter, HIDDEN)) {
    throw new TypeError('Неверный формат контрольной точки нейросети');
  }
  return state;
}

export function loadCheckpoint(path = process.env.DOTS_NEURAL_MODEL || MODEL_PATH) {
  return validateCheckpoint(JSON.parse(readFileSync(resolve(path), 'utf8')));
}

export function cellFeatures(input, index) {
  const { width, height, planes } = input;
  const size = width * height;
  const x = index % width;
  const y = Math.floor(index / width);
  const features = new Float32Array(INPUTS);
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const cell = ny * width + nx;
      const offset = (dy + 2) * 5 + dx + 2;
      for (let plane = 0; plane < 5; plane++) features[plane * 25 + offset] = planes[plane * size + cell];
    }
  }
  features[INPUTS - 2] = Math.min(x, width - 1 - x, 4) / 4;
  features[INPUTS - 1] = Math.min(y, height - 1 - y, 4) / 4;
  return features;
}

function activate(weights, features) {
  return weights.hidden.map(row => {
    let sum = row[INPUTS];
    for (let i = 0; i < INPUTS; i++) sum += row[i] * features[i];
    return Math.tanh(sum);
  });
}

function score(head, hidden) {
  return hidden.reduce((sum, value, index) => sum + value * head[index], 0);
}

export function proposeMove(weights, input, deadline = Infinity) {
  const scores = new Float64Array(input.legalMask.length);
  for (let index = 0; index < scores.length; index++) {
    if (index % 16 === 0 && performance.now() >= deadline) return null;
    if (input.legalMask[index]) scores[index] = score(weights.policy, activate(weights, cellFeatures(input, index)));
  }
  return selectLegalMove(scores, input);
}

export function arbitrate(weights, input, proposed, baseline) {
  if (!proposed) return baseline;
  if (!baseline) return proposed;
  const evaluate = ({ x, y }) => score(weights.arbiter, activate(weights, cellFeatures(input, y * input.width + x)));
  return evaluate(proposed) > evaluate(baseline) ? proposed : baseline;
}

export function chooseNeuralMove(state, request, baseline, deadline) {
  const field = request.field;
  if (field?.infinite || field?.width !== state.size || field?.height !== state.size) return baseline;
  const input = encodePosition(request);
  const proposed = proposeMove(state.weights, input, deadline);
  return performance.now() < deadline ? arbitrate(state.weights, input, proposed, baseline) : baseline;
}

// Pairwise logistic loss. Both outputs share the same trainable hidden layer.
export function trainPair(weights, output, first, second, target, learningRate = 0.02) {
  const head = weights[output];
  const a = activate(weights, first);
  const b = activate(weights, second);
  const logit = score(head, a) - score(head, b);
  const step = learningRate * (target - 1 / (1 + Math.exp(-logit)));
  for (let j = 0; j < HIDDEN; j++) {
    const firstGradient = step * head[j] * (1 - a[j] ** 2);
    const secondGradient = step * head[j] * (1 - b[j] ** 2);
    const row = weights.hidden[j];
    for (let i = 0; i < INPUTS; i++) row[i] += firstGradient * first[i] - secondGradient * second[i];
    row[INPUTS] += firstGradient - secondGradient;
    head[j] += step * (a[j] - b[j]);
  }
}

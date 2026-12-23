import { tacticalWindowSeeds } from '../bot/index.js';
import { NAME, opp } from '../tests/support/arena-reference.mjs';

const ROOT_WIDTH = 16;
const EXACT_CELLS = 5;

function exactScore(game) {
  if (game.full) return game.scoreOf(game.turn) - game.scoreOf(opp(game.turn));
  let best = -Infinity;
  for (const [x, y] of game.freeCells()) {
    const position = game.clone();
    position.play(x, y);
    best = Math.max(best, -exactScore(position));
  }
  return best;
}

function exactMove(game) {
  let best = -Infinity;
  let indices = [];
  for (const [x, y] of game.freeCells()) {
    const position = game.clone();
    position.play(x, y);
    const score = -exactScore(position);
    if (score > best) {
      best = score;
      indices = [];
    }
    if (score === best) indices.push(y * game.w + x);
  }
  return indices;
}

async function expand(game, node, model) {
  const request = { ...game.snapshot(), you: NAME[game.turn] };
  const { logits, value } = await model.evaluate(request, { withValue: true });
  const { tactical, attacks, dangers } = tacticalWindowSeeds(request);
  const ranked = game.freeCells().map(([x, y]) => y * game.w + x)
    .sort((a, b) => logits[b] - logits[a] || a - b);
  const tacticalSet = new Set(tactical.filter(index => !game.owner[index]));
  const urgency = new Map();
  for (const { index, count } of attacks) if (tacticalSet.has(index)) urgency.set(index, count);
  for (const { index, count } of dangers) if (tacticalSet.has(index)) urgency.set(index, (urgency.get(index) ?? 0) + 2 * count);
  const urgencyTotal = [...urgency.values()].reduce((sum, count) => sum + Math.sqrt(count), 0);
  const candidates = [...new Set([...tacticalSet, ...ranked.slice(0, ROOT_WIDTH)])];
  const best = Math.max(...candidates.map(index => logits[index]));
  const weights = candidates.map(index => Math.exp((logits[index] - best) / 1.25));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(value)) throw new Error('Invalid policy/value output');
  const tacticalShare = tacticalSet.size ? (dangers.some(move => move.count >= 3) ? 0.4 : 0.2) : 0;
  node.tactical = tacticalSet.size > 0;
  node.edges = candidates.map((index, i) => ({
    index, prior: (1 - tacticalShare) * (0.95 * weights[i] / total + 0.05 / candidates.length) +
      (urgency.has(index) ? tacticalShare * Math.sqrt(urgency.get(index)) / urgencyTotal : 0),
    urgency: urgency.get(index) ?? 0, visits: 0, sum: 0, node: {},
  }));
  node.visits = 0;
  return value;
}

// Gamma samples normalized across the root give Dirichlet exploration noise.
function gamma(shape, random) {
  if (shape < 1) return gamma(shape + 1, random) * Math.max(Number.EPSILON, random()) ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = Math.sqrt(-2 * Math.log(Math.max(Number.EPSILON, random()))) * Math.cos(2 * Math.PI * random());
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < x * x / 2 + d * (1 - v + Math.log(v))) return d * v;
  }
}

function rootPriors(edges, random) {
  if (!random) return edges.map(edge => edge.prior);
  const noise = edges.map(() => gamma(10 / edges.length, random));
  const total = noise.reduce((sum, value) => sum + value, 0);
  return edges.map((edge, index) => 0.75 * edge.prior + 0.25 * noise[index] / total);
}

function chooseByVisits(edges, random, temperature) {
  const ranked = [...edges].sort((a, b) => b.visits - a.visits || b.prior - a.prior);
  if (!random || !temperature || !ranked[0].visits) return ranked[0];
  const weights = ranked.map(edge => edge.visits ** (1 / temperature));
  let sample = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (let i = 0; i < ranked.length; i++) {
    sample -= weights[i];
    if (sample < 0) return ranked[i];
  }
  return ranked[0];
}

function settledRoot(root) {
  const ranked = [...root.edges].sort((a, b) => b.visits - a.visits);
  return ranked[0].visits >= 0.8 * root.visits && ranked[0].visits >= 3 * ranked[1].visits;
}

export async function searchResnetMove(game, model, moveMs, simulations, options = {}) {
  const started = performance.now();
  const deadline = started + moveMs - Math.min(40, moveMs * 0.05);
  if (game.freeCount <= EXACT_CELLS) {
    const indices = exactMove(game);
    const index = indices[0];
    return { move: { x: index % game.w, y: Math.floor(index / game.w) }, visits: indices.map(index => [index, 1]),
      simulations: 0, reusedVisits: 0, inferences: 0, inferenceMs: options.inferenceMs, exact: true };
  }

  const root = options.root ?? {};
  let inferenceMs = options.inferenceMs ?? 0;
  let inferences = 0;
  async function evaluate(position, node) {
    const before = performance.now();
    const value = await expand(position, node, model);
    const elapsed = performance.now() - before;
    inferenceMs = inferenceMs ? 0.7 * inferenceMs + 0.3 * elapsed : elapsed;
    inferences++;
    return value;
  }
  if (!root.edges) await evaluate(game, root);
  const limit = root.tactical ? Math.max(simulations, options.tacticalSimulations ?? 0) : simulations;
  const reusedVisits = root.visits;
  const priors = rootPriors(root.edges, options.random);
  const temperature = options.temperature ?? 0;
  let completed = 0;
  for (; completed < limit && performance.now() + 1.2 * inferenceMs < deadline; completed++) {
    const position = game.clone();
    const path = [];
    let node = root;
    while (node.edges && !position.full && performance.now() < deadline) {
      const exploration = 1.5 * Math.sqrt(1 + node.visits);
      let best = -Infinity;
      let edge;
      for (let i = 0; i < node.edges.length; i++) {
        const candidate = node.edges[i];
        const q = candidate.visits ? candidate.sum / candidate.visits : 0;
        const prior = node === root ? priors[i] : candidate.prior;
        const score = q + prior * exploration / (1 + candidate.visits);
        if (score > best) {
          best = score;
          edge = candidate;
        }
      }
      if (node === root && completed < Math.min(4, Math.floor(limit / 4))) {
        const urgent = node.edges.filter(candidate => !candidate.visits && candidate.urgency >= 3)
          .sort((a, b) => b.urgency - a.urgency || b.prior - a.prior)[0];
        if (urgent) edge = urgent;
      }
      position.play(edge.index % position.w, Math.floor(edge.index / position.w));
      path.push({ node, edge });
      node = edge.node;
    }
    if (!position.full && performance.now() + 1.2 * inferenceMs >= deadline) break;
    let value = position.full ? Math.sign(position.scoreOf(position.turn) - position.scoreOf(opp(position.turn)))
      : await evaluate(position, node);
    for (let index = path.length - 1; index >= 0; index--) {
      value = -value;
      const { node, edge } = path[index];
      node.visits++;
      edge.visits++;
      edge.sum += value;
    }
    if (options.earlyStop !== false && !temperature && completed + 1 >= 32 && settledRoot(root)) {
      completed++;
      break;
    }
  }
  const selected = chooseByVisits(root.edges, options.random, temperature);
  const visits = root.edges.filter(edge => edge.visits > 0).map(edge => [edge.index, edge.visits]);
  const searchValue = root.visits ? root.edges.reduce((sum, edge) => sum + edge.sum, 0) / root.visits : undefined;
  return {
    move: { x: selected.index % game.w, y: Math.floor(selected.index / game.w) },
    visits: visits.length ? visits : [[selected.index, 1]],
    root: selected.node, simulations: completed, reusedVisits, inferences, inferenceMs, searchValue,
  };
}

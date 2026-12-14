import { tacticalWindowSeeds } from '../bot/index.js';
import { NAME, opp } from '../tests/support/arena-reference.mjs';

const ROOT_WIDTH = 16;

async function expand(game, node, model) {
  const request = { ...game.snapshot(), you: NAME[game.turn] };
  const { scores, value } = await model.evaluate(request, { withValue: true });
  const { tactical } = tacticalWindowSeeds(request);
  const ranked = game.freeCells().map(([x, y]) => y * game.w + x)
    .sort((a, b) => scores[b] - scores[a] || a - b);
  const candidates = [...new Set([...tactical, ...ranked.slice(0, ROOT_WIDTH)])];
  const weights = candidates.map(index => Math.exp(4 * scores[index]));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  node.edges = candidates.map((index, i) => ({
    index, prior: weights[i] / total, visits: 0, sum: 0, node: {},
  }));
  return value;
}

export async function searchResnetMove(game, model, moveMs, simulations) {
  const deadline = performance.now() + moveMs;
  const root = {};
  await expand(game, root, model);
  for (let simulation = 0; simulation < simulations && performance.now() < deadline; simulation++) {
    const position = game.clone();
    const path = [];
    let node = root;
    while (node.edges && !position.full && performance.now() < deadline) {
      const visits = node.edges.reduce((sum, edge) => sum + edge.visits, 1);
      const exploration = Math.sqrt(visits);
      const score = edge => (edge.visits ? edge.sum / edge.visits : 0) +
        1.5 * edge.prior * exploration / (1 + edge.visits);
      const edge = node.edges.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best);
      position.play(edge.index % position.w, Math.floor(edge.index / position.w));
      path.push(edge);
      node = edge.node;
    }
    if (!position.full && performance.now() >= deadline) break;
    let value = position.full ? Math.sign(position.scoreOf(position.turn) - position.scoreOf(opp(position.turn)))
      : await expand(position, node, model);
    for (let index = path.length - 1; index >= 0; index--) {
      value = -value;
      path[index].visits++;
      path[index].sum += value;
    }
  }
  const selected = root.edges.reduce((best, edge) =>
    edge.visits > best.visits || (edge.visits === best.visits && edge.prior > best.prior) ? edge : best);
  const visits = root.edges.filter(edge => edge.visits > 0).map(edge => [edge.index, edge.visits]);
  return {
    move: { x: selected.index % game.w, y: Math.floor(selected.index / game.w) },
    visits: visits.length ? visits : [[selected.index, 1]],
  };
}

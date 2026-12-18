import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';
import { proveForkGain } from './fork-defense.js';

const OURS = 1;
const THEIRS = 2;

// On compact fields, do not concede a verified opening fork merely
// because both sides still have zero captures. Only replace a legal
// baseline when a full recheck of the defense has finished.
export function defendSmallFork(board, width, height, red, root, baseline, until) {
  const size = board.length;
  const initial = materialScore(board);
  if (size > 196 || root.free.length * 3 < size || root.free.length > size - 10
      || Math.abs(initial) > 3 || root.captures[OURS].length || root.captures[THEIRS].length) return -1;

  const threshold = 3;
  const simulate = (p, i, c, zone) => applyMove(p, i, width, height, c, 3 - c, zone, red).board;

  function danger(position, priorities = []) {
    const ours = enclosed(position, width, height, OURS);
    const material = materialScore(position);
    const setup = [];
    for (let i = 0; i < size; i++) {
      if (position[i] !== 0) continue;
      const x = i % width;
      const y = Math.floor(i / width);
      let neighbours = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          neighbours += Number(position[i + dx + dy * width] === THEIRS);
        }
      }
      setup.push({ i, urgency: neighbours + (priorities.includes(i) ? 10 : 0), neighbours });
    }
    setup.sort((a, b) => b.urgency - a.urgency || a.i - b.i);
    for (const { i, neighbours } of setup) {
      if (performance.now() >= until) return null;
      const first = simulate(position, i, THEIRS, ours);
      const lost = material - materialScore(first);
      if (lost >= threshold) return [i];
      // An isolated unchanged placement cannot be on a contour closed
      // by just one additional stone.
      if (!neighbours && first.every((cell, j) => j === i || cell === position[j])) continue;
      const endings = captureMoves(first, width, height, THEIRS, OURS,
        enclosed(first, width, height, OURS), red);
      const viable = endings.slice(0, 7).filter(m => m.count + lost >= threshold)
        .map(m => m.index);
      if (viable.length < 2) continue;
      const need = threshold - lost;
      const proof = proveForkGain(first, THEIRS, viable, simulate, until, need);
      if (proof === null) return null;
      if (proof >= need) return [i, ...viable];
    }
    return [];
  }

  const original = simulate(board, baseline, OURS, root.masks[THEIRS]);
  const threat = danger(original);
  if (!threat?.length) return -1;
  const reserve = reserveMargin(original, width, height);
  for (const alternative of threat) {
    if (performance.now() >= until) break;
    if (alternative === baseline || board[alternative] !== 0) continue;
    const after = simulate(board, alternative, OURS, root.masks[THEIRS]);
    if (after[alternative] !== OURS || materialScore(after) < materialScore(original)
      || reserveMargin(after, width, height) < reserve) continue;
    if (captureMoves(after, width, height, THEIRS, OURS, enclosed(after, width, height, OURS), red).length) continue;
    const equivalent = danger(after, threat);
    if (equivalent !== null && !equivalent.length) return alternative;
  }
  return -1;
}

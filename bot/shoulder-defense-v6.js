import { applyMove, enclosed, captureMoves, materialScore, reserveMargin, forcesCaptureAfterBlock } from './index.js';

const OURS = 1;
const THEIRS = 2;

function vicinity(index, width, height, radius) {
  const x = index % width;
  const y = Math.floor(index / width);
  const out = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height) out.push(index + dx + dy * width);
    }
  }
  return out;
}

// Early wall bends can turn a harmless-looking move into a forced block
// followed by a fork. Look for an actual losing sequence before overriding
// the selected quiet move, rather than preferring a shape on appearance.
export function shoulderDefense(board, width, height, red, last, choice, deadline) {
  if (!last || !Number.isInteger(choice) || board[choice] !== 0 || performance.now() >= deadline) return -1;
  const origin = last[0] + last[1] * width;
  const boundary = vicinity(origin, width, height, 1);
  if (!boundary.includes(choice) || board[origin] !== THEIRS
    || boundary.filter(i => board[i] === THEIRS).length < 2) return -1;
  const play = (p, i, c) => applyMove(p, i, width, height, c, 3 - c, undefined, red).board;
  const captures = (p, side) => captureMoves(p, width, height, side, 3 - side,
    enclosed(p, width, height, 3 - side), red);
  const baseline = materialScore(board);
  const selected = play(board, choice, OURS);
  if (selected[choice] !== OURS || materialScore(selected) !== baseline || captures(selected, THEIRS).length) return -1;
  const minLoss = Math.max(5, Math.floor(Math.sqrt(board.length) / 4));
  const start = boundary.filter(i => !selected[i] && vicinity(i, width, height, 1).some(j => selected[j] === OURS));
  for (const pivot of start) {
    if (performance.now() >= deadline) return -1;
    const pending = play(selected, pivot, THEIRS);
    const threat = captures(pending, THEIRS);
    if (threat.length !== 1 || threat[0].count < minLoss) continue;
    if (!forcesCaptureAfterBlock(pending, threat[0].index, THEIRS, width, height, red, play, deadline, minLoss)) continue;
    const defendedEnds = [pivot, threat[0].index].sort((a,b) => {
      const support = i => vicinity(i, width, height, 1).filter(j => board[j] === OURS).length;
      return support(b)-support(a);
    });
    for (const cut of defendedEnds) {
      const replacement = play(board, cut, OURS);
      if (replacement[cut] !== OURS || materialScore(replacement) < baseline
        || reserveMargin(replacement, width, height) < reserveMargin(selected, width, height)
        || captures(replacement, THEIRS).length) continue;
      const friendly = enclosed(replacement, width, height, OURS);
      const opponents = enclosed(replacement, width, height, THEIRS);
      // Without an immediate capture or unstable old walls, every ordinary
      // hostile placement only adds a wall. A hostile blue entry in red
      // territory just dies; an exceptional red entry is played exactly.
      const settled = replacement.every((v, i) => !v
        || ((v === 1 || v === 3) ? (v === 3) === Boolean(opponents[i]) : (v === 4) === Boolean(friendly[i])));
      let safe = true;
      const shadow = replacement.slice();
      for (let i = 0; i < replacement.length; i++) {
        if (performance.now() >= deadline) return -1;
        if (replacement[i]) continue;
        const neighbours = vicinity(i, width, height, 1);
        const shape = settled && !friendly[i];
        if (shape && !neighbours.some(j => replacement[j] === THEIRS)) continue;
        let next;
        if (shape) { shadow[i] = THEIRS; next = shadow; } else { next = play(replacement, i, THEIRS); }
        const finishes = captureMoves(next, width, height, THEIRS, OURS, shape ? friendly
          : enclosed(next, width, height, OURS), red);
        if (finishes.some(m => materialScore(play(next, m.index, THEIRS)) <= baseline - minLoss)) safe = false;
        shadow[i] = 0;
        if (!safe) break;
      }
      if (safe && performance.now() < deadline) return cut;
    }
  }
  return -1;
}

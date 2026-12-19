import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';
import { forcesLadderLoss } from './ladder-certificate-v6.js';

const OURS = 1;
const THEIRS = 2;

function near(board, width, height, anchors, radius) {
  const result = new Set();
  for (const i of anchors) {
    const x = i % width;
    const y = Math.floor(i / width);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const j = i + dx + dy * width;
        if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && !board[j]) result.add(j);
      }
    }
  }
  return [...result];
}

// A second fork can reuse the same cut with its roles reversed. Do not
// abandon a direct defensive move merely because another one looks quieter:
// require a demonstrated forced loss, a same-reserve alternative and a
// whole-board check for the same two-finish pattern on that alternative.
export function serialDefense(board, width, height, red, setup, ends, deadline) {
  const initial = materialScore(board);
  if (initial < 0 || ends.length !== 2 || performance.now() >= deadline) return -1;
  const play = (p, i, c) => applyMove(p, i, width, height, c, 3 - c, undefined, red).board;
  const floor = initial - 4;
  const base = play(board, setup, OURS);
  const reserve = reserveMargin(base, width, height);
  const critical = [setup, ...ends];
  const support = i => {
    const x = i % width, y = Math.floor(i / width);
    let stones = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        stones += Number(board[i + dx + dy * width] === OURS);
      }
    }
    return stones;
  };
  const supportedEnds = [...ends].sort((a, b) => support(b) - support(a));
  const expired = () => performance.now() >= deadline;
  const enemyCaptures = p => captureMoves(p, width, height, THEIRS, OURS,
    enclosed(p, width, height, OURS), red);
  const verifiedLosingFork = (p, starts) => {
    for (const i of starts) {
      if (expired()) return null;
      if (p[i]) continue;
      const after = play(p, i, THEIRS);
      if (materialScore(after) <= floor) return true;
      const captures = enemyCaptures(after);
      if (captures.length < 2) continue;
      if (forcesLadderLoss(after, width, height, red, captures.map(m => m.index), floor, deadline)) return true;
    }
    return expired() ? null : false;
  };
  const clean = p => !enemyCaptures(p).some(m => materialScore(play(p, m.index, THEIRS)) < initial);
  for (const pivot of near(base, width, height, critical, 1)) {
    if (expired()) return -1;
    const trap = play(base, pivot, THEIRS);
    const starts = near(trap, width, height, critical, 1);
    // Find a local counterexample first, keeping the expensive full proof
    // for the likely trap. With a completed proof every legal reply loses.
    const frontier = near(trap, width, height, [...critical, pivot], 2);
    const replies = new Set(frontier);
    for (let i = 0; i < board.length; i++) if (!trap[i]) replies.add(i);
    let loss = true;
    for (const reply of replies) {
      if (expired()) return -1;
      const position = play(trap, reply, OURS);
      if (verifiedLosingFork(position, starts) !== true) { loss = false; break; }
    }
    if (!loss) continue;
    for (const replacement of supportedEnds) {
      if (expired()) return -1;
      const alternate = play(board, replacement, OURS);
      if (alternate[replacement] !== OURS || materialScore(alternate) < initial
        || reserveMargin(alternate, width, height) < reserve || !clean(alternate)) continue;
      if (verifiedLosingFork(alternate, alternate.keys()) !== false) continue;
      if (alternate[pivot]) return replacement;
      const attempted = play(alternate, pivot, THEIRS);
      if (materialScore(attempted) < initial) continue;
      // The replayed opponent pivot must admit a response preserving both
      // the initial score and the reserve, not just deny the named finish.
      for (const answer of near(attempted, width, height, [...critical, pivot], 2)) {
        if (expired()) return -1;
        const repaired = play(attempted, answer, OURS);
        if (materialScore(repaired) < initial || reserveMargin(repaired, width, height) < reserve
          || !clean(repaired)) continue;
        if (verifiedLosingFork(repaired, repaired.keys()) === false) return replacement;
      }
    }
  }
  return -1;
}

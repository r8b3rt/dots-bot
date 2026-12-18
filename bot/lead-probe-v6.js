import { applyMove, captureMoves, enclosed, materialScore } from './index.js';

// For a settled position a move that cannot take a live defending point
// cannot change either existing wall. Adding an attacking live wall can
// only enlarge its own mask; any newly enclosed enemy live point would be
// in the capture list. A dead entry adds no wall at all.
export function makeLeadProbe(board, width, height, red, ours = enclosed(board, width, height, 1)) {
  const theirs = enclosed(board, width, height, 2);
  const settled = board.every((cell, index) => {
    if (cell === 0) return true;
    if (cell === 1 || cell === 3) return (cell === 3) === Boolean(theirs[index]);
    return (cell === 4) === Boolean(ours[index]);
  });
  const tactical = settled
    ? new Set(captureMoves(board, width, height, 2, 1, ours, red).map(move => move.index))
    : null;
  const baseline = materialScore(board);
  return function probe(index) {
    if (!tactical || tactical.has(index)) {
      const after = applyMove(board, index, width, height, 2, 1, ours, red).board;
      return { after, score: materialScore(after), unchanged: false, defender: enclosed(after, width, height, 1) };
    }
    const after = board.slice();
    after[index] = ours[index] ? 4 : 2;
    return { after, score: baseline + Number(after[index] === 4), unchanged: true, defender: ours };
  };
}

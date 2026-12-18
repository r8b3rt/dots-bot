import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';

// Include sparse bridge moves missed by the regular two-neighbour frontier.
// A candidate only earns a place in the search; it does not reserve a move
// or assume an opponent leaves the threatened closure open.
export function sparseCounterthreat(board, width, height, red, scan, deadline) {
  const size = board.length;
  const footprint = Math.max(4, Math.floor(Math.sqrt(size) / 3));
  if (scan.captures[1].length || scan.captures[2].length
    || Math.abs(materialScore(board)) > 3 || scan.free.length * 4 > size * 3
    || scan.free.length * 4 < size) return -1;

  const candidates = [];
  for (const index of scan.free) {
    if (scan.masks[1][index] || scan.masks[2][index]) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    let allied = 0;
    let enemy = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const cell = board[index + dx + dy * width];
        allied += Number(cell === 1);
        enemy += Number(cell === 2);
      }
    }
    if (allied === 1 && enemy >= 1) candidates.push({ index, enemy });
  }
  candidates.sort((a, b) => b.enemy - a.enemy || a.index - b.index);

  const material = materialScore(board);
  let largest = footprint - 1;
  let best = -1;
  const maxProbes = Math.min(42, Math.max(12, Math.floor(10000 / size)));
  for (const { index } of candidates.slice(0, maxProbes)) {
    if (performance.now() >= deadline) break;
    const after = applyMove(board, index, width, height, 1, 2, scan.masks[2], red).board;
    if (after[index] !== 1 || materialScore(after) !== material) continue;
    const target = enclosed(after, width, height, 2);
    const threat = captureMoves(after, width, height, 1, 2, target, red)[0];
    if (!threat || threat.count <= largest) continue;
    const own = enclosed(after, width, height, 1);
    // Never introduce an immediately available scoring reply in the hope
    // of recovering later. The standard search still sees the block/cut.
    if (captureMoves(after, width, height, 2, 1, own, red).length
      || reserveMargin(after, width, height) < reserveMargin(board, width, height)) continue;
    best = index;
    largest = threat.count;
  }
  return best;
}

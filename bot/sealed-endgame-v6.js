import { enclosed, materialScore } from './index.js';

// No open space: a live placement inside its own already sealed component
// cannot change the outside flood fill. A dead entry does not add a wall.
// Check both facts with the official simulator before reducing the position
// to the two reserve counts; nested or contested territory stays in search.
export function solveSealedEndgame(board, width, height, simulate, deadline) {
  const territory = [null, enclosed(board, width, height, 1), enclosed(board, width, height, 2)];
  const cells = [null, [], []];
  for (let index = 0; index < board.length; index++) {
    if (board[index] !== 0) continue;
    if (territory[1][index] === territory[2][index]) return null;
    cells[territory[1][index] ? 1 : 2].push(index);
  }
  const ours = cells[1].length;
  const theirs = cells[2].length;
  if (!ours && !theirs) return null;
  for (const owner of [1, 2]) {
    const invader = 3 - owner;
    for (const index of cells[owner]) {
      if (performance.now() >= deadline) return null;
      const home = simulate(board, index, owner, territory);
      const entry = simulate(board, index, invader, territory);
      if (home[index] !== owner || entry[index] !== invader + 2) return null;
      for (let i = 0; i < board.length; i++) {
        if (i !== index && (home[i] !== board[i] || entry[i] !== board[i])) return null;
      }
    }
  }
  if (performance.now() >= deadline) return null;

  // Bottom-up minimax for score difference, including the possibility of
  // entering the opposing reserve early instead of spending our own move.
  const stride = theirs + 1;
  const length = (ours + 1) * stride;
  const ownToPlay = new Int16Array(length);
  const enemyToPlay = new Int16Array(length);
  for (let a = 0; a <= ours; a++) {
    for (let b = 0; b <= theirs; b++) {
      if (!a && !b) continue;
      const i = a * stride + b;
      ownToPlay[i] = Math.max(a ? enemyToPlay[i - stride] : -Infinity,
        b ? enemyToPlay[i - 1] - 1 : -Infinity);
      enemyToPlay[i] = Math.min(b ? ownToPlay[i - 1] : Infinity,
        a ? ownToPlay[i - stride] + 1 : Infinity);
    }
  }
  const slot = ours * stride + theirs;
  const homeFirst = ours && enemyToPlay[slot - stride] === ownToPlay[slot];
  const move = homeFirst ? cells[1][0] : cells[2][0];
  return { move, value: materialScore(board) + ownToPlay[slot], solved: true };
}

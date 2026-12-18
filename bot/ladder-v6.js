import { applyMove, captureMoves, enclosed, materialScore } from './index.js';
import { proveForkGain } from './fork-defense.js';

const OURS = 1;
const THEIRS = 2;
const EMPTY = 0;

function near(board, width, height, index) {
  const x = index % width;
  const y = Math.floor(index / width);
  const out = [];
  for (let radius = 1; radius <= 2; ++radius) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius
          || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const adjacent = index + dx + dy * width;
        if (board[adjacent] === EMPTY) out.push(adjacent);
      }
    }
  }
  if (board[index] === EMPTY) out.unshift(index);
  return out;
}

// Prove a localized forcing chain, not a guessed sequence of replies:
// a defender may play anywhere, but every move other than the recorded
// block must still permit a capture of at least the requested material.
export function findForcingLadder(board, width, height, redCode, focus, loss, deadline) {
  const target = materialScore(board) - loss;
  const simulate = (p, index, color) =>
    applyMove(p, index, width, height, color, 3 - color, undefined, redCode).board;

  function visit(position, choices, links) {
    for (const index of choices) {
      if (performance.now() >= deadline) return null;
      const prepared = simulate(position, index, THEIRS);
      const base = materialScore(prepared);
      const defendingZone = enclosed(prepared, width, height, OURS);
      const finishes = [];
      for (const ending of captureMoves(prepared, width, height, THEIRS, OURS, defendingZone, redCode).slice(0, 6)) {
        if (performance.now() >= deadline) return null;
        if (materialScore(simulate(prepared, ending.index, THEIRS)) <= target) finishes.push(ending.index);
      }
      if (finishes.length >= 2) {
        const gain = proveForkGain(prepared, THEIRS, finishes, simulate, deadline, Math.max(1, base - target));
        if (gain === null) return null;
        if (gain > 0) return [index, ...finishes];
      }
      if (finishes.length !== 1 || links === 0) continue;
      const finish = finishes[0];
      const covered = simulate(prepared, finish, OURS);

      // Disprove cheap alternative defenses before exploring another link.
      // The exact proof below covers every legal reply only for a valid path.
      const options = near(prepared, width, height, finish).filter(move => move !== finish);
      let forced = true;
      for (const reply of options) {
        if (performance.now() >= deadline) return null;
        if (materialScore(simulate(simulate(prepared, reply, OURS), finish, THEIRS)) > target) {
          forced = false;
          break;
        }
      }
      if (!forced) continue;
      const continuation = visit(covered, near(covered, width, height, finish), links - 1);
      if (continuation === null) return null;
      if (!continuation.length) continue;
      const tested = new Set(options);
      for (let reply = 0; reply < board.length; reply++) {
        if (performance.now() >= deadline) return null;
        if (reply === finish || prepared[reply] !== EMPTY || tested.has(reply)) continue;
        if (materialScore(simulate(simulate(prepared, reply, OURS), finish, THEIRS)) > target) {
          forced = false;
          break;
        }
      }
      if (forced) return [index, finish, ...continuation];
    }
    return [];
  }
  return visit(board, near(board, width, height, focus), 2);
}

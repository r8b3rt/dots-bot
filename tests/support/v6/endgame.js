function score(board) {
  let difference = 0;
  for (const cell of board) {
    if (cell === 3) difference--;
    if (cell === 4) difference++;
  }
  return difference;
}

/**
 * Итеративное углубление по всем свободным клеткам. Оценка — разница
 * захваченных точек. Равные варианты упорядочены предыдущей итерацией.
 */
export function solveEndgame(board, simulate, deadline, maxFree = 9) {
  const free = Array.from(board.keys()).filter(index => board[index] === 0);
  if (free.length === 0 || free.length > maxFree || performance.now() >= deadline) return null;
  // Cache only immutable positions returned by the rules simulator. Bound the
  // retained board bytes, including for large boards with few empty cells.
  const transitionLimit = Math.min(16384, Math.floor(6 * 1024 * 1024 / board.length));
  let cachedTransitions = 0;
  const table = new Map();
  const transitions = new Map();
  const interrupted = Symbol('deadline');
  let completed = null;

  function search(position, turn, depth, alpha, beta, remaining) {
    if (performance.now() >= deadline) throw interrupted;
    if (depth === 0 || remaining === 0) return { value: score(position), move: null };
    let identity = String(turn);
    for (let start = 0; start < position.length; start += 4096) {
      const chunk = position.subarray
        ? position.subarray(start, start + 4096)
        : position.slice(start, start + 4096);
      identity += String.fromCharCode(...chunk);
    }
    const previous = table.get(identity);
    if (previous?.depth === depth && (previous.bound === 'exact'
      || (previous.bound === 'lower' && previous.value >= beta)
      || (previous.bound === 'upper' && previous.value <= alpha))) return previous;
    const startAlpha = alpha;
    const startBeta = beta;

    const candidates = free.filter(index => position[index] === 0);
    const preferred = candidates.indexOf(previous?.move);
    if (preferred > 0) candidates.unshift(candidates.splice(preferred, 1)[0]);
    let edges = transitions.get(identity);
    if (!edges && cachedTransitions < transitionLimit) {
      edges = new Map();
      transitions.set(identity, edges);
    }
    let value = turn === 1 ? -Infinity : Infinity;
    let move = null;
    for (const index of candidates) {
      let after = edges?.get(index);
      if (!after) {
        after = simulate(position, index, turn);
        if (edges && cachedTransitions < transitionLimit) {
          edges.set(index, after);
          cachedTransitions++;
        }
      }
      const child = search(after, 3 - turn, depth - 1, alpha, beta, remaining - 1).value;
      if (turn === 1 ? child > value : child < value) {
        value = child;
        move = index;
      }
      if (turn === 1) alpha = Math.max(alpha, value);
      else beta = Math.min(beta, value);
      if (alpha >= beta) break;
    }
    const bound = value <= startAlpha ? 'upper' : value >= startBeta ? 'lower' : 'exact';
    const result = { depth, bound, value, move };
    table.set(identity, result);
    return result;
  }

  try {
    for (let depth = 1; depth <= free.length; depth++) {
      const { move, value } = search(board, 1, depth, -Infinity, Infinity, free.length);
      completed = { move, value, depth, solved: depth === free.length };
    }
  } catch (error) {
    if (error !== interrupted) throw error;
  }
  return completed;
}

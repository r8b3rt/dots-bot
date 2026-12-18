import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';

// Unsettled custom inputs must use the original search.
const isSettled = (board, ours, theirs) => board.every((cell, i) => {
  if (cell === 0) return true;
  if (cell === 1 || cell === 3) return (cell === 3) === Boolean(theirs[i]);
  return (cell === 4) === Boolean(ours[i]);
});

const OURS = 1;
const THEIRS = 2;

/**
 * An opposing extension can leave two distant gaps with interchangeable
 * closures. Look at connected frontier cells anywhere on the board, then
 * prove the detected loss against every legal defense.
 */
export function contourGuard(board, width, height, red, root, deadline) {
  const minimum = materialScore(board);
  const own = root.masks[OURS];
  const enemy = root.masks[THEIRS];
  const free = root.free.filter(i => !own[i] && !enemy[i]);
  if (free.length < 5 || free.length > 44 || minimum < 8 || !isSettled(board, own, enemy)) return -1;

  const neighbors = i => {
    const x = i % width, y = Math.floor(i / width);
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((dx || dy) && x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height
        && board[i + dy * width + dx] === THEIRS) count++;
    }
    return count;
  };
  const border = free.map(index => ({ index, degree: neighbors(index) }))
    .filter(x => x.degree >= 2).sort((a,b) => b.degree - a.degree).map(x => x.index);
  if (border.length < 5 || border.length > 31) return -1;

  const play = (p, i, color) => applyMove(p, i, width, height, color, 3 - color, undefined, red).board;
  const closures = (p, ownMask) => captureMoves(p, width, height, THEIRS, OURS, ownMask, red)
    .filter(({count}) => count >= minimum);
  function forces(extended, endings) {
    if (endings.length < 2) return false;
    const theirTerritory = enclosed(extended, width, height, THEIRS);
    const settled = isSettled(extended, enclosed(extended,width,height,OURS), theirTerritory);
    const tactical = new Set(captureMoves(extended, width, height, OURS, THEIRS, theirTerritory, red)
      .map(move => move.index));
    for (const response of root.free) {
      if (extended[response]) continue;
      if (performance.now() >= deadline) return false;
      const quiet = settled && !tactical.has(response);
      const after = quiet ? extended.slice() : play(extended,response,OURS);
      if (quiet) after[response] = theirTerritory[response] ? 3 : OURS;
      // A quiet reply leaves every existing enemy wall in place. If the
      // finish is outside the enlarged friendly enclosure, every victim
      // from its exact pre-reply simulation remains enclosed.
      const friendly = quiet ? enclosed(after,width,height,OURS) : null;
      if (!endings.some(index => index !== response && !after[index]
        && ((quiet && !friendly[index]) || materialScore(play(after,index,THEIRS)) <= 0))) return false;
    }
    return true;
  }
  const virtual = board.slice();
  const risk = new Map(border.map(i => [i, new Map()]));
  const add = (a,b,c) => {
    if (!risk.has(a)) return;
    let group = risk.get(a).get(b);
    if (!group) risk.get(a).set(b, group = new Set());
    group.add(c);
  };
  for (let a = 0; a < border.length; a++) {
    virtual[border[a]] = THEIRS;
    for (let b = a + 1; b < border.length; b++) {
      if (performance.now() >= deadline) return -1;
      virtual[border[b]] = THEIRS;
      for (const {index:c} of closures(virtual, own)) {
        const i = border[a], j = border[b];
        add(i,j,c); add(i,c,j); add(j,i,c); add(j,c,i); add(c,i,j); add(c,j,i);
      }
      virtual[border[b]] = 0;
    }
    virtual[border[a]] = 0;
  }
  // With two defensive turns available, a single pair of ends is not
  // enough. Require a second-player fork even after any one block.
  const fronts = [];
  for (const [setup, rows] of risk) {
    const hot = [...rows].filter(([, ends]) => ends.size >= 2);
    if (hot.length < 2) continue;
    const gaps = new Set(hot.flatMap(([p,ends]) => [p,...ends]));
    if ([...gaps].every(block => hot.some(([p,ends]) =>
      p !== block && ends.size - Number(ends.has(block)) >= 2))) {
      fronts.push({setup,hot,weight:hot.length});
    }
  }
  fronts.sort((a,b) => b.weight - a.weight);
  for (const {setup,hot} of fronts) {
    if (performance.now() >= deadline) break;
    const alternate = play(board, setup, OURS);
    if (alternate[setup] !== OURS || materialScore(alternate) < minimum
      || reserveMargin(alternate, width, height) < reserveMargin(board, width, height)) continue;
    // Do not block one contour at the cost of a new immediate capture or
    // an already detected independent forcing contour.
    if (captureMoves(alternate, width, height, THEIRS, OURS, enclosed(alternate,width,height,OURS), red).length
      || fronts.some(other => other.setup !== setup && other.hot.some(([i,ends]) =>
        i !== setup && ends.size - Number(ends.has(setup)) >= 2))) continue;
    const attacked = play(board, setup, THEIRS);
    if (attacked[setup] !== THEIRS) continue;
    let forced = true;
    for (const response of root.free) {
      if (response === setup) continue;
      if (performance.now() >= deadline) return -1;
      const defended = play(attacked, response, OURS);
      let refuted = true;
      for (const [i,ends] of hot) {
        if (defended[i]) continue;
        const extended = play(defended, i, THEIRS);
        const score = materialScore(extended);
        if (score <= 0) { refuted = false; break; }
        const legal = [...ends].filter(index => !extended[index]
          && materialScore(play(extended,index,THEIRS)) <= 0);
        if (forces(extended,legal)) { refuted = false; break; }
      }
      if (refuted) { forced = false; break; }
    }
    if (!forced) continue;
    // The blocking stone must not allow a different two-step forced loss.
    // Unknown or timed-out branches reject the candidate.
    let safe = true;
    for (const i of root.free) {
      if (alternate[i]) continue;
      if (performance.now() >= deadline) return -1;
      const p = play(alternate,i,THEIRS);
      const score = materialScore(p);
      if (score <= 0) { safe = false; break; }
      const ends = captureMoves(p,width,height,THEIRS,OURS,enclosed(p,width,height,OURS),red)
        .map(move => move.index).filter(j => materialScore(play(p,j,THEIRS)) <= 0);
      if (forces(p,ends)) { safe = false; break; }
    }
    if (safe && performance.now() < deadline) return setup;
  }
  return -1;
}

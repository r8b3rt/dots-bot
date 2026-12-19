import { applyMove, enclosed, captureMoves, scanTopologies, materialScore } from './index.js';

const EMPTY = 0;
const OURS = 1;
const THEIRS = 2;

export function scanField(board, width, height, redCode) {
  // Keep the established red search cost and move ordering at the same
  // deadline; blue can reuse the equivalent shared topology pass.
  const { masks, captures } = redCode === OURS
    ? scanSeparated(board, width, height, redCode)
    : scanTopologies(board, width, height, redCode);
  const free = [];
  for (let i = 0; i < board.length; i++) {
    if (board[i] === EMPTY) free.push(i);
  }
  return { masks, captures, free };
}

function exclusive(mask, color, index) {
  return mask[color][index] && !mask[3 - color][index];
}

function scanSeparated(board, width, height, redCode) {
  const masks = [null, enclosed(board, width, height, OURS), enclosed(board, width, height, THEIRS)];
  const captures = [null];
  for (const color of [OURS, THEIRS]) {
    captures[color] = captureMoves(board, width, height, color, 3 - color, masks[3 - color], redCode);
  }
  return { masks, captures };
}

// An exclusive empty cell that cannot capture an opposing wall on placement
// has a predictable immediate result. Test representative quiet placements
// and every tactical entry. A complete audit can simulate every cell.
export function analyzeReserve(board, width, height, redCode, scan, check = () => {}, exhaustive = false) {
  const { masks, captures, free } = scan;
  const baseline = materialScore(board);
  const result = [null];
  const tactical = captures.map(list => list && new Set(list.map(move => move.index)));

  for (const color of [OURS, THEIRS]) {
    const enemy = 3 - color;
    const sign = color === OURS ? 1 : -1;
    const safe = [];
    const invasions = [];
    const unstable = [];
    let quietResult;
    for (const index of free) {
      if (!exclusive(masks, color, index)) continue;
      check();
      const quiet = !tactical[color].has(index) && !tactical[enemy].has(index);
      let outcome = quiet && !exhaustive ? quietResult : undefined;
      if (!outcome) {
        const ours = applyMove(board, index, width, height, color, enemy, masks[enemy], redCode).board;
        const theirs = applyMove(board, index, width, height, enemy, color, masks[color], redCode).board;
        outcome = {
          survives: ours[index] === color && sign * (materialScore(ours) - baseline) >= 0,
          invasion: theirs[index] === enemy || sign * (materialScore(theirs) - baseline) < 1,
        };
        if (quiet && !exhaustive) quietResult = outcome;
      }
      if (outcome.invasion) invasions.push(index);
      else if (outcome.survives) safe.push(index);
      else unstable.push(index);
    }

    // Measure the joint loss of reserve across all zones under one actual
    // opposing move. Shared cuts cannot be counted as independent reserves.
    let retained = safe.length;
    const cuts = [];
    if (safe.length) {
      const probes = exhaustive ? free : [...new Set([...tactical[enemy], ...invasions])];
      for (const reply of probes) {
        check();
        const next = applyMove(board, reply, width, height, enemy, color, masks[color], redCode).board;
        const after = [null, enclosed(next, width, height, OURS), enclosed(next, width, height, THEIRS)];
        const remaining = safe.reduce((sum, i) => sum + Number(next[i] === EMPTY && exclusive(after, color, i)), 0);
        const lost = safe.length - remaining;
        // A deliberate sacrifice can still be dangerous if it destroys
        // more reserve than the resulting capture is worth.
        const compensation = Math.max(0, sign * (materialScore(next) - baseline));
        if (lost > compensation * 2) {
          retained = Math.min(retained, remaining);
          cuts.push({ index: reply, lost });
        }
      }
    }
    result[color] = { safe, invasions, unstable, retained, cuts };
  }
  // A cuttable reserve cell is still an unplayed cell. Treat it as
  // contested rather than erasing it, which can flip the endgame tempo.
  const neutral = free.length - result[OURS].retained - result[THEIRS].retained;
  return { sides: result, neutral };
}

// Estimate the forced placements after open space runs out. Each cell is
// consumed once; odd open-space parity determines who moves next.
export function waitingBalance(profile, turn) {
  const ours = profile.sides[OURS].retained;
  const theirs = profile.sides[THEIRS].retained;
  const next = profile.neutral % 2 ? 3 - turn : turn;
  const extra = Math.abs(ours - theirs);
  if (!extra) return 0;
  // After both sides exhaust the shared number of safe turns, an entry
  // into the larger reserve alternates with its owner's safe move.
  const smallerStarts = next === (ours < theirs ? OURS : THEIRS);
  const forced = Math.floor((extra + Number(smallerStarts)) / 2);
  return forced === 0 ? 0 : (ours > theirs ? forced : -forced);
}

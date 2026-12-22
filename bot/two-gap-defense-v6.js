import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';

const OURS = 1, THEIRS = 2;

// A wall with two missing stones can grow into a ladder in which every direct
// block adds another victim. Measure the strongest potential closure after
// every hostile preparation, not just preparations near the last move.
export function twoGapRisk(board, width, height, redCode, deadline, threshold = 5) {
  const own = enclosed(board, width, height, OURS);
  const alarms = [];
  for (let i = 0; i < board.length; i++) {
    if (performance.now() >= deadline) return null;
    if (board[i] !== 0) continue;
    const after = applyMove(board, i, width, height, THEIRS, OURS, own, redCode).board;
    if (after[i] !== THEIRS) continue;
    const zone = enclosed(after, width, height, OURS);
    const endings = captureMoves(after, width, height, THEIRS, OURS, zone, redCode);
    if ((endings[0]?.count ?? 0) < threshold) continue;
    const danger = endings.filter(m => m.count >= threshold).map(m => ({ index: m.index, count: m.count }));
    alarms.push({ index: i, count: danger[0].count, endings: danger });
  }
  if (performance.now() >= deadline) return null;
  alarms.sort((a,b) => b.count-a.count || a.index-b.index);
  const peak = alarms[0]?.count ?? 0;
  const pairs = new Map();
  for (const alarm of alarms) for (const end of alarm.endings) {
    const key = [alarm.index, end.index].sort((a,b)=>a-b).join(':');
    pairs.set(key, Math.max(pairs.get(key) ?? 0, end.count));
  }
  return { peak, burden: [...pairs.values()].reduce((a,b)=>a+b,0), alarms };
}

// Change a quiet move only for a substantial, completely compared decrease
// in wall exposure, without sacrificing points, the existing capture option
// or any exclusive waiting cell. An unfinished comparison is not evidence.
export function preemptTwoGapWall(board, width, height, redCode, choice, root, deadline) {
  if (!Number.isInteger(choice) || board[choice] || performance.now() >= deadline
      || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const play = i => applyMove(board, i, width, height, OURS, THEIRS, root.masks[THEIRS], redCode).board;
  const selected = play(choice);
  const material = materialScore(selected);
  if (selected[choice] !== OURS || material !== materialScore(board)) return -1;
  const own = enclosed(selected,width,height,OURS), foe = enclosed(selected,width,height,THEIRS);
  if (captureMoves(selected,width,height,THEIRS,OURS,own,redCode).length) return -1;
  const risk = twoGapRisk(selected,width,height,redCode,deadline);
  if (!risk || risk.peak < Math.max(8,Math.ceil(Math.sqrt(board.length)/3))) return -1;
  const reserve = reserveMargin(selected,width,height);
  const attack = captureMoves(selected,width,height,OURS,THEIRS,foe,redCode)[0]?.count ?? 0;
  const candidates = new Set();
  for (const {index,endings} of risk.alarms.slice(0,4)) {
    candidates.add(index);
    for (const end of endings.slice(0,3)) candidates.add(end.index);
  }
  let best = -1, bestRisk = risk;
  for (const i of candidates) {
    if (performance.now() >= deadline) break;
    if (i === choice || board[i] !== 0) continue;
    const result = play(i);
    if (result[i] !== OURS || materialScore(result) < material || reserveMargin(result,width,height) < reserve) continue;
    const ours = enclosed(result,width,height,OURS), theirs = enclosed(result,width,height,THEIRS);
    if (own.some((v,j)=>v && !foe[j] && !selected[j] && (!ours[j] || theirs[j]))
      || captureMoves(result,width,height,THEIRS,OURS,ours,redCode).length
      || (captureMoves(result,width,height,OURS,THEIRS,theirs,redCode)[0]?.count ?? 0) < attack) continue;
    const next = twoGapRisk(result,width,height,redCode,deadline);
    if (!next) break;
    if (next.peak > risk.peak - 2 || next.burden > risk.burden) continue;
    if (next.peak < bestRisk.peak || (next.peak === bestRisk.peak && next.burden < bestRisk.burden)) {
      best = i; bestRisk = next;
      if (!next.peak) break;
    }
  }
  return best;
}

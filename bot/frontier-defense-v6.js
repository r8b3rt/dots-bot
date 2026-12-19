import { applyMove, captureMoves, enclosed, materialScore, reserveMargin, holdsAfterBlock } from './index.js';
import { proveForkGain } from './fork-defense.js';

const OURS = 1, THEIRS = 2;

function around(index, width, height, radius) {
  const x = index % width, y = Math.floor(index / width);
  const out = [];
  for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
    for (let nx = Math.max(0, x - radius); nx <= Math.min(width - 1, x + radius); nx++) {
      out.push(nx + ny * width);
    }
  }
  return out;
}

// A winning reserve is little help if the opponent closes around our live
// chain first. Only override a quiet move on a proven forcing sequence.
export function frontierDefense(board, width, height, red, last, choice, scan, deadline, { early = false } = {}) {
  if (!last || !Number.isInteger(choice) || board[choice] !== 0 || performance.now() >= deadline) return -1;
  const [x,y] = last;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) return -1;
  const origin = x + y * width;
  if (board[origin] !== THEIRS || scan.captures[OURS].length || scan.captures[THEIRS].length) return -1;
  const local = around(origin,width,height,1);
  if (local.includes(choice)) return -1; // the shoulder check covers close bends
  const play = (p,i,c) => applyMove(p,i,width,height,c,3-c,undefined,red).board;
  const initial = materialScore(board);
  const after = play(board,choice,OURS);
  if (materialScore(after) !== initial || after[choice] !== OURS) return -1;
  if (early && (initial < -4 || initial > 2
    || local.filter(i => after[i] === THEIRS).length < 2)) return -1;
  const ours = enclosed(after,width,height,OURS);
  if (captureMoves(after,width,height,THEIRS,OURS,ours,red).length) return -1;
  const severe = Math.max(6, Math.floor(Math.sqrt(board.length) / 4));
  // A quiet move can also turn a narrow blue lead into a forced deficit.
  // Lower the proof threshold only in that case, not for red or a big lead.
  const fragileLead = red === THEIRS && initial > 0 && initial <= 2;
  const minLoss = early ? 4 : fragileLead ? initial + 1 : severe;
  const theirZone = early ? enclosed(after,width,height,THEIRS) : null;
  if (early && captureMoves(after,width,height,OURS,THEIRS,theirZone,red).length) return -1;
  for (const pivot of early ? local : around(origin,width,height,2)) {
    if (performance.now() >= deadline) return -1;
    if (after[pivot] || ours[pivot] || !around(pivot,width,height,1).some(i=>after[i] === THEIRS)) continue;
    const prep=play(after,pivot,THEIRS);
    if (prep[pivot] !== THEIRS || materialScore(prep) !== initial) continue;
    const endings=captureMoves(prep,width,height,THEIRS,OURS,enclosed(prep,width,height,OURS),red)
      .filter(c=>c.count >= minLoss).slice(0,5).map(c=>c.index);
    if (endings.length < 2) continue;
    const profit=proveForkGain(prep,THEIRS,endings,play,deadline,minLoss);
    if (profit === null) return -1;
    if (profit !== minLoss) continue;
    // The setup square is the only replacement considered here. It must
    // preserve material and reserve and give us an answer to every reply.
    const save=play(board,pivot,OURS);
    if (save[pivot] !== OURS || materialScore(save) < initial
      || reserveMargin(save,width,height) < reserveMargin(after,width,height)) continue;
    const friendly=enclosed(save,width,height,OURS);
    if (captureMoves(save,width,height,THEIRS,OURS,friendly,red).length) continue;
    if (early) {
      const theirSaveZone = enclosed(save,width,height,THEIRS);
      // A quiet fix must keep each existing exclusive reserve cell, not merely
      // trade away our waiting moves for a smaller enemy pool.
      if (after.some((v,i) => !v && ours[i] && !theirZone[i]
        && (save[i] || !friendly[i] || theirSaveZone[i]))) continue;
    }
    if (holdsAfterBlock(save,width,height,red,(early || fragileLead) ? initial : initial-1,deadline)) return pivot;
  }
  return -1;
}

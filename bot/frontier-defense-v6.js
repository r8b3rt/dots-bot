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
export function frontierDefense(board, width, height, red, last, choice, scan, deadline) {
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
  const ours = enclosed(after,width,height,OURS);
  if (captureMoves(after,width,height,THEIRS,OURS,ours,red).length) return -1;
  const severe = Math.max(6, Math.floor(Math.sqrt(board.length) / 4));
  // A quiet move can also turn a narrow blue lead into a forced deficit.
  // Lower the proof threshold only in that case, not for red or a big lead.
  const fragileLead = red === THEIRS && initial > 0 && initial <= 2;
  const minLoss = fragileLead ? initial + 1 : severe;
  for (const pivot of around(origin,width,height,2)) {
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
    if (holdsAfterBlock(save,width,height,red,fragileLead ? initial : initial-1,deadline)) return pivot;
  }
  return -1;
}

// A fork can trade off a large enclosure against a small one. Filtering out
// the small branch makes that position look defensible. Only intervene if
// the current move necessarily loses material and the cut keeps every pool.
export function splitCaptureDefense(board,width,height,red,last,choice,root,deadline) {
  if (!last || !Number.isInteger(choice) || board[choice] || performance.now() >= deadline
    || materialScore(board) !== 0 || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const origin=last[0]+last[1]*width;
  if (board[origin] !== THEIRS || around(origin,width,height,2).includes(choice)) return -1;
  const play=(p,i,c)=>applyMove(p,i,width,height,c,3-c,undefined,red).board;
  const selected=play(board,choice,OURS);
  if (selected[choice] !== OURS || materialScore(selected) !== 0) return -1;
  const selectedPool=enclosed(selected,width,height,OURS);
  if (captureMoves(selected,width,height,THEIRS,OURS,selectedPool,red).length) return -1;
  const large=Math.max(4,Math.floor(Math.sqrt(board.length)/5));
  for (const pivot of around(origin,width,height,4)) {
    if (performance.now() >= deadline) return -1;
    const near=around(pivot,width,height,1);
    if (selected[pivot] || selectedPool[pivot] || !near.some(i=>selected[i]===OURS)
      || !near.some(i=>selected[i]===THEIRS)) continue;
    const prep=play(selected,pivot,THEIRS);
    if (prep[pivot] !== THEIRS || materialScore(prep) !== 0) continue;
    const ends=captureMoves(prep,width,height,THEIRS,OURS,enclosed(prep,width,height,OURS),red)
      .sort((a,b)=>b.count-a.count).slice(0,5);
    if (ends.length < 2 || ends[0].count < large || ends[1].count !== 1) continue;
    const loss=proveForkGain(prep,THEIRS,ends.map(c=>c.index),play,deadline,1);
    if (loss === null) return -1;
    if (loss !== 1) continue;
    const saved=play(board,pivot,OURS);
    if (saved[pivot] !== OURS || materialScore(saved) !== 0
      || reserveMargin(saved,width,height) < reserveMargin(selected,width,height)) continue;
    const own=enclosed(saved,width,height,OURS), enemy=enclosed(saved,width,height,THEIRS);
    const selectedEnemy=enclosed(selected,width,height,THEIRS);
    if (selectedPool.some((v,i)=>v && !selectedEnemy[i] && !selected[i] && (!own[i] || enemy[i]))) continue;
    if (captureMoves(saved,width,height,THEIRS,OURS,own,red).length) continue;
    // The local fight can already force one loss regardless of the choice.
    // Keep the proven one-point floor and reject alternative large forks.
    let otherLarge=false;
    for (let reply=0; reply<saved.length; reply++) {
      if (performance.now() >= deadline) return -1;
      if (saved[reply] || own[reply]) continue;
      const neighbours=around(reply,width,height,1);
      if (!neighbours.some(i=>saved[i]===THEIRS)) continue;
      const response=play(saved,reply,THEIRS);
      const exits=captureMoves(response,width,height,THEIRS,OURS,enclosed(response,width,height,OURS),red)
        .sort((a,b)=>b.count-a.count).slice(0,5);
      if (exits.length < 2 || exits[0].count < large) continue;
      const other=proveForkGain(response,THEIRS,exits.map(c=>c.index),play,deadline,1);
      if (other === null) return -1;
      if (other > 0) { otherLarge=true; break; }
    }
    if (!otherLarge && holdsAfterBlock(saved,width,height,red,-1,deadline)) return pivot;
  }
  return -1;
}

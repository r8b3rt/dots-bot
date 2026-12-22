import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';

import { twoGapRisk } from './two-gap-defense-v6.js';

const OURS = 1, THEIRS = 2;
const conceded = board => board.reduce((n, cell) => n + Number(cell === 3), 0);
const ownScore = board => board.reduce((n, cell) => n + Number(cell === 4), 0);
const play = (board, index, color, w, h, red) =>
  applyMove(board, index, w, h, color, 3-color, undefined, red).board;
const hostileCaptures = (board,w,h,red) =>
  captureMoves(board,w,h,THEIRS,OURS,enclosed(board,w,h,OURS),red);
function retainsReserve(root, board, result, choice, w, h) {
  const ours=enclosed(result,w,h,OURS), theirs=enclosed(result,w,h,THEIRS);
  return !root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==choice&&(!ours[j]||theirs[j]));
}

// The opponent's score is independent of net material. Never choose a
// profitable exchange over a safe, legal block merely because the exchange
// has a better net score. Preserve established exclusive waiting cells.
export function immediateZeroDefense(board,w,h,red,root,deadline) {
  if (!root.captures[THEIRS].length) return -1;
  const before=conceded(board), material=materialScore(board);
  let best=-1, bestScore=-Infinity, bestReserve=-Infinity;
  const candidates=new Set([...root.captures[OURS],...root.captures[THEIRS]].map(m=>m.index));
  for (const i of candidates) {
    if (performance.now()>=deadline) return -1;
    if (board[i]) continue;
    const after=play(board,i,OURS,w,h,red);
    if (after[i]!==OURS || conceded(after)>before || materialScore(after)<material ||
      hostileCaptures(after,w,h,red).length || !retainsReserve(root,board,after,i,w,h)) continue;
    const score=ownScore(after), reserve=reserveMargin(after,w,h);
    if (score>bestScore || (score===bestScore && reserve>bestReserve)) {
      best=i;bestScore=score;bestReserve=reserve;
    }
  }
  return best;
}

// Prove that every legal defense leaves at least one actual concession,
// even when a counter-capture would hide it in the net material score.
export function provesConcessionFork(board,ends,w,h,red,baseline,deadline) {
  if (ends.length<2) return false;
  const options=ends.map(m=>m.index);
  const responses=new Set([...options,...board.keys()]);
  for (const i of responses) {
    if (board[i]) continue;
    if (performance.now()>=deadline) return null;
    const defended=play(board,i,OURS,w,h,red);
    if(conceded(defended)>baseline) continue;
    let forced=false;
    for(const j of options) {
      if(defended[j]) continue;
      if(performance.now()>=deadline) return null;
      if(conceded(play(defended,j,THEIRS,w,h,red))>baseline) {forced=true;break;}
    }
    if(!forced) return false;
  }
  return true;
}

function nearby(index,w,h,r) {
  const out=[], x=index%w,y=Math.floor(index/w);
  for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++)
    if(x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h)out.push(index+dx+dy*w);
  return out;
}

// Early, symmetric defense against a genuine one-point (or larger) fork.
// Only replace an otherwise quiet move when we prove the concession,
// retain all completed reserve and current attack opportunities, and the
// replacement is immediately safe. No changes on incomplete proof.
export function preemptConcessionFork(board,w,h,red,last,choice,root,deadline) {
  if(!last||board[choice]||root.captures[THEIRS].length||root.captures[OURS].length||materialScore(board)<0) return -1;
  const baseline=conceded(board),selected=play(board,choice,OURS,w,h,red);
  if(selected[choice]!==OURS||conceded(selected)>baseline||materialScore(selected)!==materialScore(board)||
    hostileCaptures(selected,w,h,red).length) return -1;
  const ours=enclosed(selected,w,h,OURS),their=enclosed(selected,w,h,THEIRS);
  const reserve=reserveMargin(selected,w,h);
  const attack=captureMoves(selected,w,h,OURS,THEIRS,their,red)[0]?.count??0;
  const pivots=new Set([...nearby(choice,w,h,3),...nearby(last[0]+last[1]*w,w,h,4)]);
  const threats=[];
  for(const pivot of pivots) {
    if(performance.now()>=deadline)return -1;
    if(selected[pivot]||ours[pivot]||!nearby(pivot,w,h,1).some(i=>selected[i]===THEIRS))continue;
    const prep=play(selected,pivot,THEIRS,w,h,red);
    if(prep[pivot]!==THEIRS||conceded(prep)>baseline) continue;
    const ends=hostileCaptures(prep,w,h,red);
    if(ends.length<2)continue;
    threats.push({pivot,prep,ends});
  }
  threats.sort((a,b)=>b.ends[0].count-a.ends[0].count||b.ends.length-a.ends.length);
  for(const {pivot,prep,ends} of threats){
    if(performance.now()>=deadline)return -1;
    const save=play(board,pivot,OURS,w,h,red);
    if(save[pivot]!==OURS||conceded(save)>baseline||materialScore(save)<materialScore(selected)||
      reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,pivot,w,h)||
      hostileCaptures(save,w,h,red).length||
      (captureMoves(save,w,h,OURS,THEIRS,enclosed(save,w,h,THEIRS),red)[0]?.count??0)<attack)continue;
    if(!provesConcessionFork(prep,ends,w,h,red,baseline,deadline))continue;
    // Do not exchange the proven fork for a second known fork.
    let safe=true;
    for(const {pivot:other} of threats){
      if(performance.now()>=deadline)return -1;
      if(save[other])continue;
      const p=play(save,other,THEIRS,w,h,red);
      const e=hostileCaptures(p,w,h,red);
      const proof=conceded(p)>baseline||provesConcessionFork(p,e,w,h,red,baseline,deadline);
      if(proof===null)return -1;
      if(proof){safe=false;break;}
    }
    if(safe) {
      // A local one-point fork must not distract us from a larger wall.
      // Compare both full-board geometric exposure maps before replacing.
      const prior=twoGapRisk(selected,w,h,red,deadline,1);
      const next=prior&&twoGapRisk(save,w,h,red,deadline,1);
      if(!prior||!next)return -1;
      if(next.peak<=prior.peak&&next.burden<=prior.burden)return pivot;
    }
  }
  return -1;
}

// Prevent the first gap in a growing wall, before a forced block creates
// the second. Compare the entire frontier, not the last move only. This
// is deliberately stricter than a general positional evaluation: keep
// all established pools and material, and never abandon a strong attack.
export function preemptQuietGap(board,w,h,red,choice,root,deadline) {
  if(!Number.isInteger(choice)||board[choice]||materialScore(board)<0||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const baseline=conceded(board),selected=play(board,choice,OURS,w,h,red);
  const own=enclosed(selected,w,h,OURS), foe=enclosed(selected,w,h,THEIRS);
  if(selected[choice]!==OURS||conceded(selected)>baseline||
    materialScore(selected)!==materialScore(board)||hostileCaptures(selected,w,h,red).length)return -1;
  const attacks=captureMoves(selected,w,h,OURS,THEIRS,foe,red);
  const attack=attacks[0]?.count??0;
  if(attack>1||attacks.length>1)return -1;
  const reserve=reserveMargin(selected,w,h),risk=twoGapRisk(selected,w,h,red,deadline,1);
  if(!risk||!risk.peak)return -1;
  const options=new Set();
  for(const a of risk.alarms.slice(0,6)){
    options.add(a.index);
    for(const e of a.endings.slice(0,4))options.add(e.index);
  }
  let best=-1,bestPeak=risk.peak,bestBurden=risk.burden;
  for(const i of options){
    if(performance.now()>=deadline)break;
    if(i===choice||board[i])continue;
    const save=play(board,i,OURS,w,h,red),ours=enclosed(save,w,h,OURS),their=enclosed(save,w,h,THEIRS);
    if(save[i]!==OURS||conceded(save)>baseline||materialScore(save)<materialScore(selected)||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const lostReserve=Math.max(0,reserve-reserveMargin(save,w,h));
    const lostNew=own.reduce((n,v,j)=>n+Number(v&&!foe[j]&&!selected[j]&&j!==i&&(!ours[j]||their[j])),0);
    const cost=Math.max(lostReserve,lostNew);
    const nextAttack=captureMoves(save,w,h,OURS,THEIRS,their,red)[0]?.count??0;
    const attackCost=Math.max(0,attack-nextAttack);
    if(cost>1||(cost&&risk.peak<3)||(cost&&attackCost))continue;
    const next=twoGapRisk(save,w,h,red,deadline,1);
    if(!next)break;
    if(next.peak===0) return i;  // completed whole-board proof of no two-gap closure
    // A remaining wall is acceptable only when a genuine forced fork is
    // removed, exposure falls substantially, and no attack or reserve is lost.
    if(cost||attackCost||next.peak>=risk.peak||next.burden*4>risk.burden*3)continue;
    const alarm=risk.alarms.find(a=>a.index===i&&a.endings.length>=2);
    if(!alarm)continue;
    const prep=play(selected,i,THEIRS,w,h,red);
    if(!provesConcessionFork(prep,alarm.endings,w,h,red,baseline,deadline))continue;
    if(next.peak<bestPeak||(next.peak===bestPeak&&next.burden<bestBurden)){
      best=i;bestPeak=next.peak;bestBurden=next.burden;
    }
  }
  return best;
}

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

// Preserve the early development of secure pools, but do not chase every
// geometrically possible one-point closure in the middle game. Arena
// controls showed that broad quiet-gap prophylaxis reduced attack badly.
// Use it only in the genuinely sparse opening, or for a substantial
// isolated wall while already ahead. The deeper existing guards still
// handle demonstrated forks and ladders in other positions.
export function preemptQuietGap(board,w,h,red,choice,root,deadline) {
  if(!Number.isInteger(choice)||board[choice]||materialScore(board)<0||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const occupied=board.length-root.free.length, scale=Math.sqrt(board.length);
  const sparse=occupied<=Math.ceil(scale);
  const mature=occupied*3>=board.length&&materialScore(board)>=Math.max(4,Math.floor(scale*0.4));
  if(!sparse&&!mature)return -1;
  const baseline=conceded(board),selected=play(board,choice,OURS,w,h,red);
  const own=enclosed(selected,w,h,OURS), foe=enclosed(selected,w,h,THEIRS);
  if(selected[choice]!==OURS||conceded(selected)>baseline||
    materialScore(selected)!==materialScore(board)||hostileCaptures(selected,w,h,red).length)return -1;
  const attacks=captureMoves(selected,w,h,OURS,THEIRS,foe,red);
  const attack=attacks[0]?.count??0;
  if(attack>1||attacks.length>1)return -1;
  const reserve=reserveMargin(selected,w,h);
  if(sparse&&reserve>Math.max(1,Math.floor(scale/8)))return -1;
  const risk=twoGapRisk(selected,w,h,red,deadline,1);
  if(!risk||!risk.peak)return -1;
  if(sparse&&(risk.peak!==1||risk.burden!==1))return -1;
  const secureLead=mature&&occupied*2>=board.length&&materialScore(board)>=scale&&reserve>=Math.floor(scale/2)&&!attack&&risk.peak<=2&&risk.burden<=2;
  const lateNewGap=mature&&occupied*2>=board.length&&materialScore(board)>=scale/2&&reserve>=Math.floor(scale/2)&&!attack&&risk.peak===1&&risk.burden===1&&twoGapRisk(board,w,h,red,deadline,1)?.peak===0;
  if(mature&&risk.peak<3&&!secureLead&&!lateNewGap)return -1;
  // Before trying geometric cuts, prioritize an actual fork when the other
  // remaining wall has only one pair of gaps and can still be blocked.
  if(mature&&occupied*2>=board.length&&!attack&&risk.peak>=5) {
    for(const a of risk.alarms.filter(x=>x.endings.length>=2)) {
      if(performance.now()>=deadline)break;
      const save=play(board,a.index,OURS,w,h,red);
      if(save[a.index]!==OURS||conceded(save)>baseline||materialScore(save)<materialScore(selected)||
        reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,a.index,w,h)||hostileCaptures(save,w,h,red).length)continue;
      const prep=play(selected,a.index,THEIRS,w,h,red);
      if(!provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,baseline,deadline))continue;
      const next=twoGapRisk(save,w,h,red,deadline,1);
      if(next&&next.peak<=risk.peak&&next.burden===next.peak&&next.burden<risk.burden)return a.index;
    }
  }
  const options=new Set();
  for(const a of risk.alarms.slice(0,6)){
    options.add(a.index);
    for(const e of a.endings.slice(0,4))options.add(e.index);
  }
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
    if(cost>1||((sparse||secureLead||lateNewGap)&&cost)||(cost&&attackCost))continue;
    // In a developed game, retain even the current single capture option
    // unless the entire threat is provably removed by the alternative.
    const next=twoGapRisk(save,w,h,red,deadline,1);
    if(!next)break;
    if(next.peak===0)return i;
  }
  return -1;
}

// A speculative attack may invite a defensive placement that opens another
// wall at the same time. Only intervene in a specific double-front pattern:
// a real concession fork and an independent major wall after the opponent
// blocks our single attack. Compare the follow-up defense in both lines.
export function preemptCounterblock(board,w,h,red,choice,root,deadline) {
  const scale=Math.sqrt(board.length),material=materialScore(board);
  if(board[choice]||material<=0||board.length-root.free.length<board.length/3||
    reserveMargin(board,w,h)<Math.floor(scale/2)||root.captures[OURS].length||
    root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const baseline=conceded(board),selected=play(board,choice,OURS,w,h,red);
  if(selected[choice]!==OURS||materialScore(selected)!==material||hostileCaptures(selected,w,h,red).length)return -1;
  const attacks=captureMoves(selected,w,h,OURS,THEIRS,enclosed(selected,w,h,THEIRS),red);
  if(attacks.length!==1||attacks[0].count<2||attacks[0].count>4)return -1;
  const risk=twoGapRisk(selected,w,h,red,deadline,1);
  if(!risk||risk.peak!==1||risk.burden!==2)return -1;
  const block=attacks[0].index,shared=risk.alarms.find(a=>a.endings.length===2);
  if(!shared||board[shared.index]||shared.index===block)return -1;
  const reply=play(selected,block,THEIRS,w,h,red);
  if(reply[block]!==THEIRS||conceded(reply)>baseline)return -1;
  const afterBlock=twoGapRisk(reply,w,h,red,deadline,1);
  if(!afterBlock||afterBlock.peak<5)return -1;
  const large=afterBlock.alarms.find(a=>a.count===afterBlock.peak&&a.endings.length>=2);
  if(!large||large.index===shared.index)return -1;
  const forced=play(reply,shared.index,THEIRS,w,h,red);
  // This is a geometric fork in the blocked line; verify actual concessions
  // with an independent all-reply proof, not a net-material estimate.
  if(!provesConcessionFork(forced,hostileCaptures(forced,w,h,red),w,h,red,baseline,deadline))return -1;
  if(performance.now()>=deadline)return -1;
  const cut=shared.index,save=play(board,cut,OURS,w,h,red);
  if(save[cut]!==OURS||conceded(save)>baseline||materialScore(save)<material||
    reserveMargin(save,w,h)<reserveMargin(selected,w,h)||!retainsReserve(root,board,save,cut,w,h)||
    hostileCaptures(save,w,h,red).length)return -1;
  const before=twoGapRisk(save,w,h,red,deadline,1);
  if(!before||before.peak!==0)return -1;
  const blockedSave=play(save,block,THEIRS,w,h,red);
  if(blockedSave[block]!==THEIRS||conceded(blockedSave)>baseline)return -1;
  if(blockedSave[large.index])return -1;
  const continuation=play(blockedSave,large.index,OURS,w,h,red);
  if(continuation[large.index]!==OURS||conceded(continuation)>baseline||
    materialScore(continuation)<material||reserveMargin(continuation,w,h)<reserveMargin(selected,w,h)||
    !retainsReserve(root,board,continuation,cut,w,h)||hostileCaptures(continuation,w,h,red).length)return -1;
  const rest=twoGapRisk(continuation,w,h,red,deadline,1);
  return rest&&rest.peak===0?cut:-1;
}

// A large counterattack can deny a developing enemy fork without passive
// blocks. Only switch a quiet tied opening to a verified continuation when
// every hostile preparation is refuted by an actual safe counter-capture.
export function activeForkCounterattack(board,w,h,red,last,choice,root,deadline) {
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  if(!last||board[choice]||materialScore(board)!==0||occupied<scale||occupied>board.length/4||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const baseline=conceded(board),selected=play(board,choice,OURS,w,h,red);
  if(selected[choice]!==OURS||conceded(selected)>baseline||materialScore(selected)!==0||
    hostileCaptures(selected,w,h,red).length||
    captureMoves(selected,w,h,OURS,THEIRS,enclosed(selected,w,h,THEIRS),red).length)return -1;
  const prior=twoGapRisk(selected,w,h,red,deadline,1);
  if(!prior||prior.peak<3||prior.burden<prior.peak*3)return -1;
  let proven=false;
  for(const a of prior.alarms.filter(x=>x.endings.length>=2&&x.count>=3)) {
    if(performance.now()>=deadline)return -1;
    const prep=play(selected,a.index,THEIRS,w,h,red);
    if(provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,baseline,deadline)){proven=true;break;}
  }
  if(!proven)return -1;
  const reserve=reserveMargin(selected,w,h),options=[];
  for(const i of nearby(last[0]+last[1]*w,w,h,2)) {
    if(performance.now()>=deadline)return -1;
    if(board[i]||i===choice)continue;
    const a=play(board,i,OURS,w,h,red);
    if(a[i]!==OURS||conceded(a)>baseline||materialScore(a)!==0||reserveMargin(a,w,h)<reserve||
      !retainsReserve(root,board,a,i,w,h)||hostileCaptures(a,w,h,red).length)continue;
    const caps=captureMoves(a,w,h,OURS,THEIRS,enclosed(a,w,h,THEIRS),red);
    if(caps.length===1&&caps[0].count>=Math.max(8,scale/2)) options.push({i,a,cap:caps[0]});
  }
  options.sort((a,b)=>b.cap.count-a.cap.count||a.i-b.i);
  for(const {i,a,cap} of options) {
    if(performance.now()>=deadline)return -1;
    const r=twoGapRisk(a,w,h,red,deadline,1);
    if(!r||r.peak>prior.peak||r.burden>prior.burden)continue;
    let valid=true;
    for(const {index} of r.alarms) {
      if(performance.now()>=deadline)return -1;
      const b=play(a,index,THEIRS,w,h,red);
      if(conceded(b)>baseline){valid=false;break;}
      const ends=hostileCaptures(b,w,h,red);
      if(!ends.length)continue;
      if(b[cap.index]){valid=false;break;}
      const c=play(b,cap.index,OURS,w,h,red);
      if(conceded(c)<=baseline&&materialScore(c)>=cap.count&&!hostileCaptures(c,w,h,red).length)continue;
      // A single threat can also be blocked without giving up the threat
      // that forces the opponent to respond on the following turn.
      if(ends.length===1){
        const d=play(b,ends[0].index,OURS,w,h,red);
        if(conceded(d)<=baseline&&materialScore(d)>=0&&!hostileCaptures(d,w,h,red).length&&
          reserveMargin(d,w,h)>=reserve&&captureMoves(d,w,h,OURS,THEIRS,enclosed(d,w,h,THEIRS),red).some(x=>x.index===cap.index&&x.count>=cap.count))continue;
      }
      valid=false;break;
    }
    if(!valid)continue;
    const block=play(a,cap.index,THEIRS,w,h,red);
    if(conceded(block)>baseline||hostileCaptures(block,w,h,red).length)continue;
    const rest=twoGapRisk(block,w,h,red,deadline,1);
    if(rest&&rest.peak<=prior.peak&&rest.burden<=prior.burden)return i;
  }
  return -1;
}

import { applyMove, captureMoves, enclosed, materialScore, reserveMargin, rankMoves } from './index.js';

import { proveForkGain } from './fork-defense.js';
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
  if(mature&&risk.peak<3&&!secureLead)return -1;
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
    if(cost>1||((sparse||secureLead)&&cost)||(cost&&attackCost))continue;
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

// A quiet opening that leaves two separate gaps can develop actively instead
// of spending a turn waiting: cut the larger gap while threatening a capture.
// Do not replace an existing attack or use this as a general opening heuristic.
export function activeOpeningCut(board,w,h,red,choice,root,deadline) {
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  if(occupied<8||occupied>scale||materialScore(board)!==0||reserveMargin(board,w,h)!==0||
    root.captures[OURS].length||root.captures[THEIRS].length||board[choice])return -1;
  const selected=play(board,choice,OURS,w,h,red);
  if(selected[choice]!==OURS||materialScore(selected)!==0||reserveMargin(selected,w,h)!==0||
    hostileCaptures(selected,w,h,red).length||captureMoves(selected,w,h,OURS,THEIRS,enclosed(selected,w,h,THEIRS),red).length)return -1;
  const prior=twoGapRisk(selected,w,h,red,deadline,1);
  if(!prior||prior.peak!==2||prior.burden!==3)return -1;
  const initial=twoGapRisk(board,w,h,red,deadline,1);
  if(!initial||initial.peak!==prior.peak||initial.burden!==prior.burden)return -1;
  const candidates=new Set(prior.alarms.filter(a=>a.count===2).flatMap(a=>[a.index,...a.endings.map(e=>e.index)]));
  for(const i of candidates) {
    if(board[i]||performance.now()>=deadline)continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||materialScore(save)!==0||reserveMargin(save,w,h)<0||hostileCaptures(save,w,h,red).length)continue;
    const attack=captureMoves(save,w,h,OURS,THEIRS,enclosed(save,w,h,THEIRS),red);
    if(attack.length!==1||attack[0].count<1)continue;
    const risk=twoGapRisk(save,w,h,red,deadline,1);
    if(risk&&risk.peak===1&&risk.burden===1)return i;
  }
  return -1;
}

// A mature strong position can have no two-gap exposure yet still permit
// an opponent preparation that creates a large two-gap wall. Look one move
// earlier only around the two active frontiers, and require a completed
// comparison of every such local preparation before changing the move.
export function preemptThreeGapWall(board,w,h,red,last,choice,root,deadline) {
  const scale=Math.sqrt(board.length), material=materialScore(board);
  if(!last||board[choice]||board.length-root.free.length<board.length*0.45||
    (material<scale/2&&!(board.length-root.free.length>=board.length*0.85&&material>=2&&material<4&&reserveMargin(board,w,h)>=scale*0.7))||reserveMargin(board,w,h)<scale/2||
    root.captures[OURS].length||root.captures[THEIRS].length)return -1;
  const selected=play(board,choice,OURS,w,h,red),base=conceded(board);
  if(selected[choice]!==OURS||materialScore(selected)!==material||hostileCaptures(selected,w,h,red).length||
    captureMoves(selected,w,h,OURS,THEIRS,enclosed(selected,w,h,THEIRS),red).length)return -1;
  const before=twoGapRisk(selected,w,h,red,deadline,1);
  if(!before||before.peak!==0)return -1;
  const settled=material>=scale*0.75&&reserveMargin(board,w,h)>=scale&&reserveMargin(selected,w,h)>reserveMargin(board,w,h)&&Math.max(Math.abs(choice%w-last[0]),Math.abs(Math.floor(choice/w)-last[1]))>3;
  const lateClose=board.length-root.free.length>=board.length*0.85&&material>=2&&material<4&&reserveMargin(board,w,h)>=scale*0.7;
  const threshold=settled||lateClose?Math.max(4,Math.ceil(scale/5)):Math.max(7,Math.ceil(scale/3));
  const frontier=new Set([...nearby(choice,w,h,2),...nearby(last[0]+last[1]*w,w,h,2)]);
  const preps=(b,more=[])=>[...new Set([...frontier,...more])].filter(i=>!b[i]&&nearby(i,w,h,1).some(j=>b[j]===THEIRS)).sort((a,b)=>settled?(Math.max(Math.abs(a%w-last[0]),Math.abs(Math.floor(a/w)-last[1]))-Math.max(Math.abs(b%w-last[0]),Math.abs(Math.floor(b/w)-last[1]))):0);
  const proof=(b,more=[],stopAtFirst=false)=>{
    const triples=[];
    for(const i of preps(b,more)){
      if(performance.now()>=deadline)return null;
      const p=play(b,i,THEIRS,w,h,red);
      if(p[i]!==THEIRS||conceded(p)>base)continue;
      // The local check considers plausible wall joins, not arbitrary moves.
      // An immediate capture is handled by the existing faster guards.
      if(hostileCaptures(p,w,h,red).length)continue;
      const r=twoGapRisk(p,w,h,red,deadline,threshold);
      if(!r)return null;
      for(const a of r.alarms)for(const e of a.endings) {
        triples.push([i,a.index,e.index]);
        if(stopAtFirst)return triples;
      }
    }
    return triples;
  };
  const walls=proof(selected,[],true);
  if(!walls?.length)return -1;
  // Only an already present major three-gap wall warrants interrupting
  // development; speculative enlargement alone is not enough.
  const [pivot,first,second]=walls[0];
  if(board[pivot])return -1;
  const original=twoGapRisk(play(board,pivot,THEIRS,w,h,red),w,h,red,deadline,threshold);
  if(!original||!original.alarms.some(a=>a.index===first&&a.endings.some(e=>e.index===second)))return -1;
  const distance=(i,j)=>Math.max(Math.abs(i%w-j%w),Math.abs(Math.floor(i/w)-Math.floor(j/w)));
  const candidates=[...new Set(walls.flat())].filter(i=>!board[i]&&i!==choice).sort((a,b)=>settled&&a===pivot?-1:settled&&b===pivot?1:walls[0].reduce((n,j)=>n+distance(a,j)-distance(b,j),0)||a-b);
  for(const i of candidates){
    if(performance.now()>=deadline)return -1;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||
      reserveMargin(save,w,h)<Math.max(reserveMargin(board,w,h),reserveMargin(selected,w,h)-(settled?1:0))||!retainsReserve(root,board,save,i,w,h)||
      hostileCaptures(save,w,h,red).length)continue;
    const r=twoGapRisk(save,w,h,red,deadline,1);
    if(!r||r.peak!==0)continue;
    const rest=proof(save,nearby(i,w,h,2),true);
    if(rest&&rest.length===0)return i;
  }
  return -1;
}

// A developed safe reserve permits a single preventive placement when an
// otherwise peaceful move creates a new isolated one-point exposure.
// Do not chase old gaps, add new walls, or consume an established pool.
export function guardEstablishedReserve(board,w,h,red,choice,root,deadline){
  const scale=Math.sqrt(board.length),material=materialScore(board),occupied=board.length-root.free.length;
  if(occupied<scale*2||occupied>scale*3||material<4||material>8||reserveMargin(board,w,h)<Math.floor(scale*0.4)||
    root.captures[OURS].length||root.captures[THEIRS].length||board[choice])return -1;
  const after=play(board,choice,OURS,w,h,red);
  if(after[choice]!==OURS||materialScore(after)!==material||hostileCaptures(after,w,h,red).length)return -1;
  const atk=captureMoves(after,w,h,OURS,THEIRS,enclosed(after,w,h,THEIRS),red);
  if(atk.length>1||(atk[0]?.count??0)>1)return -1;
  const risk=twoGapRisk(after,w,h,red,deadline,1);
  if(!risk||risk.peak!==1||risk.burden!==1)return -1;
  const prev=twoGapRisk(board,w,h,red,deadline,1);
  if(!prev||prev.peak!==0)return -1;
  const opts=new Set(risk.alarms.flatMap(a=>[a.index,...a.endings.map(e=>e.index)]));
  for(const i of opts){
    if(board[i]||performance.now()>=deadline)continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||materialScore(save)<material||reserveMargin(save,w,h)<reserveMargin(after,w,h)||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const r=twoGapRisk(save,w,h,red,deadline,1);
    if(r&&r.peak===0)return i;
  }
  return -1;
}

// Reserve a small deterministic proof budget before the legacy search can
// choose a speculative attack instead of cutting an already forced wall.
// Only a tied, developed position with an intact reserve is eligible.
export function guardNeutralWall(board,w,h,red,last,root,deadline) {
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  const reserve=reserveMargin(board,w,h),limit=Math.max(7,Math.ceil(scale/3));
  if(!last||occupied<3*scale||occupied>5*scale||materialScore(board)!==0||
    reserve<scale/2||root.captures[OURS].length||root.captures[THEIRS].length)return -1;
  const origin=last[0]+last[1]*w;
  if(board[origin]!==THEIRS)return -1;
  const sim=(b,i,c)=>play(b,i,c,w,h,red);
  for(const pivot of nearby(origin,w,h,1)){
    if(performance.now()>=deadline)return -1;
    if(board[pivot]||root.masks[OURS][pivot])continue;
    const prep=sim(board,pivot,THEIRS);
    if(prep[pivot]!==THEIRS||materialScore(prep)!==0)continue;
    const ends=hostileCaptures(prep,w,h,red).filter(m=>m.count>=limit);
    if(ends.length<2)continue;
    const save=sim(board,pivot,OURS);
    if(save[pivot]!==OURS||materialScore(save)<0||reserveMargin(save,w,h)<reserve||
      !retainsReserve(root,board,save,pivot,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const safe=twoGapRisk(save,w,h,red,deadline,1);
    if(!safe||safe.peak>2||safe.burden>2)continue;
    const gain=proveForkGain(prep,THEIRS,ends.map(m=>m.index),sim,deadline,4);
    if(gain===4&&performance.now()<deadline)return pivot;
  }
  return -1;
}
// Once the first meaningful capture has been secured, independent small
// forks are no longer worth ignoring in exchange for speculative growth.
// A single cut must remove multiple fork pivots without using safe cells.
export function guardEarlyForkCluster(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board);
  const reserve=reserveMargin(board,w,h);
  if(board.length<100||board.length>1024||occupied<3*scale||occupied>4.5*scale||
    material<6||material>12||reserve<1||reserve>scale/4||root.captures[OURS].length||
    root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak!==1)return -1;
  const forks=risk.alarms.filter(a=>a.endings.length>=2);
  if(forks.length<3)return -1;
  const baseline=conceded(board);
  for(const a of forks){
    if(performance.now()>=deadline)return -1;
    const save=play(board,a.index,OURS,w,h,red);
    if(save[a.index]!==OURS||conceded(save)>baseline||materialScore(save)<material||
      reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,a.index,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const next=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!next)return -1;
    if(next.peak>risk.peak||next.burden>risk.burden-2||next.alarms.filter(x=>x.endings.length>=2).length>forks.length-2)continue;
    const prep=play(board,a.index,THEIRS,w,h,red);
    const ends=hostileCaptures(prep,w,h,red);
    if(provesConcessionFork(prep,ends,w,h,red,baseline,deadline)===true&&performance.now()<deadline)return a.index;
  }
  return -1;
}

// A strong established reserve can outlast the other side, but cannot undo
// a large late wall. A completed full reply comparison is required before
// committing to a preventive cut; never sacrifice existing waiting cells.
export function guardLateThreeGapWall(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board);
  const reserve=reserveMargin(board,w,h),threshold=Math.max(5,Math.ceil(scale/4));
  if(!last||board.length<100||board.length>1024||occupied<board.length*0.7||root.free.length<12||
    material<6||material>scale/2||reserve<scale*0.4||root.captures[OURS].length||root.captures[THEIRS].length||
    performance.now()>=deadline)return -1;
  const old=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!old||old.peak>1)return -1;
  const baseline=conceded(board),origin=last[0]+last[1]*w;
  // Discover a real major threat near the active front, then verify every
  // legal opposing continuation of each proposed cut across the full board.
  const candidates=new Set();
  for(const j of nearby(origin,w,h,2)){
    if(performance.now()>=deadline)return -1;
    if(board[j]||!nearby(j,w,h,1).some(k=>board[k]===THEIRS))continue;
    const prep=play(board,j,THEIRS,w,h,red);
    if(prep[j]!==THEIRS||conceded(prep)>baseline)continue;
    const risk=twoGapRisk(prep,w,h,red,deadline,threshold,true);
    if(!risk)return -1;
    if(!risk.peak)continue;
    candidates.add(j);
    for(const a of risk.alarms.slice(0,4)){candidates.add(a.index);for(const e of a.endings.slice(0,3))candidates.add(e.index);}
  }
  for(const i of candidates){
    if(performance.now()>=deadline)return -1;
    if(board[i])continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>baseline||materialScore(save)<material||reserveMargin(save,w,h)<reserve||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const risk=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!risk)return -1;
    if(risk.peak>old.peak||risk.burden>old.burden)continue;
    let safe=true;
    for(const j of root.free){
      if(performance.now()>=deadline)return -1;
      if(save[j])continue;
      const p=play(save,j,THEIRS,w,h,red);
      if(p[j]!==THEIRS)continue;
      if(conceded(p)>baseline){safe=false;break;}
      const future=twoGapRisk(p,w,h,red,deadline,threshold,true);
      if(!future)return -1;
      if(future.peak>=threshold){safe=false;break;}
    }
    if(safe&&performance.now()<deadline)return i;
  }
  return -1;
}
// A quiet legacy move must not leave the only isolated, proved opening
// fork alive merely because broad search runs out of clock. Do not trade
// away an existing attack or reserve to remove one potential concession.
export function guardSparseIsolatedFork(board,w,h,red,choice,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  if(board.length<100||board.length>1024||occupied<scale||occupied>2*scale||
    materialScore(board)!==0||reserveMargin(board,w,h)!==0||board[choice]||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const selected=play(board,choice,OURS,w,h,red);
  if(selected[choice]!==OURS||materialScore(selected)!==0||hostileCaptures(selected,w,h,red).length||
    captureMoves(selected,w,h,OURS,THEIRS,enclosed(selected,w,h,THEIRS),red).length)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak!==1||risk.burden!==2)return -1;
  const forks=risk.alarms.filter(a=>a.endings.length===2);
  if(forks.length!==1)return -1;
  const i=forks[0].index,save=play(board,i,OURS,w,h,red);
  if(save[i]!==OURS||materialScore(save)!==0||conceded(save)>conceded(board)||
    reserveMargin(save,w,h)<reserveMargin(selected,w,h)||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)return -1;
  const residual=twoGapRisk(save,w,h,red,deadline,1,true);
  if(!residual||residual.peak)return -1;
  const prep=play(board,i,THEIRS,w,h,red);
  return provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,conceded(board),deadline)===true&&performance.now()<deadline?i:-1;
}

// When a capture is guaranteed by two independent closures, use that tempo
// to break a separate dangerous fork. An all-reply proof must still yield
// the entire original net gain, while the existing reserve remains intact.
export function guardDeferredForkCapture(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board);
  const gain=root.captures[OURS][0]?.count??0,losses=conceded(board),reserve=reserveMargin(board,w,h);
  if(board.length<100||board.length>1024||occupied<3*scale||occupied>5*scale||material<4||material>10||
    losses<1||losses>3||reserve<1||root.captures[THEIRS].length||gain<4||
    root.captures[OURS].filter(a=>a.count>=gain).length<2||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,3,true);
  if(!risk||risk.peak<3)return -1;
  const forks=risk.alarms.filter(a=>a.endings.length>=2);
  if(!forks.length)return -1;
  for(const a of forks){
    if(performance.now()>=deadline)return -1;
    if(board[a.index])continue;
    const save=play(board,a.index,OURS,w,h,red);
    if(save[a.index]!==OURS||conceded(save)>losses||materialScore(save)<material||reserveMargin(save,w,h)<reserve||
      !retainsReserve(root,board,save,a.index,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const after=twoGapRisk(save,w,h,red,deadline,3,true);
    if(!after)return -1;
    if(after.peak>risk.peak||after.burden*2>risk.burden||after.alarms.some(x=>x.endings.length>=2))continue;
    const attacks=captureMoves(save,w,h,OURS,THEIRS,enclosed(save,w,h,THEIRS),red).filter(x=>x.count>=gain);
    if(attacks.length<2||!root.captures[OURS].filter(x=>x.count>=gain).every(x=>attacks.some(y=>y.index===x.index)))continue;
    const prep=play(board,a.index,THEIRS,w,h,red);
    if(provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,losses,deadline)!==true)continue;
    const sim=(b,i,c)=>play(b,i,c,w,h,red);
    if(proveForkGain(save,OURS,attacks.map(x=>x.index),sim,deadline,gain)===gain&&performance.now()<deadline)return a.index;
  }
  return -1;
}

// A double-ended two-point fork is more urgent than quiet expansion. A
// legal cut must strictly reduce both maximum loss and total exposure.
export function guardOpeningDoubleFork(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board),reserve=reserveMargin(board,w,h);
  if(board.length<100||board.length>1024||occupied<3.5*scale||occupied>=4*scale||material<6||material>12||reserve<1||reserve>scale/4||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const old=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!old||old.peak!==2||old.burden<4)return -1;
  const base=conceded(board);
  let best=-1,bestBurden=old.burden;
  for(const a of old.alarms.filter(x=>x.count===2&&x.endings.length>=2)){
    if(performance.now()>=deadline)return -1;
    const i=a.index,save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const risk=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!risk)return -1;
    if(risk.peak>=old.peak||risk.burden>=bestBurden)continue;
    const prep=play(board,i,THEIRS,w,h,red);
    if(provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,base,deadline)!==true)continue;
    best=i;bestBurden=risk.burden;
  }
  return performance.now()<deadline?best:-1;
}

// A three-stone cycle may start on the enemy frontier or on a bridge whose
// two remaining stones can each touch an existing enemy point. With no
// present two-gap wall of the relevant size, isolated placements outside
// this set cannot create one. Three new stones alone enclose no lattice dot.
function threeGapPreparation(board,i,w,h){
  const neighbors=nearby(i,w,h,1).filter(j=>j!==i);
  if(neighbors.some(j=>board[j]===THEIRS))return true;
  return neighbors.filter(j=>!board[j]&&nearby(j,w,h,1).some(k=>board[k]===THEIRS)).length>=2;
}

// Interrupt a large three-gap wall while its common cut is still available.
// Find the intersection of real closure triples and check every relevant
// adversarial preparation after the cut. No existing reserve is consumed.
export function guardDevelopingThreeGapWall(board,w,h,red,root,deadline,last){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board),reserve=reserveMargin(board,w,h),base=conceded(board);
  const developing=occupied>=5*scale&&occupied<=7*scale&&material>=8&&material<=12&&reserve>=1&&reserve<=scale/4&&base>=1&&base<=3;
  // An established large reserve makes a four-point wall worth stopping
  // before it becomes an immediate independent fork.
  const settled=last&&occupied>=7*scale&&occupied<=9*scale&&material>=scale&&material<=scale*1.25&&reserve>=scale&&base<=3;
  const threshold=settled?Math.max(4,Math.ceil(scale/5)):Math.max(8,Math.ceil(scale*0.4));
  if(board.length<100||board.length>1024||(!developing&&!settled)||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const initial=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!initial||initial.peak>1||settled&&(initial.peak!==1||initial.burden!==1))return -1;
  let common=null,triples=0;
  const distinct=new Map();
  for(const j of root.free){
    if(performance.now()>=deadline)return -1;
    if(settled&&Math.max(Math.abs(j%w-last[0]),Math.abs(Math.floor(j/w)-last[1]))>3||!threeGapPreparation(board,j,w,h))continue;
    const prep=play(board,j,THEIRS,w,h,red);
    if(prep[j]!==THEIRS||conceded(prep)>base)continue;
    const risk=twoGapRisk(prep,w,h,red,deadline,threshold,true);
    if(!risk)return -1;
    for(const a of risk.alarms)for(const e of a.endings){
      const triple=[j,a.index,e.index];
      common=common===null?triple:common.filter(i=>triple.includes(i));
      triples++;
      distinct.set([...triple].sort((a,b)=>a-b).join(':'),triple);
    }
    if(common?.length===0&&(settled||initial.peak!==0))return -1;
  }
  if(triples<2)return -1;
  let partial=false;
  if(!common?.length){
    // Two disjoint walls: only a dominant cut leaving one genuine triple
    // may qualify, and every remaining hostile preparation is answered.
    if(settled||initial.peak!==0||distinct.size<4)return -1;
    const counts=new Map();
    for(const t of distinct.values())for(const i of t)counts.set(i,(counts.get(i)??0)+1);
    common=[...counts].filter(([,n])=>n===distinct.size-1).map(([i])=>i);
    if(common.length!==1)return -1;
    partial=true;
  }
  for(const i of common.sort((a,b)=>a-b)){
    if(performance.now()>=deadline)return -1;
    if(board[i])continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const r=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!r)return -1;
    if(r.peak>initial.peak||r.burden>initial.burden)continue;
    let safe=true;
    for(const j of root.free){
      if(performance.now()>=deadline)return -1;
      if(save[j]||!threeGapPreparation(save,j,w,h))continue;
      const prep=play(save,j,THEIRS,w,h,red);
      if(prep[j]!==THEIRS)continue;
      if(conceded(prep)>base){safe=false;break;}
      const next=twoGapRisk(prep,w,h,red,deadline,threshold,true);
      if(!next)return -1;
      if(next.peak){
        if(!partial){safe=false;break;}
        // A second defensive move must jointly cut every dangerous pair.
        let response=null;
        for(const a of next.alarms)for(const e of a.endings){
          const pair=[a.index,e.index];
          response=response===null?pair:response.filter(k=>pair.includes(k));
        }
        let answered=false;
        for(const k of response??[]){
          if(performance.now()>=deadline)return -1;
          if(prep[k])continue;
          const b=play(prep,k,OURS,w,h,red);
          if(b[k]!==OURS||conceded(b)>base||materialScore(b)<material||reserveMargin(b,w,h)<reserve||
            !retainsReserve(root,board,b,i,w,h)||hostileCaptures(b,w,h,red).length)continue;
          const rest=twoGapRisk(b,w,h,red,deadline,threshold,true);
          if(!rest)return -1;
          if(!rest.peak){answered=true;break;}
        }
        if(!answered){safe=false;break;}
      }
    }
    if(safe&&performance.now()<deadline)return i;
  }
  return -1;
}

// In a well-developed material lead, break the only remaining proved fork
// before spending a move on new reserve growth. Established cells stay safe.
export function guardSettledIsolatedFork(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board),reserve=reserveMargin(board,w,h),base=conceded(board);
  if(board.length<100||board.length>1024||occupied<board.length*0.5||occupied>=board.length*2/3||material<scale*0.75||reserve<1||base<1||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak!==1||risk.burden!==2)return -1;
  const forks=risk.alarms.filter(a=>a.endings.length===2);
  if(forks.length!==1)return -1;
  const i=forks[0].index,save=play(board,i,OURS,w,h,red);
  if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)return -1;
  const after=twoGapRisk(save,w,h,red,deadline,1,true);
  if(!after||after.peak)return -1;
  const prep=play(board,i,THEIRS,w,h,red);
  return provesConcessionFork(prep,hostileCaptures(prep,w,h,red),w,h,red,base,deadline)===true&&performance.now()<deadline?i:-1;
}

// Stabilize a tied developed opening with one major existing attack and a
// second independent pressure cluster. An interrupted positional search can
// otherwise discard the stronger preparation despite identical material.
// This compares real closures, not a coordinate or opponent-specific book.
export function guardOpeningPressure(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  if(board.length<100||board.length>1024||occupied<3*scale||occupied>=3.5*scale||materialScore(board)!==0||reserveMargin(board,w,h)!==0||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const base=conceded(board),r=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!r||r.peak!==1||r.burden<Math.ceil(scale/4))return -1;
  const swap=b=>b.map(x=>[0,2,1,4,3][x]),threshold=Math.max(5,Math.ceil(scale/4)),old=twoGapRisk(swap(board),w,h,3-red,deadline,threshold,true);
  if(!old||old.peak<Math.max(8,Math.ceil(scale/2))||old.burden!==old.peak||old.alarms.some(a=>a.endings.length!==1))return -1;
  const candidates=rankMoves(board,w,h,OURS,THEIRS,32,deadline,root.masks[OURS],root.masks[THEIRS],[],red,true);
  if(!candidates)return -1;
  for(const {index:i} of candidates){
    if(performance.now()>=deadline)return -1;
    if(board[i])continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)!==0||reserveMargin(save,w,h)<0||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const attack=twoGapRisk(swap(save),w,h,3-red,deadline,threshold,true);
    if(!attack)return -1;
    const established=old.alarms.every(a=>a.endings.every(e=>attack.alarms.some(x=>x.index===a.index&&x.endings.some(y=>y.index===e.index&&y.count>=e.count))));
    if(!established||attack.burden<old.burden+4*threshold)continue;
    const forks=attack.alarms.filter(x=>x.endings.length>=2&&x.endings.every(e=>e.count>=threshold));
    if(forks.length<4)continue;
    const risk=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!risk)return -1;
    if(risk.peak>r.peak||risk.burden>r.burden)continue;
    const sim=(b,j,c)=>play(b,j,c,w,h,red);
    let proven=0;
    for(const a of forks){
      if(performance.now()>=deadline)return -1;
      const prep=sim(save,a.index,OURS);
      if(prep[a.index]!==OURS||conceded(prep)>base||materialScore(prep)<0)continue;
      const gain=proveForkGain(prep,OURS,a.endings.map(e=>e.index),sim,deadline,threshold);
      if(gain===null)return -1;
      if(gain===threshold&&++proven>=2&&performance.now()<deadline)return i;
    }
  }
  return -1;
}

// Mature a small lead without allowing the only isolated gap to persist.
// This position class has an already established reserve; the only valid
// cut must preserve every exclusive waiting cell and the material floor.
export function guardEarlyReserveGap(board,w,h,red,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,material=materialScore(board),reserve=reserveMargin(board,w,h),base=conceded(board);
  if(board.length<100||board.length>1024||occupied<4*scale||occupied>5*scale||material<6||material>8||reserve<=scale/2||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak!==1||risk.burden!==1)return -1;
  const candidates=new Set(risk.alarms.flatMap(a=>[a.index,...a.endings.map(e=>e.index)]));
  let best=-1;
  for(const i of candidates){
    if(performance.now()>=deadline)return -1;
    if(board[i])continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||reserveMargin(save,w,h)<reserve||!retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const later=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!later)return -1;
    if(later.peak)continue;
    if(best>=0)return -1; // do not impose an arbitrary tie on the legacy move
    best=i;
  }
  return performance.now()<deadline?best:-1;
}

// A quiet tempo must not leave the sole paired gap alive when its safe cut
// retains the complete established reserve and does not trade any attack.
// This also catches a quiet move which makes a single-point gap larger.
export function guardQuietPairedGap(board,w,h,red,choice,root,deadline){
  const material=materialScore(board),reserve=reserveMargin(board,w,h),base=conceded(board),occupied=board.length-root.free.length;
  const scale=Math.sqrt(board.length);
  if(board.length<100||board.length>1024||occupied<6*scale||occupied>9*scale||reserve<1||board[choice]||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const tied=material===0&&base===0&&reserve<=scale/4;
  const lead=material>=scale/2&&base>=1&&base<=3&&reserve>=scale/2;
  if(!tied&&!lead)return -1;
  const chosen=play(board,choice,OURS,w,h,red),chosenReserve=reserveMargin(chosen,w,h);
  if(chosen[choice]!==OURS||conceded(chosen)>base||materialScore(chosen)!==material||
    hostileCaptures(chosen,w,h,red).length||captureMoves(chosen,w,h,OURS,THEIRS,enclosed(chosen,w,h,THEIRS),red).length)return -1;
  const prior=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!prior||prior.peak!==(tied?2:1)||prior.burden>(tied?4:1))return -1;
  const pairs=new Map();
  for(const a of prior.alarms)for(const e of a.endings)if(e.count===prior.peak){
    const pair=[a.index,e.index].sort((a,b)=>a-b);pairs.set(pair.join(':'),pair);
  }
  if(pairs.size!==1)return -1;
  const current=twoGapRisk(chosen,w,h,red,deadline,1,true);
  if(!current||current.peak<=(lead?prior.peak:prior.peak-1))return -1;
  const candidates=[...pairs.values()][0];
  let best=-1,bestRisk=current;
  for(const i of candidates){
    if(performance.now()>=deadline)return -1;
    if(board[i]||i===choice)continue;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||reserveMargin(save,w,h)<Math.max(reserve,chosenReserve)||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const next=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!next)return -1;
    if(next.peak>=prior.peak||next.burden>=prior.burden)continue;
    if(next.peak<bestRisk.peak||next.peak===bestRisk.peak&&next.burden<bestRisk.burden){best=i;bestRisk=next;}
  }
  return performance.now()<deadline?best:-1;
}

// A lead with only a small established waiting pool is particularly exposed
// when the opposing frontier starts enclosing a large connected group. Cut
// a concrete two-stone threat before spending time on speculative expansion.
// This complements the opening guard beyond its nine-side occupancy limit.
export function guardLeadingFrontier(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  const material=materialScore(board),reserve=reserveMargin(board,w,h),base=conceded(board);
  if(board.length<100||board.length>1024||occupied<=9*scale||occupied>=board.length*2/3||
    material<scale/2||reserve<1||reserve>scale/3||base<1||base>3||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak<Math.max(3,Math.ceil(scale/8)))return -1;
  const candidates=new Set();
  for(const a of risk.alarms)if(a.count===risk.peak){
    candidates.add(a.index);for(const e of a.endings)if(e.count===risk.peak)candidates.add(e.index);
  }
  let best=-1,bestRisk=risk,bestReserve=reserve,bestAttack=0;
  const distance=i=>last?Math.abs(i%w-last[0])+Math.abs(Math.floor(i/w)-last[1]):0;
  for(const i of candidates){
    if(performance.now()>=deadline)break;
    if(board[i])continue;
    const save=play(board,i,OURS,w,h,red),nextReserve=reserveMargin(save,w,h);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<material||nextReserve<reserve||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)continue;
    const next=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!next)break;
    // Do not exchange one major exposure for a similar-sized exposure.
    if(next.peak>=risk.peak||next.burden>=risk.burden||next.peak>2&&next.peak>risk.peak-2)continue;
    const attack=captureMoves(save,w,h,OURS,THEIRS,enclosed(save,w,h,THEIRS),red)[0]?.count??0;
    if(best<0||next.peak<bestRisk.peak||next.peak===bestRisk.peak&&(next.burden<bestRisk.burden||
      next.burden===bestRisk.burden&&(nextReserve>bestReserve||nextReserve===bestReserve&&
      (attack>bestAttack||attack===bestAttack&&distance(i)<distance(best))))){
      best=i;bestRisk=next;bestReserve=nextReserve;bestAttack=attack;
    }
  }
  return best;
}

// A tied opening can still contain a long enclosure several gaps away.
// A direct block once the wall reaches two gaps can merely add another
// victim and let the next extension fork. Discover real closure triples
// near the active front, then verify the whole board after the preventive cut.
export function guardTiedFrontier(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  const reserve=reserveMargin(board,w,h),base=conceded(board);
  if(!last||board.length<100||board.length>1024||occupied<scale||occupied>6*scale||
    materialScore(board)!==0||base!==0||reserve<1||reserve>scale/4||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const start=last[0]+last[1]*w,threshold=Math.max(5,Math.ceil(scale/4));
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak>2)return -1;
  const scan=(b,positions,stop=false)=>{
    const triples=new Map();let peak=0;
    for(const j of positions){
      if(performance.now()>=deadline)return null;
      if(b[j]||!threeGapPreparation(b,j,w,h))continue;
      const p=play(b,j,THEIRS,w,h,red);
      if(p[j]!==THEIRS||conceded(p)>base)continue;
      const r=twoGapRisk(p,w,h,red,deadline,threshold,true);
      if(!r)return null;
      for(const a of r.alarms)for(const e of a.endings){
        const tr=[j,a.index,e.index].sort((a,b)=>a-b);
        triples.set(tr.join(':'),tr);peak=Math.max(peak,e.count);
        if(stop)return {triples,peak};
      }
    }
    return {triples,peak};
  };
  const intersection=triples=>{let common=null;for(const tr of triples.values())common=common===null?tr:common.filter(i=>tr.includes(i));return common??[];};
  const safe=i=>{
    if(board[i]||performance.now()>=deadline)return false;
    const save=play(board,i,OURS,w,h,red);
    if(save[i]!==OURS||conceded(save)>base||materialScore(save)<0||reserveMargin(save,w,h)<reserve||
      !retainsReserve(root,board,save,i,w,h)||hostileCaptures(save,w,h,red).length)return false;
    const next=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!next||next.peak>risk.peak||next.burden>risk.burden)return false;
    const rest=scan(save,root.free,true);
    return rest!==null&&rest.triples.size===0&&performance.now()<deadline;
  };
  const local=scan(board,nearby(start,w,h,4));
  if(!local)return -1;
  if(local.triples.size>=3){
    // Require multiple distinct branches, not a single easily blocked line. A complete residual scan
    // is required even if the remaining preparation is across the field.
    const distance=i=>Math.abs(i%w-last[0])+Math.abs(Math.floor(i/w)-last[1]);
    for(const i of intersection(local.triples).sort((a,b)=>distance(a)-distance(b)||a-b))if(safe(i))return i;
    return -1;
  }
  if(local.triples.size||occupied>2.5*scale||risk.peak>1)return -1;
  // Before the first three-gap alarm, look one extra move ahead only at
  // contact cells next to two of our stones and the hostile frontier.
  // At least four distinct triples with no common cut are necessary; this
  // avoids reacting to a speculative single extension.
  const adjacent=(i,c)=>nearby(i,w,h,1).filter(j=>board[j]===c).length;
  const pivots=nearby(start,w,h,2).filter(i=>!board[i]&&adjacent(i,THEIRS)>0&&adjacent(i,OURS)>=2)
    .sort((a,b)=>adjacent(b,OURS)-adjacent(a,OURS)||a-b);
  for(const pivot of pivots){
    if(performance.now()>=deadline)return -1;
    const p=play(board,pivot,THEIRS,w,h,red);
    if(p[pivot]!==THEIRS||conceded(p)>base||hostileCaptures(p,w,h,red).length)continue;
    const pair=twoGapRisk(p,w,h,red,deadline,threshold,true);
    if(!pair)return -1;if(pair.peak)continue;
    const future=scan(p,nearby(pivot,w,h,2));
    if(!future)return -1;
    if(future.triples.size>=4&&!intersection(future.triples).length&&safe(pivot))return pivot;
  }
  return -1;
}

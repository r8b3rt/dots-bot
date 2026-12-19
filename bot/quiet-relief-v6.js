import { applyMove, captureMoves, enclosed, materialScore, reserveMargin, holdsAfterBlock } from './index.js';

const OURS=1, THEIRS=2;

function near(index,w,h,d) {
  const x=index%w, y=Math.floor(index/w), result=[];
  for(let ny=Math.max(0,y-d);ny<=Math.min(h-1,y+d);ny++)
    for(let nx=Math.max(0,x-d);nx<=Math.min(w-1,x+d);nx++) result.push(ny*w+nx);
  return result;
}

// Contain a developing enemy wall without spending an existing attack or
// a waiting cell. This is a pressure comparison, not a proof of a forced loss.
export function quietRelief(board,w,h,red,last,choice,root,deadline) {
  if(!last || !Number.isInteger(choice) || board[choice] || performance.now()>=deadline
    || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const initial=materialScore(board);
  if(initial<4 || initial>7) return -1;
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const selected=play(board,choice,OURS);
  if(selected[choice]!==OURS || materialScore(selected)!==initial) return -1;
  const own=enclosed(selected,w,h,OURS), foe=enclosed(selected,w,h,THEIRS);
  const oldDanger=captureMoves(selected,w,h,THEIRS,OURS,own,red);
  if(oldDanger.length) return -1;
  const risk=Math.max(6,Math.floor(Math.sqrt(board.length)/4));
  const remote=new Set(near(choice,w,h,2));
  function probes(b, indices, side, min) {
    const other=3-side, zone=enclosed(b,w,h,other), out=[];
    for(const i of indices) {
      if(performance.now()>=deadline) return null;
      if(b[i] || zone[i] || !near(i,w,h,1).some(j=>b[j]===side)) continue;
      const p=play(b,i,side);
      if(p[i]!==side || materialScore(p)!==initial) continue;
      const closures=captureMoves(p,w,h,side,other,enclosed(p,w,h,other),red);
      const points=Math.max(0,...closures.map(m=>m.count));
      if(points>=min) out.push({i,points});
    }
    return out;
  }
  const zone=near(last[0]+last[1]*w,w,h,4);
  const alarms=probes(selected,zone.filter(i=>!remote.has(i)),THEIRS,risk);
  if(!alarms || alarms.length<2) return -1;
  alarms.sort((a,b)=>b.points-a.points);
  const attackZone=[...new Set([...zone,...near(choice,w,h,3)])];
  const attacks=probes(selected,attackZone,OURS,3);
  if(!attacks || !attacks.length) return -1;
  const all=Array.from({length:board.length},(_,i)=>i);
  const bestAttack=Math.max(...attacks.map(a=>a.points));
  for (const {i} of alarms.slice(0,3)) {
    if(performance.now()>=deadline) return -1;
    const cut=play(board,i,OURS);
    if(cut[i]!==OURS || materialScore(cut)!==initial
      || reserveMargin(cut,w,h)<reserveMargin(selected,w,h)) continue;
    const ownCut=enclosed(cut,w,h,OURS),foeCut=enclosed(cut,w,h,THEIRS);
    if(own.some((v,j)=>v && !foe[j] && !selected[j] && (!ownCut[j]||foeCut[j]))
      || captureMoves(cut,w,h,THEIRS,OURS,ownCut,red).length) continue;
    const after=probes(cut,attacks.filter(p=>p.points===bestAttack).map(p=>p.i),OURS,bestAttack);
    if(!after || after.length<2) continue;
    const remain=probes(cut,all,THEIRS,risk);
    if(!remain || remain.length) continue;
    if(holdsAfterBlock(cut,w,h,red,initial,deadline)) return i;
  }
  return -1;
}

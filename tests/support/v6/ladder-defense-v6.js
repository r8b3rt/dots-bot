import { applyMove, captureMoves, enclosed, materialScore, reserveMargin, holdsAfterBlock } from './index.js';
import { proveForkGain } from './fork-defense.js';

const OURS=1, THEIRS=2;

function local(index,w,h,r) {
  const x=index%w, y=Math.floor(index/w), out=[];
  for(let ny=Math.max(0,y-r);ny<=Math.min(h-1,y+r);ny++)
    for(let nx=Math.max(0,x-r);nx<=Math.min(w-1,x+r);nx++) out.push(ny*w+nx);
  return out;
}

// Opponent alternates a wall extension with one forced block. Prove the
// terminal fork and verify that no off-line defense invalidates each block.
export function ladderDefense(board,w,h,red,last,choice,root,deadline,long=false) {
  if (!last || !Number.isInteger(choice) || board[choice] || performance.now()>=deadline
    || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const initial=materialScore(board);
  if(initial<=0) return -1;
  const minLoss=long?1:Math.max(3,Math.floor(Math.sqrt(board.length)/6));
  const terminalLoss=long?Math.max(5,Math.floor(Math.sqrt(board.length)/4)):minLoss;
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const caps=b=>captureMoves(b,w,h,THEIRS,OURS,enclosed(b,w,h,OURS),red)
    .filter(c=>c.count>=minLoss).sort((a,b)=>b.count-a.count);
  const selected=play(board,choice,OURS);
  if(selected[choice]!==OURS || materialScore(selected)!==initial || caps(selected).length) return -1;

  function forced(b,threat,depth) {
    if(performance.now()>=deadline) return false;
    if(threat.length>1) {
      const ends=threat.filter(c=>c.count>=terminalLoss).slice(0,5).map(c=>c.index);
      return ends.length>1 && proveForkGain(b,THEIRS,ends,play,deadline,terminalLoss)===terminalLoss;
    }
    if(!threat.length || !depth) return false;
    const finish=threat[0].index;
    const blocked=play(b,finish,OURS);
    if(materialScore(blocked)<initial-minLoss+1) return false;
    const extensions=[];
    for(const i of local(finish,w,h,2)) {
      if(performance.now()>=deadline) return false;
      if(blocked[i] || !local(i,w,h,1).some(j=>blocked[j]===THEIRS)) continue;
      const next=play(blocked,i,THEIRS);
      if(next[i]!==THEIRS || materialScore(next)!==initial) continue;
      const replies=caps(next);
      if(replies.length && replies[0].count>=threat[0].count+Number(long)) extensions.push({next,replies});
    }
    extensions.sort((a,b)=>b.replies.length-a.replies.length || b.replies[0].count-a.replies[0].count);
    if(!extensions.some(c=>forced(c.next,c.replies,depth-1))) return false;
    for(let reply=0;reply<b.length;reply++) {
      if(reply===finish || b[reply]) continue;
      if(performance.now()>=deadline) return false;
      const alt=play(b,reply,OURS);
      if(materialScore(play(alt,finish,THEIRS))>initial-minLoss) return false;
    }
    return true;
  }

  const lastIndex=last[0]+last[1]*w;
  const selectedOwn=enclosed(selected,w,h,OURS),selectedEnemy=enclosed(selected,w,h,THEIRS);
  const pivots=new Set([...local(choice,w,h,1),...local(lastIndex,w,h,2)]);
  for(const pivot of pivots) {
    if(performance.now()>=deadline) break;
    if(selected[pivot] || selectedOwn[pivot]) continue;
    const around=local(pivot,w,h,1);
    if(!around.some(i=>selected[i]===OURS) || !around.some(i=>selected[i]===THEIRS)) continue;
    const prep=play(selected,pivot,THEIRS);
    if(prep[pivot]!==THEIRS || materialScore(prep)!==initial) continue;
    const start=caps(prep);
    if(start.length!==1) continue;
    const save=play(board,pivot,OURS);
    if(save[pivot]!==OURS || materialScore(save)!==initial || caps(save).length
      || reserveMargin(save,w,h)<reserveMargin(selected,w,h)) continue;
    const own=enclosed(save,w,h,OURS),enemy=enclosed(save,w,h,THEIRS);
    if(selectedOwn.some((v,i)=>v && !selectedEnemy[i] && !selected[i] && (!own[i] || enemy[i]))) continue;
    if(forced(prep,start,long?5:3) && holdsAfterBlock(save,w,h,red,initial,deadline)) return pivot;
  }
  return -1;
}

// While comfortably ahead, a string of small cuts is still worth blocking
// if the replacement retains the full reserve and survives every reply.
export function shallowForkDefense(board,w,h,red,last,choice,root,deadline,loss=2) {
  if(!last || !Number.isInteger(choice) || board[choice] || performance.now()>=deadline
    || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const initial=materialScore(board);
  if(initial<8) return -1;
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const selected=play(board,choice,OURS);
  if(selected[choice]!==OURS || materialScore(selected)!==initial) return -1;
  const own=enclosed(selected,w,h,OURS),enemy=enclosed(selected,w,h,THEIRS);
  const threats=(b,zone)=>captureMoves(b,w,h,THEIRS,OURS,zone,red);
  if(threats(selected,own).length) return -1;
  const fork=(b,i)=>{
    const p=play(b,i,THEIRS);
    if(p[i]!==THEIRS || materialScore(p)!==initial) return false;
    const ends=threats(p,enclosed(p,w,h,OURS)).filter(c=>c.count>=loss)
      .sort((a,b)=>b.count-a.count).slice(0,5).map(c=>c.index);
    if(ends.length<2) return false;
    return proveForkGain(p,THEIRS,ends,play,deadline,loss)===loss;
  };
  const pivotOrder=new Set([...local(choice,w,h,1),...local(last[0]+last[1]*w,w,h,2)]);
  for(const pivot of pivotOrder) {
    if(performance.now()>=deadline) break;
    if(selected[pivot] || own[pivot] || !local(pivot,w,h,1).some(i=>selected[i]===THEIRS)) continue;
    if(!fork(selected,pivot)) continue;
    const save=play(board,pivot,OURS);
    if(save[pivot]!==OURS || materialScore(save)!==initial
      || reserveMargin(save,w,h)<reserveMargin(selected,w,h)) continue;
    const ourSave=enclosed(save,w,h,OURS),theirSave=enclosed(save,w,h,THEIRS);
    if(own.some((v,i)=>v && !enemy[i] && !selected[i] && (!ourSave[i] || theirSave[i]))
      || threats(save,ourSave).length) continue;
    let danger=false;
    for(let reply=0;reply<save.length;reply++) {
      if(performance.now()>=deadline) return -1;
      if(save[reply] || ourSave[reply] || !local(reply,w,h,1).some(i=>save[i]===THEIRS)) continue;
      if(fork(save,reply)){danger=true;break;}
    }
    if(!danger && holdsAfterBlock(save,w,h,red,initial,deadline)) return pivot;
  }
  return -1;
}

import { applyMove, captureMoves, enclosed, materialScore } from './index.js';
import { finishCuts } from './finish-cuts-v6.js';

const OURS=1, THEIRS=2;

// An exact threshold check, but shares the cut traversal across all quiet
// defenses. Tactical defenses still use the full rules including revivals.
export function forcesLadderLoss(board,width,height,red,ends,floor,deadline) {
  if(ends.length<2)return false;
  const own=enclosed(board,width,height,OURS), enemy=enclosed(board,width,height,THEIRS);
  const settled=board.every((v,i)=>!v||((v===1||v===3)?(v===3)===Boolean(enemy[i]):(v===4)===Boolean(own[i])));
  const endings=ends.filter(j=>board[j]===0
    &&materialScore(applyMove(board,j,width,height,THEIRS,OURS,own,red).board)<=floor).slice(0,8);
  if(endings.length<2)return false;
  const cuts=finishCuts(board,width,OURS,endings);
  const tactical=new Set(captureMoves(board,width,height,OURS,THEIRS,enemy,red).map(m=>m.index));
  for(let i=0;i<board.length;i++){
    if(board[i])continue;
    if(performance.now()>=deadline)return false;
    if(settled&&!tactical.has(i)&&endings.some((j,bit)=>i!==j&&!own[j]&&(enemy[i]||!(cuts[i]&(1<<bit)))))continue;
    const after=applyMove(board,i,width,height,OURS,THEIRS,enemy,red).board;
    if(!endings.some(j=>!after[j]&&materialScore(applyMove(after,j,width,height,THEIRS,OURS,undefined,red).board)<=floor))return false;
  }
  return performance.now()<deadline;
}

// A reply without a capture leaves the defenders' old walls in place. The
// opposing stone either survives or dies in the existing friendly territory.
export function makeLadderReplies(board,width,height,red) {
  const own=enclosed(board,width,height,OURS), enemy=enclosed(board,width,height,THEIRS);
  const settled=board.every((v,i)=>!v||((v===1||v===3)?(v===3)===Boolean(enemy[i]):(v===4)===Boolean(own[i])));
  const tactical=settled?new Set(captureMoves(board,width,height,THEIRS,OURS,own,red).map(m=>m.index)):null;
  const score=materialScore(board);
  return i=>{
    if(!tactical||tactical.has(i)){
      const next=applyMove(board,i,width,height,THEIRS,OURS,own,red).board;
      return {board:next,ours:enclosed(next,width,height,OURS),score:materialScore(next)};
    }
    const next=board.slice();
    next[i]=own[i]?4:THEIRS;
    return {board:next,ours:own,score:score+Number(next[i]===4)};
  };
}

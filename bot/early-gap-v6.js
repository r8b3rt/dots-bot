import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';
import { finishCuts } from './finish-cuts-v6.js';

const OURS = 1, THEIRS = 2;
const quietBoard = (p, ours, theirs) => p.every((v,i)=>!v ||
  ((v===1||v===3)?(v===3)===Boolean(theirs[i]):(v===4)===Boolean(ours[i])));

/** Verify a serious fork on the active front before trading quiet moves. */
export function earlyGapBlock(board,width,height,red,scan,last,deadline,proofDeadline=deadline) {
  const size=board.length;
  const starting=materialScore(board);
  const own=scan.masks[OURS], enemy=scan.masks[THEIRS];
  if (!last || !quietBoard(board,own,enemy) || scan.captures[OURS].length || scan.captures[THEIRS].length) return -1;
  const retain=reserveMargin(board,width,height), target=starting-6;
  const near= i => Math.max(Math.abs(i%width-last[0]),Math.abs(Math.floor(i/width)-last[1]));
  const play=(p,i,c,mask)=>applyMove(p,i,width,height,c,3-c,mask,red).board;
  const danger=(p,mask)=>captureMoves(p,width,height,THEIRS,OURS,mask,red);
  const adjacent = (p,i,needsContact = true) => {
    const x=i%width,y=Math.floor(i/width);
    let enemy=0,ours=0;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      if((!dx&&!dy)||x+dx<0||x+dx>=width||y+dy<0||y+dy>=height)continue;
      enemy+=Number(p[i+dx+dy*width]===THEIRS);
      ours+=Number(p[i+dx+dy*width]===OURS);
    }
    return enemy>=1&&(!needsContact||ours>0);
  };
  const sets=[];
  // On a quiet root these enemy placements neither kill nor revive a wall.
  for(let y=Math.max(0,last[1]-3);y<Math.min(height,last[1]+4);y++){
    for(let x=Math.max(0,last[0]-3);x<Math.min(width,last[0]+4);x++){
      const i=y*width+x;
      if(performance.now()>=deadline)return -1;
      if(board[i]||own[i]||enemy[i]||!adjacent(board,i))continue;
      const virtual=board.slice();
      virtual[i]=THEIRS;
      const endings=danger(virtual,own).filter(m=>m.count>=6);
      if(endings.length>=2)sets.push({i,rank:endings[1].count});
    }
  }
  sets.sort((a,b)=>b.rank-a.rank||near(a.i)-near(b.i));
  // An empty scout has no extra cost. Only commit the proof slice after
  // a serious, independently blockable candidate was actually found.
  const until=proofDeadline;
  for(const {i} of sets){
    if(performance.now()>=until)return -1;
    const prepared=play(board,i,THEIRS,own);
    const defenders=enclosed(prepared,width,height,OURS);
    const enemyWall=enclosed(prepared,width,height,THEIRS);
    if(!quietBoard(prepared,defenders,enemyWall))continue;
    const endings=danger(prepared,defenders).map(m=>m.index)
      .filter(j=>materialScore(play(prepared,j,THEIRS,defenders))<=target).slice(0,8);
    if(endings.length<2)continue;
    const active=new Set(captureMoves(prepared,width,height,OURS,THEIRS,enemyWall,red).map(m=>m.index));
    const cuts=finishCuts(prepared,width,OURS,endings);
    let proof=true;
    for(const response of scan.free){
      if(response===i)continue;
      if(performance.now()>=until)return -1;
      const settled=!active.has(response);
      if(settled&&endings.some((j,bit)=>j!==response&&!defenders[j]
        &&(enemyWall[response]||!(cuts[response]&(1<<bit))))) continue;
      const next=play(prepared,response,OURS,enemyWall);
      const nextOwn=enclosed(next,width,height,OURS);
      if(!endings.some(j=>j!==response&&materialScore(play(next,j,THEIRS,nextOwn))<=target)){
        proof=false;break;
      }
    }
    if(!proof)continue;
    const blocked=play(board,i,OURS,enemy);
    if(blocked[i]!==OURS||materialScore(blocked)<starting||reserveMargin(blocked,width,height)<retain)continue;
    const territory=enclosed(blocked,width,height,OURS);
    if(danger(blocked,territory).length)continue;
    let safe=true;
    const virtual=blocked.slice();
    // Require that every next preparation is blockable without losing
    // material. On a settled quiet root a non-capturing placement is exact.
    for(const reply of scan.free){
      if(performance.now()>=until)return -1;
      if(reply===i||territory[reply]||!adjacent(blocked,reply,false))continue;
      virtual[reply]=THEIRS;
      const threat=danger(virtual,territory);
      if(threat.length>1){safe=false;virtual[reply]=0;break;}
      if(threat.length){
        const ending=threat[0].index;
        const defense=play(virtual,ending,OURS);
        if(materialScore(defense)<starting||danger(defense,enclosed(defense,width,height,OURS)).length){
          safe=false;virtual[reply]=0;break;
        }
      }
      virtual[reply]=0;
    }
    if(safe&&performance.now()<until)return i;
  }
  return -1;
}

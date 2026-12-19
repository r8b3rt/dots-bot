import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';
import { proveForkGain } from './fork-defense.js';
import { scanField, analyzeReserve } from './reserve-v6.js';

const OURS=1, THEIRS=2;
function settled(p,own,enemy){
  return p.every((v,i)=>!v||((v===1||v===3)?(v===3)===Boolean(enemy[i]):(v===4)===Boolean(own[i])));
}

// Find a quiet preparation with at least two genuinely independent
// capture endings. A favorable-looking scout is not proof: every legal
// opposing move, including a capture far from the attack, must be checked.
export function doubleFrontAttack(board,w,h,red,scan,deadline,proofDeadline=deadline) {
  const size=board.length, available=scan.free.length;
  const minGain=Math.max(4,Math.min(7,Math.floor(Math.sqrt(size)/4)));
  if(available*6<size||available*5>4*size||materialScore(board)>25||materialScore(board)<-25)return -1;
  const own=scan.masks[OURS],enemy=scan.masks[THEIRS];
  if(!scan.captures[OURS].length||scan.captures[OURS].length>2||scan.captures[OURS][0].count>2
    ||scan.captures[THEIRS].length||!settled(board,own,enemy))return -1;
  const immediate=new Set(scan.captures[OURS].map(m=>m.index));
  const candidates=[];
  for(const i of scan.free){
    if(own[i]||enemy[i]||immediate.has(i))continue;
    const x=i%w,y=Math.floor(i/w);
    let allied=0,opposing=0;
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
      if((!dx&&!dy)||x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;
      const v=board[i+dy*w+dx];
      if(v===OURS&&Math.abs(dx)<=1&&Math.abs(dy)<=1)allied++;
      if(v===THEIRS)opposing++;
    }
    if(allied&&opposing>=2)candidates.push({i,priority:5*Math.min(allied,3)+Math.min(opposing,9)});
  }
  candidates.sort((a,b)=>b.priority-a.priority||a.i-b.i);
  const base=materialScore(board), target=base+minGain;
  let reserve=reserveMargin(board,w,h);
  const virtual=board.slice(), selected=[];
  for(const {i} of candidates){
    if(performance.now()>=deadline)break;
    virtual[i]=OURS;
    const ends=captureMoves(virtual,w,h,OURS,THEIRS,enemy,red);
    virtual[i]=0;
    if((ends[1]?.count??0)>=minGain)selected.push({i,ends,rank:ends[1].count});
  }
  selected.sort((a,b)=>b.rank-a.rank||a.i-b.i);
  if(!selected.length)return -1;
  // Do not defer a capture unless a real reply shows that taking it now
  // cannot guarantee the same two-turn gain.
  for(const {index} of scan.captures[OURS]){
    const taken=applyMove(board,index,w,h,OURS,THEIRS,enemy,red).board;
    reserve=Math.max(reserve,reserveMargin(taken,w,h));
    const mask=enclosed(taken,w,h,OURS);
    let refuted=false;
    for(const j of scan.free){
      if(j===index)continue;
      if(performance.now()>=proofDeadline)return -1;
      const reply=applyMove(taken,j,w,h,THEIRS,OURS,mask,red).board;
      const score=materialScore(reply), against=enclosed(reply,w,h,THEIRS);
      if(score>=target)continue;
      if(!captureMoves(reply,w,h,OURS,THEIRS,against,red).some(m=>
        materialScore(applyMove(reply,m.index,w,h,OURS,THEIRS,against,red).board)>=target)){
        refuted=true;
        break;
      }
    }
    if(!refuted)return -1;
  }
  // Large quiet pools are not interchangeable under red-first capture
  // order. Use the exact reserve evaluator as an additional veto only
  // for red attacks that survive their material proof. A blue placement
  // cannot use the red-first escape; keep the validated blue search path.
  const expires=Symbol('reserve check expired');
  const check=()=>{if(performance.now()>=proofDeadline)throw expires;};
  let stableBefore;
  const retained=(p)=>{
    check();
    const profile=analyzeReserve(p,w,h,red,scanField(p,w,h,red),check);
    return profile.sides[OURS].retained;
  };
  const retainsReserve=(p)=>{
    try {
      if(stableBefore===undefined) {
        stableBefore=retained(board);
        for(const {index} of scan.captures[OURS]) {
          stableBefore=Math.max(stableBefore,retained(applyMove(board,index,w,h,OURS,THEIRS,enemy,red).board));
        }
      }
      return retained(p)>=stableBefore;
    } catch(err) {
      if(err===expires)return false;
      throw err;
    }
  };
  for(const {i,ends} of selected){
    if(performance.now()>=proofDeadline)break;
    const prepared=applyMove(board,i,w,h,OURS,THEIRS,enemy,red).board;
    if(prepared[i]!==OURS||materialScore(prepared)<base||reserveMargin(prepared,w,h)<reserve)continue;
    const defender=enclosed(prepared,w,h,OURS);
    let safe=true;
    for(const {index} of captureMoves(prepared,w,h,THEIRS,OURS,defender,red)){
      if(performance.now()>=proofDeadline)return -1;
      const reply=applyMove(prepared,index,w,h,THEIRS,OURS,defender,red).board;
      if(materialScore(reply)<base||reserveMargin(reply,w,h)<reserve){safe=false;break;}
    }
    if(!safe)continue;
    const options=ends.slice(0,8).map(move=>move.index);
    const needed=target-materialScore(prepared);
    if (needed <= 0) continue;
    const gain=proveForkGain(prepared,OURS,options,(p,j,color)=>
      applyMove(p,j,w,h,color,3-color,undefined,red).board,proofDeadline,needed);
    if (gain === needed && (red === THEIRS ||
      (retainsReserve(prepared) && performance.now() < proofDeadline))) return i;
  }
  return -1;
}

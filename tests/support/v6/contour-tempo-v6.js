import {applyMove,captureMoves,enclosed,materialScore,reserveMargin} from './index.js';
import {enclosureCuts} from './frontier-cut-v6.js';
import {twoGapRisk} from './two-gap-defense-v6.js';
const OWN=1,FOE=2;
const lost=b=>b.reduce((n,x)=>n+Number(x===3),0);
const danger=plans=>Math.max(0,...plans.map(p=>p.count/(p.cut.length-0.5)));

// Contour threat-space lookahead. A two-gap wall can already be too late:
// an extension can turn the direct block into a new victim and create two
// endings. Compare the next hostile frontier move, not just today's gaps.
// Forcing counter-attacks are evaluated using the actual capture response.
// This is a bounded tactical search, not an exhaustive game-value proof.
export function guardContourTempo(board,w,h,red,choice,root,last,deadline){
  const occupied=board.length-root.free.length,scale=Math.sqrt(board.length),material=materialScore(board);
  if(board.length<100||board.length>1024||occupied<Math.max(12,scale*0.75)||occupied>board.length*0.57||
    material>6||lost(board)>3||board[choice]||root.captures[OWN].length||root.captures[FOE].length||
    performance.now()>=deadline)return -1;
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,w,h,c,3-c,enclosed(b,w,h,3-c),red);
  const cuts=b=>enclosureCuts(b,w,h,red,deadline,5,3);
  const reserve=reserveMargin(board,w,h),base=play(board,choice,OWN),baseReserve=reserveMargin(base,w,h);
  if(base[choice]!==OWN||materialScore(base)!==material||lost(base)>lost(board)||caps(base,FOE).length)return -1;
  const oldAttack=caps(base,OWN)[0]?.count??0;
  // Do not exchange an existing forcing continuation for speculative defense.
  if(oldAttack>=2)return -1;
  const rootPlans=cuts(board),basePlans=cuts(base);
  if(!rootPlans||!basePlans||!rootPlans.some(p=>p.count>=3&&p.cut.length<=3)||!basePlans.length)return -1;
  const risk=b=>twoGapRisk(b,w,h,red,deadline,3,true);
  const baseRisk=risk(base);if(!baseRisk||baseRisk.peak>=3)return -1; // established two-gap threats belong to the exact earlier defenders
  const baseOwn=enclosed(base,w,h,OWN),baseFoe=enclosed(base,w,h,FOE);
  const preserve=(b,i,own,foe)=>b[i]===OWN&&materialScore(b)>=material&&lost(b)<=lost(board)&&
    reserveMargin(b,w,h)>=Math.max(reserve,baseReserve)&&
    !root.masks[OWN].some((v,j)=>v&&!root.masks[FOE][j]&&!board[j]&&j!==i&&(!own[j]||foe[j]))&&
    !baseOwn.some((v,j)=>v&&!baseFoe[j]&&!base[j]&&j!==i&&(!own[j]||foe[j]));
  // Score the opponent's most dangerous representative frontier reply.
  // Include all critical cells of the two strongest contours and our
  // actual closing moves. A direct capture is simulated, never assumed.
  const forecast=(b,plans)=>{
    const attack=caps(b,OWN),replies=new Set([...plans.slice().sort((a,z)=>z.count/(z.cut.length-.5)-a.count/(a.cut.length-.5)).slice(0,2).flatMap(p=>p.cut),
      ...attack.slice(0,3).map(p=>p.index)]);
    let worst=danger(plans);
    for(const j of replies){
      if(performance.now()>=deadline)return null;
      if(b[j])continue;
      const next=play(b,j,FOE);if(next[j]!==FOE)continue;
      const nextPlans=cuts(next);if(!nextPlans)return null;
      let v=danger(nextPlans)+Math.max(0,material-materialScore(next))*2;
      for(const finish of caps(next,OWN).slice(0,2)){
        if(performance.now()>=deadline)return null;
        const taken=play(next,finish.index,OWN);
        if(taken[finish.index]!==OWN||lost(taken)>lost(next))continue;
        const residual=cuts(taken);if(!residual)return null;
        const price=Math.max(0,(caps(taken,FOE)[0]?.count??0));
        v=Math.min(v,danger(residual)+2*Math.max(0,material-materialScore(taken))+price-
          Math.min(3,Math.max(0,materialScore(taken)-material))*.35);
      }
      worst=Math.max(worst,v);
    }
    return worst;
  };
  const oldWorst=forecast(base,basePlans);if(oldWorst===null)return -1;
  const ordered=rootPlans.slice().sort((a,b)=>danger([b])-danger([a]));
  // Only moves derived from geometry, no position-specific book entries.
  const candidates=new Set(ordered.slice(0,3).flatMap(p=>p.cut));
  let best=-1,bestScore=oldWorst,bestAttack=oldAttack;
  for(const i of candidates){
    if(performance.now()>=deadline)break;
    if(i===choice||board[i])continue;
    const save=play(board,i,OWN),own=enclosed(save,w,h,OWN),foe=enclosed(save,w,h,FOE);
    if(!preserve(save,i,own,foe)||caps(save,FOE).length)continue;
    const plans=cuts(save);if(!plans)break;
    if(danger(plans)>danger(basePlans)+.001)continue;
    const nextRisk=risk(save);if(!nextRisk)break;
    if(nextRisk.peak>baseRisk.peak||nextRisk.burden>baseRisk.burden)continue;
    const attack=caps(save,OWN)[0]?.count??0;
    if(attack<oldAttack)continue;
    const score=forecast(save,plans);if(score===null)break;
    // Require a genuine improvement in the worst projected threat; a newly
    // created two-dot threat can break a tie if no defensive metric worsens.
    if(score>oldWorst-.35&&!(attack>=oldAttack+2&&score<=oldWorst+.001))continue;
    if(best<0||score<bestScore-.001||Math.abs(score-bestScore)<.001&&attack>bestAttack){
      best=i;bestScore=score;bestAttack=attack;
    }
  }
  return best;
}

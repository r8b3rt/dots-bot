import {applyMove,enclosed,materialScore,reserveMargin,captureMoves} from './index.js';
import {anchorDistances,strategicContours,flip} from './strategic-contours-v6.js';

const OWN=1,FOE=2;
const loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
const utility=p=>(p.count+.12*p.pool)/(p.cut.length+.5);
const order=ps=>ps.slice().sort((a,b)=>utility(b)-utility(a)||a.cut.length-b.cut.length||b.count-a.count);
const peak=ps=>Math.max(0,...ps.map(utility));

// A score for each living victim, rather than only the single largest cut.
// Distinct threats remain visible when an unrelated large cut dominates.
export function contourExposure(plans,targets){
  const per=new Map();
  for(const p of plans)for(const v of p.victims){
    per.set(v,Math.max(per.get(v)||0,1/Math.pow(p.cut.length,1.5)));
  }
  return Array.from(targets??per.keys()).reduce((s,v)=>s+(per.get(v)||0),0);
}
function profile(board,w,h,red,deadline,gaps){
  const defend=strategicContours(board,w,h,red,deadline,gaps,3);
  if(!defend)return null;
  const attack=strategicContours(flip(board),w,h,3-red,deadline,gaps,3);
  if(!attack)return null;
  return {defend:order(defend),attack:order(attack)};
}
function defenseValue(p,targets){
  return 1.65*peak(p.defend)+.62*contourExposure(p.defend,targets)+.24*contourExposure(p.defend);
}
function attackValue(p){return .8*peak(p.attack)+.30*contourExposure(p.attack);}
function debt(b,w,h,targets){
  const d=anchorDistances(b,w,h,OWN);
  return targets.reduce((n,i)=>n+(b[i]===OWN?Math.min(15,d[i]):15),0);
}
function preserves(a,base,b,w,h,i){
  if(a[i]!==OWN||loss(a)>loss(b)||materialScore(a)<materialScore(base)||reserveMargin(a,w,h)<reserveMargin(base,w,h))return false;
  const own=enclosed(a,w,h,OWN),foe=enclosed(a,w,h,FOE);
  for(const pos of [b,base]){
    const o=enclosed(pos,w,h,OWN),e=enclosed(pos,w,h,FOE);
    for(let k=0;k<pos.length;k++)if(!pos[k]&&k!==i&&o[k]&&!e[k]&&(!own[k]||foe[k]))return false;
  }
  return true;
}
export function inspectContourRace(board,w,h,red,root,deadline){
  const n=board.length,occupied=n-root.free.length;
  if(n<100||n>1024||occupied<12||occupied>n*.78||root.captures[OWN].length||root.captures[FOE].length)return null;
  const gaps=Math.min(7,Math.max(5,Math.ceil(Math.sqrt(n)/4)));
  const p=profile(board,w,h,red,deadline,gaps);
  if(!p)return null;
  const major=p.defend.filter(q=>q.count>=Math.max(5,Math.floor(Math.sqrt(n)/4)+1)&&q.cut.length<=5);
  if(!major.length)return null;
  const lead=materialScore(board),reserve=reserveMargin(board,w,h),scale=Math.sqrt(n);
  // Modest distant contours must not disturb a mature waiting advantage.
  if(lead>=0&&reserve>=scale*.5&&major.every(q=>q.count<=Math.max(lead,reserve)*.5))return null;
  const targets=[...new Set(major.flatMap(q=>q.victims))];
  return {p,gaps,targets,major};
}
// Search the race as a root portfolio, not a series of opponent-specific
// exceptions. Candidate generation includes every leading cut family and
// actual orthogonal escape routes, even remote connecting cells.
export function chooseContourRace(board,w,h,red,choice,root,plan,deadline){
  if(!plan||board[choice]||performance.now()>=deadline)return -1;
  const {p,gaps,targets,major}=plan,mat=materialScore(board);
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const captures=(b,c)=>captureMoves(b,w,h,c,3-c,enclosed(b,w,h,3-c),red);
  const base=play(board,choice,OWN);
  if(base[choice]!==OWN||materialScore(base)!==mat||loss(base)>loss(board)||captures(base,FOE).length)return -1;
  const originalThreats=captures(base,OWN);
  // Preserve a massive forcing counter-threat; its exact point and reply
  // were already selected by the tactical engine.
  if((originalThreats[0]?.count??0)>=Math.max(12,Math.sqrt(board.length)*.6))return -1;
  const bp=profile(base,w,h,red,deadline,gaps);if(!bp)return -1;
  const baseDebt=debt(base,w,h,targets),baseDanger=defenseValue(bp,targets),baseAttack=attackValue(bp);
  const safe=(a,i)=>preserves(a,base,board,w,h,i)&&captures(a,FOE).length===0;
  const rootDebt=debt(board,w,h,targets);
  // Scan all legal anchor steps without running a graph cut on each. A move
  // on a remote short route may save an entire orthogonal chain.
  const anch=[];
  for(const i of root.free){
    if(performance.now()>=deadline)return -1;
    if(root.masks[FOE][i]||root.masks[OWN][i])continue;
    const trial=board.slice();trial[i]=OWN;
    const value=rootDebt-debt(trial,w,h,targets);
    if(value>0)anch.push({i,value});
  }
  anch.sort((a,b)=>b.value-a.value||a.i-b.i);
  const candidateWeights=new Map();
  const add=(i,s)=>candidateWeights.set(i,(candidateWeights.get(i)||0)+s);
  for(const q of major.slice(0,8))for(const i of q.cut)add(i,utility(q));
  for(const q of p.attack.slice(0,3))for(const i of q.cut)add(i,utility(q)*.7);
  for(const x of anch.slice(0,8))add(x.i,x.value/Math.max(2,targets.length)*3);
  const idx=[...candidateWeights].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,20).map(x=>x[0]);
  // Use one complete direct-reply comparison for both baseline and contender.
  // Single unforced attack threats are discounted by the legal block response.
  const evaluate=(a,prof)=>{
    const immediate=captures(a,OWN);
    const replies=new Set([...prof.defend.slice(0,2).flatMap(q=>q.cut),
      ...prof.attack.slice(0,1).flatMap(q=>q.cut),...immediate.slice(0,3).map(q=>q.index)]);
    const ranks=[...replies].filter(j=>!a[j]).map(j=>{
      const after=play(a,j,FOE);
      const d=debt(after,w,h,targets);
      const lossDelta=mat-materialScore(after);
      const own=captures(after,OWN)[0]?.count??0;
      const direct=captures(after,FOE)[0]?.count??0;
      return {j,after,rank:lossDelta*25+direct*.6-own*.4+d*.04};
    }).sort((a,b)=>b.rank-a.rank||a.j-b.j);
    // Always include the actual block of the strongest offensive closure,
    // even if its geometry does not otherwise look dangerous.
    const probes=ranks.slice(0,4);
    if(immediate.length){const block=ranks.find(q=>q.j===immediate[0].index);if(block&&!probes.includes(block))probes.push(block);}
    let worstDanger=defenseValue(prof,targets)+.06*debt(a,w,h,targets); let floorAttack=attackValue(prof); let worst=worstDanger-floorAttack*.38;
    for(const {after} of probes){
      if(performance.now()>=deadline)return null;
      const v=profile(after,w,h,red,deadline,gaps);if(!v)return null;
      const gain=Math.max(0,mat-materialScore(after)),counter=captures(after,OWN)[0]?.count??0;
      const danger=defenseValue(v,targets)+.06*debt(after,w,h,targets)+gain*12; const attack=attackValue(v)+counter*.9; worstDanger=Math.max(worstDanger,danger); floorAttack=Math.min(floorAttack,attack); const cost=danger-attack*.38;
      worst=Math.max(worst,cost);
    }
    return {worst,worstDanger,floorAttack};
  };
  const shortlist=[];
  const now=performance.now(),cutoff=now+(deadline-now)*.56;
  for(const i of idx){
    if(performance.now()>=cutoff)break;
    if(i===choice||board[i])continue;
    const a=play(board,i,OWN);if(!safe(a,i))continue;
    const ap=profile(a,w,h,red,deadline,gaps);if(!ap)break;
    const d=defenseValue(ap,targets),atk=attackValue(ap),ad=debt(a,w,h,targets);
    const dangerGain=baseDanger-d,anchorGain=baseDebt-ad;
    const s=dangerGain+.09*anchorGain+.32*(atk-baseAttack);
    if(atk<baseAttack-.6&&dangerGain<2.6)continue; if(s>=.40&&dangerGain>=-.15&&(dangerGain>=.45||anchorGain>=Math.max(3,targets.length*.18)))shortlist.push({i,a,ap,s,d,ad,atk});
  }
  if(!shortlist.length)return -1;
  shortlist.sort((a,b)=>b.s-a.s||a.i-b.i);
  if(performance.now()>=deadline)return -1;
  const old=evaluate(base,bp);if(old===null)return -1;
  // Never trade away an actual, independently proved fork. The alternative
  // must survive both the opponent's capture and its actual blocking reply.
  for(const q of shortlist.slice(0,3)){
    if(performance.now()>=deadline)break;
    const nn=evaluate(q.a,q.ap);if(nn===null)break;
    if(old.worst-nn.worst<.45)continue; if(nn.floorAttack<old.floorAttack-.25&&old.worstDanger-nn.worstDanger<1.6)continue;
    const candidateThreats=captures(q.a,OWN);
    if(originalThreats.length>=2&&candidateThreats.length<2)continue;

    return q.i;
  }
  return -1;
}

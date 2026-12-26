import {applyMove,enclosed,materialScore,reserveMargin,captureMoves} from './index.js';
import {twoGapRisk} from './two-gap-defense-v6.js';
import {strategicContours,anchorDistances,flip} from './strategic-contours-v6.js';
const OWN=1,FOE=2;
const loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
const utility=p=>(p.count+.12*p.pool)/(p.cut.length+.5);
const ordered=ps=>ps.slice().sort((a,b)=>utility(b)-utility(a)||b.count-a.count);
const peak=ps=>Math.max(0,...ps.map(utility));
const playAt=(b,i,w,h,red,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;

// Wide-front strategy: group cut families (including alternative cuts),
// physical grounding, and two-sided large contours. Search beyond the
// immediate tactical horizon even when already behind on captured points.
export function guardStrategicPerimeter(board,w,h,red,choice,root,deadline){
  const n=board.length,occupied=n-root.free.length,scale=Math.sqrt(n),mat=materialScore(board),reserve=reserveMargin(board,w,h);
  // In a developed secure lead, established exact reserve play is stronger.
  // Late close games likewise keep the proven deep tactical continuations;
  // the wide-front planner is most useful early or in a substantial deficit.
  if(mat>=Math.max(6,scale/3)&&reserve>=scale/2||occupied>n*.40&&mat> -scale/4)return -1;
  if(n<100||n>1024||occupied<Math.max(12,scale*.65)||occupied>n*.65||board[choice]||
    root.captures[OWN].length||root.captures[FOE].length||performance.now()>=deadline)return -1;
  const play=(b,i,c)=>playAt(b,i,w,h,red,c);
  const caps=(b,c)=>captureMoves(b,w,h,c,3-c,enclosed(b,w,h,3-c),red);
  const maxGaps=Math.min(12,Math.ceil(scale/2)),minVictims=Math.max(3,Math.floor(scale/5)-1);
  const defense=b=>strategicContours(b,w,h,red,deadline,maxGaps,minVictims);
  const offense=b=>strategicContours(flip(b),w,h,3-red,deadline,maxGaps,minVictims);
  const base=play(board,choice,OWN),oldOwn=enclosed(base,w,h,OWN),oldFoe=enclosed(base,w,h,FOE);
  if(base[choice]!==OWN||materialScore(base)!==mat||loss(base)>loss(board)||caps(base,FOE).length)return -1;
  const oldAttack=caps(base,OWN)[0]?.count??0;
  if(oldAttack>=2)return -1;
  const initial=defense(board),baseline=defense(base),rattack=offense(board),battack=offense(base);
  if(!initial||!baseline||!rattack||!battack)return -1;
  const major=occupied<=2*scale?Math.max(3,Math.floor(scale/5)-1):Math.max(5,Math.ceil(scale/4));
  const defensive=ordered(initial).filter(p=>p.count>=major&&p.cut.length<=Math.min(7,maxGaps));
  const attacking=ordered(rattack).filter(p=>p.count>=major&&p.cut.length<=Math.min(8,maxGaps));
  if(!defensive.length&&!attacking.length)return -1;
  const oldRisk=peak(baseline),oldOffense=peak(battack);
  const threats=new Set(defensive.slice(0,3).flatMap(p=>p.victims));
  const baseDist=anchorDistances(base,w,h,OWN),rootDist=anchorDistances(board,w,h,OWN);
  const initialReserve=reserveMargin(board,w,h),baseReserve=reserveMargin(base,w,h);
  const riskThreshold=mat>=0?1:3;
  const baseRisk=twoGapRisk(base,w,h,red,deadline,riskThreshold,true);if(!baseRisk)return -1;
  // Do not compete with the exact two-gap defenders when ahead; here the
  // aim is to interrupt a growing outer ring before a fork is established.
  if(baseRisk.peak>=3&&mat>=0)return -1;
  const safe=(a,i)=>{
    if(a[i]!==OWN||loss(a)>loss(board)||materialScore(a)<mat||reserveMargin(a,w,h)<Math.max(initialReserve,baseReserve))return false;
    const o=enclosed(a,w,h,OWN),e=enclosed(a,w,h,FOE);
    return !root.masks[OWN].some((v,j)=>v&&!root.masks[FOE][j]&&!board[j]&&j!==i&&(!o[j]||e[j]))&&
      !oldOwn.some((v,j)=>v&&!oldFoe[j]&&!base[j]&&j!==i&&(!o[j]||e[j]))&&!caps(a,FOE).length;
  };
  const candidates=new Set([...defensive.slice(0,3).flatMap(p=>p.cut),...attacking.slice(0,2).flatMap(p=>p.cut)]);
  // Grounding candidates: actual orthogonal neighbors on a shorter anchor
  // path. Edges are safe only if the connecting chain is continuous.
  const extensions=new Map();
  for(const i of threats){
    const x=i%w,y=Math.floor(i/w);
    for(const j of [x>0?i-1:-1,x<w-1?i+1:-1,y>0?i-w:-1,y<h-1?i+w:-1]){
      if(j<0||board[j]||rootDist[j]>rootDist[i])continue;
      extensions.set(j,(extensions.get(j)??0)+1);
    }
  }
  for(const [j] of [...extensions].sort((a,b)=>b[1]-a[1]||rootDist[a[0]]-rootDist[b[0]]).slice(0,6))candidates.add(j);
  const families=defensive.map(p=>{const members=new Set(p.victims);const value=plans=>Math.max(0,...plans.map(q=>q.victims.reduce((n,j)=>n+Number(members.has(j)),0)/(q.cut.length+.5)));return {value,before:value(initial),after:value(baseline)};}).filter(f=>f.before-f.after>=.30);
  const candidatesEval=[];
  const start=performance.now(),shortlistUntil=start+(deadline-start)*.68;
  for(const i of candidates){
    if(performance.now()>=shortlistUntil)break;
    if(i===choice||board[i])continue;
    const save=play(board,i,OWN);if(!safe(save,i))continue;
    const ds=defense(save);if(!ds)break;
    const risk=peak(ds);
    // Keep every materially improved local threat family, even if an
    // unrelated larger contour dominates the board-wide peak.
    if(families.some(f=>f.value(ds)>f.after+.10))continue;
    // Reject a new imminent or wider net before considering attack.
    if(risk>oldRisk+.001)continue;
    const ats=offense(save);if(!ats)break;
    const attack=peak(ats),im=caps(save,OWN)[0]?.count??0;
    if(im<oldAttack)continue;
    // At a large defensive improvement a small speculative attack cost is
    // acceptable; actual captures and existing waiting territory are not.
    if(attack<oldOffense-.18&&oldRisk-risk<.45)continue;
    const d=anchorDistances(save,w,h,OWN);
    let anchoring=0,ground=0;
    for(const j of threats){
      anchoring+=Math.min(14,baseDist[j])-Math.min(14,d[j]);
      if(d[j]===0&&baseDist[j]>0)ground++;
    }
    const defGain=oldRisk-risk,atkGain=attack-oldOffense;
    const score=defGain*1.5+atkGain+.12*anchoring+.8*ground+.35*(im-oldAttack);
    // Prefer changing a substantial danger or genuinely developing a wide
    // attack, not a cosmetic tie or an unrelated move toward a board edge.
    if(score<.45||defGain<.35&&atkGain<.30&&ground===0&&anchoring<Math.max(3,threats.size*.40))continue;
    candidatesEval.push({i,save,ds,ats,score,im,risk,attack,ground,anchoring});
  }
  candidatesEval.sort((a,b)=>b.score-a.score||b.ground-a.ground||b.im-a.im);
  // Re-evaluate the promising lines under the actual critical responses.
  // Closeable enemy moves and geometrical cuts both enter the reply set.
  // A speculative pool is not credited if every direct block removes it.
  const worst=(b,ds,ats)=>{
    let worstRisk=peak(ds),floorAttack=peak(ats);
    const replies=new Set([...ordered(ds).slice(0,2).flatMap(p=>p.cut),...ordered(ats).slice(0,1).flatMap(p=>p.cut),...caps(b,OWN).slice(0,2).map(p=>p.index)]);
    for(const j of replies){
      if(performance.now()>=deadline)return null;
      if(b[j])continue;
      const after=play(b,j,FOE);
      if(after[j]!==FOE)continue;
      const d=defense(after),a=offense(after);if(!d||!a)return null;
      // Avoid dismissing an opponent's genuine move just because it is not
      // part of our intended enclosure. Material loss is priced directly.
      const cost=Math.max(0,mat-materialScore(after));
      worstRisk=Math.max(worstRisk,peak(d)+2*cost);
      floorAttack=Math.min(floorAttack,peak(a));
    }
    return {worstRisk,floorAttack};
  };
  if(!candidatesEval.length)return -1;
  const old=worst(base,baseline,battack);if(!old)return -1;
  for(const q of candidatesEval.slice(0,4)){
    if(performance.now()>=deadline)break;
    const nr=twoGapRisk(q.save,w,h,red,deadline,riskThreshold,true);if(!nr)break;
    if(nr.peak>baseRisk.peak||nr.burden>baseRisk.burden)continue;
    const next=worst(q.save,q.ds,q.ats);if(!next)break;
    if(next.worstRisk>old.worstRisk+.001)continue;
    if(next.floorAttack<old.floorAttack-.15&&old.worstRisk-next.worstRisk<1)continue;
    if(old.worstRisk-next.worstRisk<.20&&next.floorAttack-old.floorAttack<.15&&q.ground===0&&q.anchoring<Math.max(4,threats.size*.65))continue;
    return q.i;
  }
  return -1;
}

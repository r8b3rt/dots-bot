import {applyMove,enclosed,materialScore,reserveMargin,captureMoves} from './index.js';
import {anchorDistances,strategicContours,flip} from './strategic-contours-v6.js';
const OWN=1,FOE=2;
const losses=b=>b.reduce((n,x)=>n+Number(x===3),0);
const urgency=p=>p.count/(p.cut.length-.35);
const sorted=ps=>ps.slice().sort((a,b)=>urgency(b)-urgency(a)||a.cut.length-b.cut.length||b.count-a.count);
// Keep alternative completion routes, not merely the largest single enclosure.
// A fork is more valuable when no single cell intersects its two cut sets.
export function contourHorizonValue(plans,b,w,h,color){
  const per=new Map(),d=anchorDistances(b,w,h,color),ordered=sorted(plans);
  for(const p of ordered)for(const i of p.victims)per.set(i,Math.max(per.get(i)||0,1/p.cut.length**1.5));
  let burden=0,debt=0;for(const [i,v] of per){burden+=v;debt+=Math.min(15,d[i])*v;}
  let fork=0;
  for(let i=0;i<Math.min(8,ordered.length);i++)for(let j=i+1;j<Math.min(8,ordered.length);j++){
    const a=ordered[i],z=ordered[j];if(a.cut.some(k=>z.cut.includes(k)))continue;
    fork=Math.max(fork,Math.min(urgency(a),urgency(z)));
  }
  return {ordered,peak:urgency(ordered[0]??{count:0,cut:[0]}),burden,debt,fork,value:2*urgency(ordered[0]??{count:0,cut:[0]})+.9*burden+.18*debt+1.25*fork};
}
const add=(m,i,v)=>m.set(i,(m.get(i)||0)+v);
function planCells(plans,limit=8){const cells=new Map();for(const p of plans.slice(0,limit))for(const i of p.cut)add(cells,i,urgency(p));return cells;}
function strongestCells(m,n){return [...m].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,n).map(x=>x[0]);}
export function inspectHorizon(board,w,h,red,root,deadline){
  const count=board.length-root.free.length,mat=materialScore(board);
  if(board.length<100||board.length>1024||count<10||count>board.length*.66||root.captures[OWN].length||root.captures[FOE].length||mat>=5&&reserveMargin(board,w,h)>=4||mat>=20)return null;
  const plans=strategicContours(board,w,h,red,deadline,6,2);if(!plans)return null;
  const dp=contourHorizonValue(plans,board,w,h,OWN);
  // Earlier than the first dangerous fork: an ungrounded group of three is
  // already vulnerable when an enemy line is approaching from two directions.
  const early=count<=board.length*.24;
  if(!plans.some(p=>p.count>=(early?3:4)&&p.cut.length<=(early?5:4)))return null;
  const attacks=strategicContours(flip(board),w,h,3-red,deadline,6,2);if(!attacks)return null;
  const ap=contourHorizonValue(attacks,board,w,h,FOE);
  // Do not change a clearly dominant attack race or established safe lead.
  if(dp.value<ap.value*.55&&ap.peak>=2.4)return null;
  const mainDefense=dp.ordered[0];
  if(dp.value<ap.value*1.35&&ap.ordered.some(p=>p.count>=Math.ceil(Math.sqrt(board.length)/3)&&p.cut.length<=5&&(p.count>=mainDefense.count+2||p.count>=mainDefense.count&&p.cut.length<mainDefense.cut.length||p.count>=mainDefense.count*.75&&p.cut.length+2<=mainDefense.cut.length))&&!dp.ordered.some(p=>p.count>=5&&p.cut.length<=2))return null;
  return {dp,ap,early};
}
export function chooseHorizon(board,w,h,red,choice,root,plan,deadline){
  if(!plan||board[choice]||performance.now()>=deadline)return -1;
  const mat=materialScore(board),oldLoss=losses(board),minReserve=reserveMargin(board,w,h);
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,w,h,c,3-c,enclosed(b,w,h,3-c),red);
  const base=play(board,choice,OWN),baseReserve=reserveMargin(base,w,h);
  if(base[choice]!==OWN||losses(base)>oldLoss||materialScore(base)!==mat||caps(base,FOE).length)return -1;
  const baseThreat=caps(base,OWN);
  // Real gain and verified multi-capture forks are left to the existing engine.
  if(baseThreat.length>=2)return -1;
  const ownB=enclosed(base,w,h,OWN),foeB=enclosed(base,w,h,FOE);
  const safe=(a,i)=>{
    if(a[i]!==OWN||losses(a)>oldLoss||materialScore(a)<mat||reserveMargin(a,w,h)<Math.max(minReserve,baseReserve)||caps(a,FOE).length)return false;
    const o=enclosed(a,w,h,OWN),e=enclosed(a,w,h,FOE);
    return !ownB.some((v,j)=>v&&!foeB[j]&&!base[j]&&j!==i&&(!o[j]||e[j]))&&!root.masks[OWN].some((v,j)=>v&&!root.masks[FOE][j]&&!board[j]&&j!==i&&(!o[j]||e[j]));
  };
  const profile=(b)=>{const d=strategicContours(b,w,h,red,deadline,6,2);if(!d)return null;const a=strategicContours(flip(b),w,h,3-red,deadline,6,2);if(!a)return null;return {d:contourHorizonValue(d,b,w,h,OWN),a:contourHorizonValue(a,b,w,h,FOE)};};
  const bp=profile(base);if(!bp)return -1;
  const weights=planCells(plan.dp.ordered);for(const [i,v] of planCells(plan.ap.ordered,4))add(weights,i,v*.6);
  const targets=[...new Set(plan.dp.ordered.filter(p=>p.cut.length<=5).flatMap(p=>p.victims))];
  const distances=anchorDistances(board,w,h,OWN),anchor=[];
  for(const i of root.free){if(performance.now()>=deadline)return -1;if(root.masks[FOE][i]||root.masks[OWN][i])continue;
    const b=board.slice();b[i]=OWN;const d=anchorDistances(b,w,h,OWN);
    let gain=0;for(const j of targets)gain+=Math.min(15,distances[j])-Math.min(15,d[j]);
    if(gain>0)anchor.push({i,gain});}
  anchor.sort((a,b)=>b.gain-a.gain||a.i-b.i);for(const q of anchor.slice(0,6))add(weights,q.i,q.gain/Math.max(1,targets.length)*2);
  const candidates=strongestCells(weights,14),rank=(p,b)=>p.d.value-p.a.value*.25-Math.min(1,caps(b,OWN)[0]?.count??0)*.35;
  const baseRank=rank(bp,base),short=[];
  const start=performance.now(),shortEnd=start+(deadline-start)*.55;
  for(const i of candidates){if(performance.now()>=shortEnd)break;if(i===choice||board[i])continue;const a=play(board,i,OWN);if(!safe(a,i))continue;const p=profile(a);if(!p)break;
    const s=rank(p,a);if(s<baseRank-.25||p.d.value<bp.d.value-.9)short.push({i,a,p,s});}
  short.sort((a,b)=>a.s-b.s||a.i-b.i);if(!short.length)return -1;
  // Counterplay is evaluated after the enemy actually chooses a gap or
  // blocks our strongest attack. A speculative attack is not certain gain.
  const worst=(a,p)=>{const wm=planCells(p.d.ordered,5),attack=caps(a,OWN);for(const q of attack.slice(0,2))add(wm,q.index,1000);
    const replies=strongestCells(wm,4);let danger=p.d.value,offense=p.a.value;
    for(const j of replies){if(performance.now()>=deadline)return null;if(a[j])continue;const x=play(a,j,FOE);const pp=profile(x);if(!pp)return null;
      const killed=Math.max(0,losses(x)-oldLoss);let cost=pp.d.value+12*killed;
      // Actual immediate counter-capture can break an encircling wall.
      for(const q of caps(x,OWN).slice(0,1)){if(performance.now()>=deadline)return null;const y=play(x,q.index,OWN);if(losses(y)>oldLoss||materialScore(y)<mat)continue;const d=strategicContours(y,w,h,red,deadline,6,2);if(!d)return null;cost=Math.min(cost,contourHorizonValue(d,y,w,h,OWN).value-Math.min(6,materialScore(y)-mat));}
      danger=Math.max(danger,cost);offense=Math.min(offense,pp.a.value);
    }return {danger,offense,value:danger-offense*.25};};
  const old=worst(base,bp);if(!old)return -1;
  for(const q of short.slice(0,3)){if(performance.now()>=deadline)break;const next=worst(q.a,q.p);if(!next)break;
    if(next.danger>old.danger-.65||next.value>old.value-.45)continue;
    if(next.offense<old.offense-1&&old.danger-next.danger<2)continue;
    return q.i;
  }return -1;
}

// Once the controlled territory is secure, an unnecessary incursion into a
// nearly closed hostile pocket can turn a winning position into a loss. A
// grounded extension is genuinely immune to capture, not just close to edge.
export function guardGroundedLead(board,w,h,red,choice,root,deadline){
  const mat=materialScore(board),reserve=reserveMargin(board,w,h),occupied=board.length-root.free.length;
  if(mat<Math.max(5,Math.sqrt(board.length)*.25)||reserve<4||occupied<board.length*.25||occupied>board.length*.8||board[choice]||root.captures[OWN].length||root.captures[FOE].length||performance.now()>=deadline)return -1;
  const play=(b,i)=>applyMove(b,i,w,h,OWN,FOE,undefined,red).board;
  const original=play(board,choice);if(original[choice]!==OWN||materialScore(original)!==mat||losses(original)>losses(board)||captureMoves(original,w,h,OWN,FOE,enclosed(original,w,h,FOE),red).length)return -1;
  const d=anchorDistances(original,w,h,OWN);if(d[choice]===0)return -1;
  const plans=strategicContours(original,w,h,red,deadline,3,2);if(!plans?.some(p=>p.victims.includes(choice)))return -1;
  const before=contourHorizonValue(plans,original,w,h,OWN).value,rootD=anchorDistances(board,w,h,OWN),oldOwn=enclosed(original,w,h,OWN),oldFoe=enclosed(original,w,h,FOE);
  const rootPlans=strategicContours(board,w,h,red,deadline,3,2);if(!rootPlans||contourHorizonValue(rootPlans,board,w,h,OWN).value>before-.7)return -1;
  const oldAttack=strategicContours(flip(original),w,h,3-red,deadline,6,2);if(!oldAttack)return -1;
  const offenseFloor=contourHorizonValue(oldAttack,original,w,h,FOE).value;
  const candidates=[];
  for(const i of root.free){if(performance.now()>=deadline)break;if(i===choice||root.masks[FOE][i]||root.masks[OWN][i])continue;
    const x=i%w,y=Math.floor(i/w),edges=[x>0?i-1:-1,x<w-1?i+1:-1,y>0?i-w:-1,y<h-1?i+w:-1];
    const anchored=edges.some(j=>j>=0&&board[j]===OWN&&rootD[j]===0);if(!anchored)continue;
    const a=play(board,i);if(a[i]!==OWN||materialScore(a)<mat||losses(a)>losses(board)||reserveMargin(a,w,h)<Math.max(reserve,reserveMargin(original,w,h)))continue;
    const o=enclosed(a,w,h,OWN),e=enclosed(a,w,h,FOE);if(oldOwn.some((v,j)=>v&&!oldFoe[j]&&!original[j]&&j!==i&&(!o[j]||e[j])))continue;
    if(captureMoves(a,w,h,FOE,OWN,o,red).length)continue;
    const p=strategicContours(a,w,h,red,deadline,3,2);if(!p)break;const danger=contourHorizonValue(p,a,w,h,OWN).value;if(danger>=before-.5)continue;
    const attackPlans=strategicContours(flip(a),w,h,3-red,deadline,6,2);if(!attackPlans)break;if(contourHorizonValue(attackPlans,a,w,h,FOE).value<offenseFloor-.15)continue;
    const attacks=captureMoves(a,w,h,OWN,FOE,e,red);
    candidates.push({i,danger,attack:attacks[0]?.count??0,reserve:reserveMargin(a,w,h),adj:edges.filter(j=>j>=0&&board[j]===FOE).length});
  }
  candidates.sort((a,b)=>a.danger-b.danger||b.attack-a.attack||b.reserve-a.reserve||b.adj-a.adj||a.i-b.i);return candidates[0]?.i??-1;
}

import { applyMove, enclosed, materialScore, reserveMargin, captureMoves } from './index.js';
import { anchorDistances, strategicContours, flip } from './strategic-contours-v6.js';
import { contourHorizonValue } from './contour-horizon-v6.js';

// A development move is scored as an actual escape route, not merely as a
// geometric distance to an edge. A thin diagonal wall is particularly dangerous
// because it can close a long net without spending stones on a solid chain.
// A compact enemy cluster instead leaves the established attack policy in charge.
const n4=(i,w,h)=>[i%w?i-1:-1,i%w<w-1?i+1:-1,i>=w?i-w:-1,i<w*(h-1)?i+w:-1];
const loss=b=>b.reduce((s,v)=>s+Number(v===3),0);
const anchored=(b,w,h,targets)=>{const d=anchorDistances(b,w,h,1);let debt=0;for(const i of targets)debt+=Math.min(16,d[i]);return {d,debt};};
const strength=p=>(p.count+.17*p.pool)/(p.cut.length+.5);
// Several nearby separated hostile formations can pinch off a long escape
// route. A distant edge stone is not real progress if the route crosses
// those formations; develop the contested group locally instead.
export function nearbyPincer(b,w,h,targets){
  const n=b.length,seen=new Uint8Array(n),enemy=[];
  for(let i=0;i<n;i++)if(b[i]===2)enemy.push(i);
  const dist=(i,j)=>Math.max(Math.abs(i%w-j%w),Math.abs(Math.floor(i/w)-Math.floor(j/w)));
  let groups=0,scouts=0;
  for(const i of enemy)if(!seen[i]){
    const q=[i];seen[i]=1;
    for(let k=0;k<q.length;k++)for(const j of enemy)if(!seen[j]&&dist(q[k],j)<=1){seen[j]=1;q.push(j);}
    let d=Infinity;for(const j of q)for(const t of targets)d=Math.min(d,dist(j,t));
    if(d<=3)groups++;if(d>=2&&d<=3)scouts++;
  }
  return groups>=3&&scouts>=2;
}

export function develop(b,w,h,red,choice,root,deadline){
if(b.length<100||b.length>1024||choice<0||choice>=b.length||b[choice]||performance.now()>=deadline)return -1;
const occupied=b.length-root.free.length,mat=materialScore(b),reserve=reserveMargin(b,w,h);if(occupied<6||occupied>Math.sqrt(b.length)*5||mat>2||reserve>3||root.captures[1].length||root.captures[2].length)return -1;
let hostile=0,isolated=0;for(let i=0;i<b.length;i++)if(b[i]===2){hostile++;if(!n4(i,w,h).some(j=>j>=0&&b[j]===2))isolated++;}if(hostile<3||isolated===hostile||isolated/hostile<.28)return -1;
// Pure disconnected diagonal scouts and already grounded formations are
// not the same threat as a developing mixed net. The normal offensive
// search remains responsible for those positions.
const hostileAnchors=anchorDistances(b,w,h,2);
if(b.some((v,i)=>v===2&&hostileAnchors[i]===0))return -1;
const targets=[];for(let i=0;i<b.length;i++)if(b[i]===1)targets.push(i);
const constrain=occupied<=Math.ceil(Math.sqrt(b.length)/2)&&nearbyPincer(b,w,h,targets);const anchor=anchored(b,w,h,targets);if(anchor.debt<targets.length*1.5)return -1;
const play=(a,i,c)=>applyMove(a,i,w,h,c,3-c,undefined,red).board;
const caps=(a,c)=>captureMoves(a,w,h,c,3-c,enclosed(a,w,h,3-c),red);
const base=play(b,choice,1);if(base[choice]!==1||loss(base)>loss(b)||materialScore(base)!==mat||caps(base,2).length)return -1;
const baseCaps=caps(base,1);if(baseCaps.length>=2||baseCaps[0]?.count>=5)return -1;
const sorted=p=>p.slice().sort((a,b)=>strength(b)-strength(a));
const prof=a=>{const d=strategicContours(a,w,h,red,deadline,9,2);if(!d)return null;const t=strategicContours(flip(a),w,h,3-red,deadline,9,2);if(!t)return null;return {d:sorted(d),a:sorted(t),dv:contourHorizonValue(d,a,w,h,1).value,av:contourHorizonValue(t,a,w,h,2).value};};
const rp=prof(b),bp=prof(base);if(!rp||!bp)return -1;
const bd=anchored(base,w,h,targets),totalDebt=bd.debt+Math.min(16,bd.d[choice]);
// Consider actual progress of all existing live stones toward an immune boundary, plus the new stone's own debt.
const candidates=[];for(const i of root.free){if(performance.now()>=deadline)return -1;if(i===choice||root.masks[1][i]||root.masks[2][i])continue;const trial=b.slice();trial[i]=1;const a=anchored(trial,w,h,targets),gain=totalDebt-a.debt-Math.min(16,a.d[i]);const neighbor=n4(i,w,h).some(j=>j>=0&&b[j]===1);const near=!constrain||targets.some(j=>anchor.d[j]>0&&Math.abs(j%w-i%w)+Math.abs(Math.floor(j/w)-Math.floor(i/w))<=3);if(gain>=Math.max(3,targets.length*.28)&&a.debt<anchor.debt&&near&& (neighbor||gain>=targets.length*.75))candidates.push({i,gain,d:a.debt});}
for(const p of rp.d.slice(0,4))for(const i of p.cut)if(!candidates.some(q=>q.i===i))candidates.push({i,gain:0,d:anchor.debt});
for(const p of rp.a.slice(0,2))for(const i of p.cut)if(!candidates.some(q=>q.i===i))candidates.push({i,gain:0,d:anchor.debt});
candidates.sort((a,b)=>b.gain-a.gain||a.i-b.i);const rank=(p,a,i)=>{const ad=anchored(a,w,h,targets);return p.dv-.8*p.av+.07*(ad.debt+Math.min(16,ad.d[i]));};
const baseOwn=enclosed(base,w,h,1),baseFoe=enclosed(base,w,h,2);
const keepsPools=(a,i)=>{const o=enclosed(a,w,h,1),e=enclosed(a,w,h,2);return !baseOwn.some((v,j)=>v&&!baseFoe[j]&&!base[j]&&j!==i&&(!o[j]||e[j]))&&!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!b[j]&&j!==i&&(!o[j]||e[j]));};
const baseRank=rank(bp,base,choice),short=[];for(const {i,gain} of candidates.slice(0,14)){if(performance.now()>=deadline) break;if(b[i]||i===choice)continue;const a=play(b,i,1);if(a[i]!==1||loss(a)>loss(b)||materialScore(a)<mat||reserveMargin(a,w,h)<reserveMargin(base,w,h)||!keepsPools(a,i)||caps(a,2).length)continue;const p=prof(a);if(!p)break;const v=rank(p,a,i);if(v<baseRank-.5&&p.dv<=bp.dv+.4&&p.av>=bp.av-.8&& (gain>0||p.dv<bp.dv-.8))short.push({i,a,p,v,gain});}
short.sort((a,b)=>a.v-b.v||a.i-b.i);if(!short.length)return -1;
const worst=(a,p,i)=>{const rs=new Set([...p.d.slice(0,2).flatMap(q=>q.cut),...p.a.slice(0,1).flatMap(q=>q.cut),...caps(a,1).slice(0,2).map(q=>q.index)]);let value=rank(p,a,i),danger=p.dv,off=p.av;const replies=[];for(const j of rs){if(performance.now()>=deadline)return null;if(a[j])continue;const x=play(a,j,2);const d=anchored(x,w,h,targets).debt;replies.push({j,x,r:(mat-materialScore(x))*50+d*.1+(caps(x,2)[0]?.count??0)*4});}replies.sort((a,b)=>b.r-a.r||a.j-b.j);for(const q of replies.slice(0,4)){if(performance.now()>=deadline)return null;const np=prof(q.x);if(!np)return null;const killed=Math.max(0,mat-materialScore(q.x));value=Math.max(value,rank(np,q.x,i)+killed*20);danger=Math.max(danger,np.dv+killed*20);off=Math.min(off,np.av);}return {value,danger,off};};
const old=worst(base,bp,choice);if(!old)return -1;for(const q of short.slice(0,3)){const x=worst(q.a,q.p,q.i);if(!x)break;if(performance.now()<deadline&&x.value<old.value-.5&&x.danger<=old.danger+.4&&x.off>=old.off-.8)return q.i;}return -1;}

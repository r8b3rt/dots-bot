import { applyMove,enclosed,materialScore,reserveMargin,captureMoves } from './index.js';
import {strategicContours,anchorDistances,flip} from './strategic-contours-v6.js';
const value=p=>(p.count+.45*p.pool)/(p.cut.length+.35)**1.4;
const rank=ps=>ps.sort((a,b)=>value(b)-value(a));
const max=ps=>Math.max(0,...ps.map(value));
export function tactical(b,w,h,red,choice,root,deadline){
if(performance.now()>=deadline)return -1;
const n=b.length,mat=materialScore(b),res=reserveMargin(b,w,h);if(n<100||n>1024||n-root.free.length<12||n-root.free.length>n*.65||b[choice]||mat>=0&&res>=2||root.captures[1][0]?.count>=2||root.captures[2][0]?.count>=3)return -1;
const play=(a,i,c)=>applyMove(a,i,w,h,c,3-c,undefined,red).board;
const cap=(a,c)=>captureMoves(a,w,h,c,3-c,enclosed(a,w,h,3-c),red);
const plans=(a,c,g=6)=>{const p=strategicContours(c===1?flip(a):a,w,h,c===1?3-red:red,deadline,g,2,true);return p&&rank(p);};
const profile=a=>{const d=plans(a,2);if(!d)return null;const t=plans(a,1);if(!t)return null;const dc=cap(a,2),tc=cap(a,1);return {d,t,dc,tc,score:(materialScore(a)-mat)*10+(reserveMargin(a,w,h)-res)*.5-max(d)*1.5+max(t)*.5-(dc[0]?.count??0)*5};};
const r=profile(b);if(!r||!r.d.some(p=>p.cut.length<=6&&(p.count>=10||p.count>=4&&p.pool>=10)))return -1;
const base=play(b,choice,1),bp=profile(base);if(!bp||base[choice]!==1||materialScore(base)>mat||bp.tc.length>=2||bp.tc[0]?.count>=5)return -1;
const baseOwn=enclosed(base,w,h,1),baseFoe=enclosed(base,w,h,2);
const keeps=(a,i)=>{const o=enclosed(a,w,h,1),e=enclosed(a,w,h,2);return a[i]===1&&a.filter(v=>v===3).length<=base.filter(v=>v===3).length&&materialScore(a)>=materialScore(base)&&reserveMargin(a,w,h)>=reserveMargin(base,w,h)&&!baseOwn.some((v,j)=>v&&!baseFoe[j]&&!base[j]&&j!==i&&(!o[j]||e[j]))&&!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!b[j]&&j!==i&&(!o[j]||e[j]));};
function opts(a,p,c,k){const m=new Map(),add=(i,v)=>m.set(i,(m.get(i)||0)+v);for(const q of (c===1?p.tc:p.dc).slice(0,3))add(q.index,1000+q.count);for(const q of (c===1?p.dc:p.tc).slice(0,3))add(q.index,900+q.count);for(const q of (c===1?p.d:p.t).slice(0,3))for(const j of q.cut)add(j,value(q));for(const q of (c===1?p.t:p.d).slice(0,3))for(const j of q.cut)add(j,value(q)*.8);return [...m].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,k).map(x=>x[0]);}
const candidates=new Set(opts(b,r,1,10));const targets=[...new Set(r.d.slice(0,3).flatMap(p=>p.victims))],ad=anchorDistances(b,w,h,1),gain=[];for(const i of root.free){if(performance.now()>=deadline)return -1;if(root.masks[2][i])continue;const a=b.slice();a[i]=1;const d=anchorDistances(a,w,h,1),g=targets.reduce((s,j)=>s+Math.min(16,ad[j])-Math.min(16,d[j]),0);if(g>0)gain.push({i,g});}gain.sort((a,b)=>b.g-a.g||a.i-b.i);for(const q of gain.slice(0,3))candidates.add(q.i);
const shortlist=[];for(const i of candidates){if(performance.now()>=deadline)break;if(i===choice||b[i])continue;const a=play(b,i,1);if(!keeps(a,i))continue;const p=profile(a);if(!p)break;if((p.dc[0]?.count??0)>(bp.dc[0]?.count??0)||p.score<bp.score-.8)continue;shortlist.push({i,a,p});}shortlist.sort((a,b)=>b.p.score-a.p.score);if(!shortlist.length)return -1;
// Compare a complete three-ply line, actual reply and best legal answer,
// against baseline; a large gain is required and actual material must retain.
const worst=(a,p)=>{let v=Infinity,m=Infinity;const replies=opts(a,p,2,3);for(const j of replies){if(performance.now()>=deadline)return null;if(a[j])continue;const x=play(a,j,2),xp=profile(x);if(!xp)return null;let best=-Infinity,material=-Infinity;const answers=opts(x,xp,1,3);if(!answers.length){const o=enclosed(x,w,h,1),e=enclosed(x,w,h,2),k=x.findIndex((v,i)=>!v&&!o[i]&&!e[i]);if(k>=0)answers.push(k);}for(const k of answers){if(performance.now()>=deadline)return null;if(x[k])continue;const y=play(x,k,1),yp=profile(y);if(!yp)return null;if(yp.score>best){best=yp.score;material=materialScore(y);}}if(!Number.isFinite(best))return null;if(best<v){v=best;}m=Math.min(m,material);}return {v:Number.isFinite(v)?v:p.score,m:Number.isFinite(m)?m:materialScore(a)};};
const old=worst(base,bp);if(!old)return -1;for(const q of shortlist.slice(0,3)){const next=worst(q.a,q.p);if(!next)break;if(next.v>=old.v+1.5&&next.m>=old.m&&performance.now()<deadline)return q.i;}return -1;}

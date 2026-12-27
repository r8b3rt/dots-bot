import { applyMove, enclosed, materialScore, reserveMargin, captureMoves } from './index.js';
import { anchorDistances, strategicContours } from './strategic-contours-v6.js';

// A bounded strategic estimate, not a proof of a forced win. Compare the
// real victim group's escape routes and the opponent's strongest route cuts.
const n4=(i,w,h)=>[i%w?i-1:-1,i%w<w-1?i+1:-1,i>=w?i-w:-1,i<w*(h-1)?i+w:-1];
export function inspectRace(b,w,h,red,root,deadline){const n=b.length,occ=n-root.free.length,mat=materialScore(b);if(n<100||n>1024||occ<Math.sqrt(n)*1.5||occ>n*.55||mat>0||root.captures[1].length||root.captures[2].length)return null;const p=strategicContours(b,w,h,red,deadline,9,Math.max(7,Math.ceil(Math.sqrt(n)*.5)),true);if(!p)return null;
const eligible=p.filter(z=>z.cut.length>=3&&z.cut.length<=8).sort((a,b)=>b.count/(b.cut.length+.5)-a.count/(a.cut.length+.5));const target=eligible[0];if(!target)return null;const d=anchorDistances(b,w,h,1);const t=target.victims.filter(i=>d[i]>=2&&d[i]<=12);if(t.length<Math.max(7,target.count*.75))return null;
const cells=[...new Set(eligible.filter(z=>z.victims.filter(i=>t.includes(i)).length>=t.length*.65).flatMap(z=>z.cut))];return {t,cells,target};}
export function race(b,w,h,red,root,choice,info,deadline=Infinity){
 if(!info||b[choice]||performance.now()>=deadline)return -1;
 const {t,cells}=info,mat=materialScore(b),reserve=reserveMargin(b,w,h),dist=anchorDistances(b,w,h,1);
 const play=(a,i,c)=>applyMove(a,i,w,h,c,3-c,undefined,red).board,caps=(a,c)=>captureMoves(a,w,h,c,3-c,enclosed(a,w,h,3-c),red);
 const debt=(a,d=anchorDistances(a,w,h,1))=>t.reduce((s,j)=>s+(a[j]===1?Math.min(16,d[j]):24),0)/t.length;
 const base=play(b,choice,1),baseDebt=debt(base),baseAttack=caps(base,1)[0]?.count??0;
 if(base[choice]!==1||materialScore(base)!==mat||caps(base,2).length||baseAttack>=2)return -1;
 const own=enclosed(base,w,h,1),foe=enclosed(base,w,h,2);
 const ps=a=>strategicContours(a,w,h,red,deadline,9,3,true);const risk=plans=>Math.max(0,...plans.map(z=>z.victims.filter(j=>t.includes(j)).length/(z.cut.length+.5)));
 const allRisk=ps=>Math.max(0,...ps.map(z=>z.count/(z.cut.length+.5)));
 const bp=ps(base);if(!bp)return -1;const br=risk(bp),ba=allRisk(bp);
 const rootDebt=debt(b,dist),candidates=[];
 for(const i of root.free){if(performance.now()>=deadline)return -1;if(i===choice||root.masks[1][i]||root.masks[2][i])continue;if(!n4(i,w,h).some(j=>j>=0&&b[j]===1))continue;
 const a=b.slice();a[i]=1;const d=debt(a);if(d<=baseDebt-.45&&d<=rootDebt-.45)candidates.push({i,d,cut:cells.includes(i)});}
 candidates.sort((a,b)=>a.d-b.d||Number(b.cut)-Number(a.cut)||a.i-b.i);const short=[];
 for(const {i} of candidates.slice(0,12)){if(performance.now()>=deadline)break;const a=play(b,i,1);if(a[i]!==1||materialScore(a)<mat||reserveMargin(a,w,h)<Math.max(reserve,reserveMargin(base,w,h))||caps(a,2).length)continue;const o=enclosed(a,w,h,1),e=enclosed(a,w,h,2);if(own.some((v,j)=>v&&!foe[j]&&!base[j]&&j!==i&&(!o[j]||e[j]))||root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!b[j]&&j!==i&&(!o[j]||e[j])))continue;
 const ds=ps(a);if(!ds)break;if(risk(ds)>br+.02||allRisk(ds)>ba+.15)continue;
 const ac=caps(a,1)[0]?.count??0;if(ac<baseAttack)continue;
 short.push({i,a,ds,ac,d:debt(a)});}
 if(!short.length)return -1;
 // Adversary can block any empty cell, including one on a different route.
 // Evaluate the maximal actual shortest-path damage for all legal placements;
 // then simulate the most damaging representative replies with real rules.
 function worst(a,plans){const base=debt(a),rank=[];let dmax=base;for(let j=0;j<a.length;j++){if(performance.now()>=deadline)return null;if(a[j])continue;const x=a.slice();x[j]=2;const v=debt(x);if(v>base+.01)rank.push([j,v]);dmax=Math.max(dmax,v);}
 rank.sort((a,b)=>b[1]-a[1]);let worstDebt=base,wr=risk(plans),loss=0;
 const reply=new Set([...rank.slice(0,5).map(z=>z[0]),...plans.filter(z=>z.victims.filter(i=>t.includes(i)).length>=t.length*.65).slice(0,2).flatMap(z=>z.cut),...caps(a,1).slice(0,2).map(z=>z.index)]);
 for(const j of reply){if(performance.now()>=deadline)return null;if(a[j])continue;const x=play(a,j,2),np=ps(x);if(!np)return null;let d=debt(x),nr=risk(np);const killed=Math.max(0,mat-materialScore(x));loss=Math.max(loss,killed);
 for(const k of caps(x,1).slice(0,2)){if(performance.now()>=deadline)return null;const y=play(x,k.index,1);if(materialScore(y)<mat||caps(y,2).length)continue;d=Math.min(d,debt(y));const yp=ps(y);if(!yp)return null;nr=Math.min(nr,risk(yp));}
 worstDebt=Math.max(worstDebt,d);wr=Math.max(wr,nr);}
 return{dmax,worstDebt,wr,loss};}
 const old=worst(base,bp);if(!old)return -1;short.sort((a,b)=>a.d-b.d||risk(a.ds)-risk(b.ds)||b.ac-a.ac);
 for(const z of short.slice(0,4)){if(performance.now()>=deadline)break;const s=worst(z.a,z.ds);if(!s)break;if(s.loss<=old.loss&&s.dmax<=old.dmax-.4&&s.worstDebt<=old.worstDebt-.4&&s.wr<=old.wr+.05){return z.i;}}
 return -1;
}

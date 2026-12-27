// A deterministic, bounded classical minimax. Conditional cuts supply
// candidate cells and a positional estimate, never awarded actual points.
import {buildBoard,scanTopologies,materialScore,findFreeIndex} from './index.js';
import {strategicContours,anchorDistances,flip} from './strategic-contours-v6.js';
import {emptyCuts} from './empty-contours-v6.js';
import {fastApplyMove as applyMove} from './fast-board.js';
const expired=Symbol('expired');
function compile(b,w,h,red,deadline){const plans=[null,[],[]];for(const c of [1,2]){
 const a=strategicContours(c===1?flip(b):b,w,h,c===1?3-red:red,deadline,9,2,true),p=emptyCuts(b,w,h,c,red,deadline,9,32);if(!a||!p)return null;
 const seen=new Map();for(const z of [...a.map(q=>({cut:q.cut,inside:[],victims:q.victims,weight:q.count+.45*q.pool})),...p.map(q=>({cut:q.cut,inside:q.inside,victims:q.victims,weight:q.enemy+.55*q.free}))]){
 if(!z.cut.length||z.cut.length>9||z.weight<2)continue;const key=z.cut.join(',');if(!seen.has(key)||seen.get(key).weight<z.weight)seen.set(key,z);
 }
 plans[c]=[...seen.values()].sort((a,b)=>b.weight*.8**b.cut.length-a.weight*.8**a.cut.length).slice(0,20);
 }return plans;}
function near(b,i,w,h){const x=i%w,y=i/w|0,s=[0,0,0],d=[0,0,0];for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){if((!dx&&!dy)||x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;const c=b[i+dx+dy*w];if(c===1||c===2){if(Math.max(Math.abs(dx),Math.abs(dy))===1)s[c]++;else d[c]++;}}return {s,d};}
function active(p,b,c){if(p.cut.some(i=>b[i]&&b[i]!==c))return null;const gaps=p.cut.filter(i=>!b[i]);if(!gaps.length)return null;const victims=p.victims.filter(i=>b[i]===3-c).length,inside=p.inside.filter(i=>!b[i]).length,weight=Math.max(victims+inside*.55,p.weight*.6);return {gaps,v:weight*.76**Math.max(0,gaps.length-1)};}
export function chooseMove(req,opts={}){
 const start=performance.now(),n=req.field.width*req.field.height,{board:b,width:w,height:h}=buildBoard(req),red=req.you==='red'?1:2;
 const budget=Math.min(1700,Number.isFinite(req.moveTimeoutMs)?req.moveTimeoutMs:1700);const deadline=start+budget*.94,check=()=>{if(performance.now()>=deadline)throw expired;};
 let best=findFreeIndex(b,w,h);if(best<0)return null;const send=i=>{const m={x:i%w,y:i/w|0};opts.checkpoint?.(m);return m};send(best);
 if(n<100||n>625||w>30)return send(best);
 const plans=compile(b,w,h,red,Math.min(deadline,start+budget*.17));if(!plans)return send(best);
 const cache=new Map(),tt=new Map();const key=a=>String.fromCharCode(...a);
 const play=(a,i,c,m)=>applyMove(a,i,w,h,c,3-c,m?.[3-c],red).board;
 function profile(a){check();const k=key(a);if(cache.has(k))return cache.get(k);
 const scan=scanTopologies(a,w,h,red),free=[],weights=new Map(),vals=[0,0,0],ret=[0,0,0],ground=[0,0,0];let ownDead=0,foeDead=0;
 for(let j=0;j<n;j++){if(!a[j]){free.push(j);for(const c of [1,2])if(scan.masks[c][j]&&!scan.masks[3-c][j])ret[c]++;}else if(a[j]===3)ownDead++;else if(a[j]===4)foeDead++;}
 for(const c of [1,2]){
  const activePlans=plans[c].map(p=>active(p,a,c)).filter(Boolean).sort((a,b)=>b.v-a.v),primary=activePlans[0];let robust=0;if(primary){for(const z of activePlans.slice(1,8))if(!z.gaps.some(j=>primary.gaps.includes(j)))robust=Math.max(robust,z.v);}
  vals[c]=(primary?.v??0)+.55*robust;
  for(const z of activePlans.slice(0,8))for(const j of z.gaps){const t=weights.get(j)??[0,0,0];t[c]+=z.v/Math.sqrt(z.gaps.length);weights.set(j,t);}
  const dist=anchorDistances(a,w,h,c);for(let j=0;j<n;j++)if(a[j]===c){const {s}=near(a,j,w,h);if(s[3-c])ground[c]+=Math.min(10,dist[j]);}
 }
 // No unverified future enclosure is counted as a real point. Forecast
 // reserve and trajectory strength are much smaller than actual material.
 const phase=1-free.length/n,score=(foeDead-ownDead)*90-ownDead*7+(ret[1]-ret[2])*(3+30*phase**2)+(vals[1]-1.12*vals[2])*4+(ground[2]-ground[1])*.3;
 const p={scan,free,weights,score};cache.set(k,p);return p;
 }
 function candidates(a,p,c,limit){const ranks=new Map(),add=(i,v)=>{if(!a[i])ranks.set(i,(ranks.get(i)||0)+v);};for(const m of p.scan.captures[c])add(m.index,2000+m.count*100);for(const m of p.scan.captures[3-c])add(m.index,1500+m.count*100);for(const [i,t] of p.weights)add(i,t[c]*4+t[3-c]*4.5);
 for(const i of p.free){if(p.scan.masks[3-c][i])continue;const {s,d}=near(a,i,w,h);if(!s[1]&&!s[2]&&!d[1]&&!d[2])continue;const attack=s[3-c]*.8+Math.min(2,d[3-c])*.4,link=Math.min(s[c],2)*1.1;add(i,attack+link+.12*d[c]+.15*Math.min(i%w,w-1-i%w,i/w|0,h-1-(i/w|0)));}
 const quiet=p.free.find(i=>!p.scan.masks[1][i]&&!p.scan.masks[2][i]);if(quiet!==undefined)add(quiet,.1);const safe=p.free.find(i=>p.scan.masks[c][i]&&!p.scan.masks[3-c][i]);if(safe!==undefined)add(safe,.05);
 return [...ranks].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,limit).map(q=>q[0]);}
 function childRank(a,p,c,limit){const out=[];for(const i of candidates(a,p,c,limit*2)){check();const x=play(a,i,c,p.scan.masks),q=profile(x);const own=q.scan.captures[c][0]?.count??0,foe=q.scan.captures[3-c][0]?.count??0;out.push({i,x,q,v:(c===1?1:-1)*q.score+(own*.25-foe*.9)*90});}out.sort((a,b)=>b.v-a.v||a.i-b.i);return out.slice(0,limit);}
 function search(a,p,c,d,alpha,beta){check();if(!p.free.length)return materialScore(a)*90;const cacheKey=key(a)+':'+c+':'+d;const hit=tt.get(cacheKey);if(hit!==undefined)return hit;
 if(d===0){const own=p.scan.captures[1][0]?.count??0,foe=p.scan.captures[2][0]?.count??0;return p.score+(c===1?own*.65-foe*.25:own*.25-foe*.65)*90;}
 let val=c===1?-Infinity:Infinity,closed=false;const kids=childRank(a,p,c,d>=3?4:3);if(!kids.length)return p.score;
 for(const z of kids){const v=search(z.x,z.q,3-c,d-1,alpha,beta);if(c===1){val=Math.max(val,v);alpha=Math.max(alpha,val);}else{val=Math.min(val,v);beta=Math.min(beta,val);}if(alpha>=beta){closed=true;break;}}
 if(!closed)tt.set(cacheKey,val);return val;
 }
 try{const p=profile(b),roots=childRank(b,p,1,10);const inc=opts.incumbent;if(Number.isInteger(inc)&&inc>=0&&inc<b.length&&!b[inc]&&!roots.some(z=>z.i===inc)){const x=play(b,inc,1,p.scan.masks);roots.push({i:inc,x,q:profile(x),v:0});}if(!roots.length)return send(best);best=roots[0].i;send(best);for(const d of [1,2,3,4,5]){let val=-Infinity,selected=best,incValue=null,values=[];const order=roots.slice().sort((a,b)=>Number(b.i===best)-Number(a.i===best));for(const z of order){const v=search(z.x,z.q,2,d,-Infinity,Infinity);values.push([z.i,v]);if(z.i===opts.incumbent)incValue=v;if(v>val){val=v;selected=z.i;}}best=selected;send(best);opts.onDecision?.('trajectory-depth-'+(d+1));opts.onComparison?.({selected,depth:d+1,value:val,incValue,values});}}
 catch(e){if(e!==expired)throw e;}return send(best);
}

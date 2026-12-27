import {chooseMove as old,buildBoard,materialScore,reserveMargin,applyMove,enclosed,captureMoves} from './index.js';
import {scanField} from './reserve-v6.js';
import {strategicContours,flip} from './strategic-contours-v6.js';
import {chooseMove as advisor} from './trajectory-advisor.js';
export function closeFlank(b,w,h,base){
 const own=[],opp=[];for(let i=0;i<b.length;i++){if(b[i]===1)own.push(i);if(b[i]===2)opp.push(i);}
 if(!own.length||opp.length<3)return false;
 const d=(i,j)=>Math.max(Math.abs(i%w-j%w),Math.abs((i/w|0)-(j/w|0))),toOwn=i=>Math.min(...own.map(j=>d(i,j)));
 // The enemy has a locally connected formation plus at least one separate
 // flanking group, all in immediate vicinity of our active stones.
 if(toOwn(base)<3||opp.some(i=>toOwn(i)>2))return false;
 const left=new Set(opp);let linked=false,flank=false;
 for(const i of opp)if(left.has(i)){left.delete(i);const q=[i];for(let k=0;k<q.length;k++)for(const j of left)if(d(q[k],j)<=1){q.push(j);left.delete(j);}const near=Math.min(...q.map(toOwn));if(q.length>=2&&near<=1)linked=true;if(near===2)flank=true;}
 return linked&&flank;
}

export function chooseMoveWithAdvisor(req,opts={}){
 const t=performance.now(),n=req.field.width*req.field.height,occ=req.points.red.length+req.points.blue.length,share=Number.isFinite(req.timeLeftMs)?req.timeLeftMs/Math.max(1,Math.ceil((n-occ)/2)):Infinity,budget=Math.min(3750,req.moveTimeoutMs??1950,share),limit=Math.min(opts.baselineBudget??1950,budget);
 let proof=false,tag='';const choice=old({...req,moveTimeoutMs:limit},{...opts,onDecision:x=>{tag=x;opts.onDecision?.(x)},onProof:()=>{proof=true;opts.onProof?.()}});
 if(!choice||proof||req.field.infinite||n<100||n>625||occ<8||occ>Math.sqrt(n)*.9||budget<3000)return choice;
 const {board:b,width:w,height:h}=buildBoard(req),r=req.you==='red'?1:2,root=scanField(b,w,h,r),mat=materialScore(b),res=reserveMargin(b,w,h);if(mat!==0||res>2||root.captures[1].length||root.captures[2].length)return choice;
 const baseIndex=choice.x+choice.y*w;if(tag!=="development"||!closeFlank(b,w,h,baseIndex))return choice;const deadline=t+budget*.968,base=applyMove(b,baseIndex,w,h,1,2,undefined,r).board;if(base[baseIndex]!==1||materialScore(base)!==mat)return choice;
 const available=deadline-performance.now()-60;if(available<500)return choice;
 const scores=[];const m=advisor({...req,moveTimeoutMs:Math.min(1700,available)},{incumbent:baseIndex,onComparison:x=>scores.push(x)});
 if(!m||performance.now()>=deadline)return choice;const i=m.x+m.y*w,latest=scores.at(-1),earlier=scores.at(-2);
 if(!Number.isInteger(m.x)||!Number.isInteger(m.y)||m.x<0||m.y<0||m.x>=w||m.y>=h||b[i]||i===baseIndex||!latest||!earlier||latest.selected!==i||latest.depth<4||latest.incValue===null||latest.value-latest.incValue<2||earlier.incValue===null||(earlier.values.find(x=>x[0]===i)?.[1]??-Infinity)-earlier.incValue<.7)return choice;
 const a=applyMove(b,i,w,h,1,2,undefined,r).board,cap=(z,c)=>captureMoves(z,w,h,c,3-c,enclosed(z,w,h,3-c),r);
 if(!a||a[i]!==1||materialScore(a)<materialScore(base)||a.filter(v=>v===3).length>base.filter(v=>v===3).length||reserveMargin(a,w,h)<reserveMargin(base,w,h)||cap(a,2).length||(cap(a,1)[0]?.count??0)<(cap(base,1)[0]?.count??0))return choice;
 const o=enclosed(base,w,h,1),e=enclosed(base,w,h,2),ao=enclosed(a,w,h,1),ae=enclosed(a,w,h,2);if(o.some((v,j)=>v&&!e[j]&&!base[j]&&j!==i&&(!ao[j]||ae[j])))return choice;
 // A bounded trajectory forecast cannot supersede a stronger real contour.
 const df=z=>strategicContours(z,w,h,r,deadline,7,2,true),af=z=>strategicContours(flip(z),w,h,3-r,deadline,7,2,true),bd=df(base),ad=df(a),ba=af(base),aa=af(a);if(!bd||!ad||!ba||!aa)return choice;
 const value=ps=>Math.max(0,...ps.map(p=>(p.count+.17*p.pool)/(p.cut.length+.5)));
 if(value(ad)>value(bd)+.35||value(aa)<value(ba)-.35||performance.now()>=deadline)return choice;
 opts.checkpoint?.(m);opts.onDecision?.('trajectory-advisor');return m;
}

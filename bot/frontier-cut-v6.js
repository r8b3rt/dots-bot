import {applyMove,enclosed,materialScore,reserveMargin,captureMoves} from './index.js';
import {twoGapRisk} from './two-gap-defense-v6.js';
const OURS=1,THEIRS=2;

// A vertex cut in the four-connected complement of the opponent's living
// walls identifies free stones which could close an enclosure. Protected
// waiting cells are intentionally not treated as cheap hostile placements.
// This is a conservative candidate generator, not a proof of forced play;
// every reported cut is independently replayed through the real rules.
export function enclosureCuts(board,w,h,red,deadline,maxGaps=4,minVictims=3){
  const own=enclosed(board,w,h,OURS),enemy=enclosed(board,w,h,THEIRS),n=board.length,sink=2*n,nn=sink+1,inf=maxGaps+1;
  const adjacency=Array.from({length:nn},()=>[]),edges=[];
  const add=(a,z,capacity)=>{adjacency[a].push(edges.length);adjacency[z].push(edges.length+1);edges.push({z,capacity},{z:a,capacity:0});};
  for(let i=0;i<n;i++){
    if(board[i]===THEIRS)continue;
    const x=i%w,y=Math.floor(i/w);
    add(i,i+n,board[i]===0&&!own[i]?1:inf);
    for(const j of [x>0?i-1:-1,x<w-1?i+1:-1,y>0?i-w:-1,y<h-1?i+w:-1])if(j>=0&&board[j]!==THEIRS)add(i+n,j,inf);
    if(x===0||x===w-1||y===0||y===h-1)add(i+n,sink,inf);
  }
  const original=Int8Array.from(edges,e=>e.capacity),pred=new Int32Array(nn),queue=new Int32Array(nn),results=new Map();
  for(let start=0;start<n;start++){
    if(performance.now()>=deadline)return null;
    if(board[start]!==OURS)continue;
    const caps=original.slice();let flow=0;
    while(flow<=maxGaps){
      pred.fill(-1);pred[start]=-2;let head=0,tail=1;queue[0]=start;
      while(head<tail&&pred[sink]===-1){
        if((head&127)===0&&performance.now()>=deadline)return null;
        const a=queue[head++];for(const k of adjacency[a])if(caps[k]>0&&pred[edges[k].z]===-1){pred[edges[k].z]=k;queue[tail++]=edges[k].z;}
      }
      if(pred[sink]===-1)break;
      let amount=inf;
      for(let j=sink;j!==start;j=edges[pred[j]^1].z)amount=Math.min(amount,caps[pred[j]]);
      flow+=amount;
      for(let j=sink;j!==start;j=edges[pred[j]^1].z){caps[pred[j]]-=amount;caps[pred[j]^1]+=amount;}
      if(flow>maxGaps)break;
    }
    if(!flow||flow>maxGaps)continue;
    const cut=[];let inside=0;
    for(let j=0;j<n;j++){
      if(!board[j]&&pred[j]!==-1&&pred[j+n]===-1)cut.push(j);
      if(board[j]===OURS&&pred[j]!==-1)inside++;
    }
    if(cut.length!==flow||inside<minVictims||results.has(cut.join(',')))continue;
    let position=board;
    for(const j of cut)position=applyMove(position,j,w,h,THEIRS,OURS,undefined,red).board;
    if(!cut.every(j=>position[j]===THEIRS))continue;
    const count=position.reduce((s,x,i)=>s+Number(x===3&&board[i]!==3),0);
    if(count>=minVictims){
      // Record the newly established exclusive empty pool, separate from
      // captured material. A plan with the same attack and more waiting
      // cells is strategically preferable to a narrow point-only closure.
      const inside=enclosed(position,w,h,THEIRS),outside=enclosed(position,w,h,OURS);
      let pool=0;for(let i=0;i<n;i++)if(!position[i]&&inside[i]&&!outside[i]&&(!enemy[i]||own[i]))pool++;
      results.set(cut.join(','),{cut,count,pool});
    }
  }
  return performance.now()<deadline?[...results.values()].sort((a,b)=>b.count-a.count||a.cut.length-b.cut.length):null;
}

// Large boards: don't mistake ten intact inner waiting cells for security
// when the surrounding enemy perimeter can close around twenty living dots.
// Only interrupt a tied, developed position with a real large enclosure.
export function guardOuterPerimeter(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,reserve=reserveMargin(board,w,h);
  if(board.length<576||board.length>1024||occupied<scale||occupied>4*scale||materialScore(board)!==0||reserve<Math.max(2,scale/7)||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const threshold=Math.max(12,Math.ceil(scale/2)),cuts=enclosureCuts(board,w,h,red,deadline,Math.ceil(scale/3),threshold);
  if(!cuts?.length)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak>2)return -1;
  const candidates=new Set(cuts.filter(c=>c.count===cuts[0].count).flatMap(c=>c.cut));
  const distance=i=>last?Math.abs(i%w-last[0])+Math.abs(Math.floor(i/w)-last[1]):0;
  let best=-1,bestPeak=cuts[0].count,bestReserve=reserve,bestRisk=risk;
  for(const i of candidates){
    if(performance.now()>=deadline)break;
    const s=applyMove(board,i,w,h,OURS,THEIRS,root.masks[THEIRS],red).board,nextReserve=reserveMargin(s,w,h);
    if(s[i]!==OURS||materialScore(s)<0||nextReserve<reserve||s.some((v,j)=>v===3&&board[j]!==3))continue;
    const own=enclosed(s,w,h,OURS),foe=enclosed(s,w,h,THEIRS);
    if(root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==i&&(!own[j]||foe[j]))||captureMoves(s,w,h,THEIRS,OURS,own,red).length)continue;
    const next=twoGapRisk(s,w,h,red,deadline,1,true);
    if(!next)break;if(next.peak>risk.peak||next.burden>risk.burden)continue;
    const residual=enclosureCuts(s,w,h,red,deadline,cuts[0].cut.length,threshold);
    if(!residual)break;const peak=residual[0]?.count??0;
    if(peak>cuts[0].count-threshold)continue;
    if(best<0||peak<bestPeak||peak===bestPeak&&(next.peak<bestRisk.peak||next.peak===bestRisk.peak&&
      (next.burden<bestRisk.burden||next.burden===bestRisk.burden&&(nextReserve>bestReserve||nextReserve===bestReserve&&distance(i)<distance(best))))){best=i;bestPeak=peak;bestReserve=nextReserve;bestRisk=next;}
  }
  return best;
}

// On compact boards a three-point fork already exceeds the concession
// budget. Cut the single established pair before it grows, but keep the
// entire waiting reserve and reject any new substantial closure.
export function guardCompactTiedGap(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length,reserve=reserveMargin(board,w,h);
  if(board.length<100||board.length>256||occupied<scale||occupied>4*scale||materialScore(board)!==0||reserve<1||
    board.some(v=>v===3)||root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const risk=twoGapRisk(board,w,h,red,deadline,1,true);
  if(!risk||risk.peak<3||risk.peak>4)return -1;
  const pairs=new Map();for(const a of risk.alarms)for(const e of a.endings)if(e.count===risk.peak){
    const pair=[a.index,e.index].sort((a,b)=>a-b);pairs.set(pair.join(':'),pair);
  }
  if(pairs.size!==1)return -1;
  const distance=i=>last?Math.abs(i%w-last[0])+Math.abs(Math.floor(i/w)-last[1]):0;
  for(const i of [...pairs.values()][0].sort((a,b)=>distance(a)-distance(b)||a-b)){
    if(performance.now()>=deadline)return -1;
    const s=applyMove(board,i,w,h,OURS,THEIRS,root.masks[THEIRS],red).board;
    if(s[i]!==OURS||materialScore(s)<0||reserveMargin(s,w,h)<reserve||s.some(v=>v===3))continue;
    const own=enclosed(s,w,h,OURS),foe=enclosed(s,w,h,THEIRS);
    if(root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==i&&(!own[j]||foe[j]))||captureMoves(s,w,h,THEIRS,OURS,own,red).length)continue;
    const next=twoGapRisk(s,w,h,red,deadline,1,true);
    if(!next)return -1;if(next.peak<=1&&next.burden<risk.burden)return i;
  }
  return -1;
}

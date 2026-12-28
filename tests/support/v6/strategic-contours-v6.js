import {applyMove,enclosed} from './index.js';
const OWN=1,FOE=2;
const step4=(i,w,h)=>[i%w>0?i-1:-1,i%w<w-1?i+1:-1,i>=w?i-w:-1,i<w*(h-1)?i+w:-1];
const border=(i,w,h)=>i%w===0||i%w===w-1||i<w||i>=w*(h-1);
const flip=b=>Uint8Array.from(b,v=>v===1?2:v===2?1:v===3?4:v===4?3:v);
// A four-connected live own chain to a board boundary cannot be enclosed by
// the opposing color, according to the same flood rule used by applyMove.
// Distances count empty stones needed to anchor a chain, not geometric steps.
export function anchorDistances(board,w,h,color){
  const n=board.length,dist=new Int16Array(n).fill(32767),buckets=Array.from({length:n+1},()=>[]);
  const put=(i,v)=>{if(v<dist[i]){dist[i]=v;buckets[v].push(i);}};
  const legal=i=>board[i]===0||board[i]===color;
  for(let i=0;i<n;i++)if(border(i,w,h)&&legal(i))put(i,board[i]===color?0:1);
  for(let d=0;d<=n;d++)for(let k=0;k<buckets[d].length;k++){
    const i=buckets[d][k];if(dist[i]!==d)continue;
    for(const j of step4(i,w,h))if(j>=0&&legal(j))put(j,d+Number(board[j]!==color));
  }
  return dist;
}
function groups8(board,w,h,color){
  const out=[],seen=new Uint8Array(board.length);
  for(let i=0;i<board.length;i++)if(board[i]===color&&!seen[i]){
    const q=[i];seen[i]=1;
    for(let k=0;k<q.length;k++){
      const j=q[k],x=j%w,y=Math.floor(j/w);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if((!dx&&!dy)||x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;
        const z=j+dx+dy*w;if(board[z]===color&&!seen[z]){seen[z]=1;q.push(z);}
      }
    }
    out.push(q);
  }
  return out;
}
// Compute min-cuts for entire connected target chains as well as individual
// seeds. Both extremal equal-capacity cuts are considered: the maximal
// source side may contain an entire long chain missed by the smallest cut.
// Every returned contour is independently closed with the real game rules.
export function strategicContours(board,w,h,red,deadline,maxGaps=10,minVictims=4,fast=false){
  const n=board.length,source=2*n,sink=source+1,nn=sink+1,inf=maxGaps+1,
    our=enclosed(board,w,h,OWN),enemy=enclosed(board,w,h,FOE),anchor=anchorDistances(board,w,h,OWN);
  const adj=Array.from({length:nn},()=>[]),to=[],capacity=[];
  const add=(a,b,c)=>{adj[a].push(to.length);adj[b].push(to.length+1);to.push(b,a);capacity.push(c,0);};
  for(let i=0;i<n;i++){
    if(board[i]===FOE)continue;
    add(i,i+n,!board[i]&&!our[i]?1:inf);
    for(const j of step4(i,w,h))if(j>=0&&board[j]!==FOE)add(i+n,j,inf);
    if(border(i,w,h))add(i+n,sink,inf);
  }
  const sources=new Map();
  for(let i=0;i<n;i++)if(board[i]===OWN&&anchor[i]!==0){sources.set(i,to.length);add(source,i,0);}
  const sets=groups8(board,w,h,OWN).map(g=>g.filter(i=>sources.has(i))).filter(g=>g.length>=2);
  // Whole chains first, then individual seeds. A large coherent ring can
  // win a game before the ordinary single-stone tactical search sees it.
  sets.sort((a,b)=>b.length-a.length);
  // Orthogonally connected live stones have infinite-capacity paths between
  // them. Every affordable cut has exactly the same reachable side for each
  // member, so probing the first representative preserves both extremal cuts.
  // The legacy search retains its established time allocation. The new
  // bounded stages use the equivalent faster mode to examine more replies.
  if(!fast){
    for(const i of sources.keys())sets.push([i]);
  }else{
    const visited=new Uint8Array(n);
    for(const i of sources.keys())if(!visited[i]){
      sets.push([i]);visited[i]=1;const cells=[i];
      for(let k=0;k<cells.length;k++)for(const j of step4(cells[k],w,h))
        if(j>=0&&!visited[j]&&sources.has(j)){visited[j]=1;cells.push(j);}
    }
  }
  const original=Int16Array.from(capacity),pred=new Int32Array(nn),queue=new Int32Array(nn),results=new Map();
  function record(side,flow){
    const cut=[];let inside=0;
    for(let i=0;i<n;i++){
      if(side(i)&&!side(i+n)&&!board[i])cut.push(i);
      if(side(i)&&board[i]===OWN)inside++;
    }
    if(cut.length!==flow||inside<minVictims||results.has(cut.join(',')))return;
    let a=board;
    for(const i of cut)a=applyMove(a,i,w,h,FOE,OWN,undefined,red).board;
    if(!cut.every(i=>a[i]===FOE))return;
    const victims=[];for(let i=0;i<n;i++)if(a[i]===3&&board[i]===OWN)victims.push(i);
    if(victims.length<minVictims)return;
    const e=enclosed(a,w,h,FOE),o=enclosed(a,w,h,OWN);
    let pool=0;for(let i=0;i<n;i++)if(!a[i]&&e[i]&&!o[i]&&(!enemy[i]||our[i]))pool++;
    results.set(cut.join(','),{cut,count:victims.length,pool,victims});
  }
  for(const seeds of sets){
    if(performance.now()>=deadline)return null;
    const caps=original.slice();for(const i of seeds)caps[sources.get(i)]=inf;
    let flow=0;
    while(flow<=maxGaps){
      pred.fill(-1);pred[source]=-2;let head=0,tail=1;queue[0]=source;
      while(head<tail&&pred[sink]===-1){
        if((head&127)===0&&performance.now()>=deadline)return null;
        const u=queue[head++];for(const k of adj[u])if(caps[k]>0&&pred[to[k]]===-1){pred[to[k]]=k;queue[tail++]=to[k];}
      }
      if(pred[sink]===-1)break;
      let amount=inf;for(let j=sink;j!==source;j=to[pred[j]^1])amount=Math.min(amount,caps[pred[j]]);
      flow+=amount;for(let j=sink;j!==source;j=to[pred[j]^1]){caps[pred[j]]-=amount;caps[pred[j]^1]+=amount;}
      if(flow>maxGaps)break;
    }
    if(!flow||flow>maxGaps)continue;
    record(i=>pred[i]!==-1,flow);
    // Reverse reachability from the sink finds the other extremal
    // minimum cut, encompassing all vertices that can be on the source side.
    const reach=new Uint8Array(nn);reach[sink]=1;let head=0,tail=1;queue[0]=sink;
    while(head<tail){
      const u=queue[head++];for(const k of adj[u])if(caps[k^1]>0&&!reach[to[k]]){reach[to[k]]=1;queue[tail++]=to[k];}
    }
    record(i=>!reach[i],flow);
  }
  return performance.now()<deadline?[...results.values()].sort((a,b)=>b.count-a.count||a.cut.length-b.cut.length||b.pool-a.pool):null;
}
export {flip};

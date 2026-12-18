import { enclosed, materialScore } from './index.js';

// Prove that the three kinds of empty square do not interact. With more
// walls a square cannot gain a route to the border, so the side-specific
// maximal fill covers all subsets, not just the next individual placement.
export function solveNeutralTempo(board,width,height,deadline,redCode) {
  const territory=[null,enclosed(board,width,height,1),enclosed(board,width,height,2)];
  const cells=[[],[],[]], category=new Uint8Array(board.length);
  for(let i=0;i<board.length;i++){
    const v=board[i];
    if(v){
      if((v===1||v===3)?(v===3)!==Boolean(territory[2][i]):(v===4)!==Boolean(territory[1][i]))return null;
      continue;
    }
    const a=territory[1][i],b=territory[2][i];
    if(a&&b)return null;
    const owner=a?1:b?2:0;
    cells[owner].push(i);
    category[i]=owner;
  }
  const [outside,ours,theirs]=cells.map(x=>x.length);
  if(!outside||outside>20||!(ours||theirs)||ours+theirs+outside>72)return null;
  for(const color of [1,2]){
    if(performance.now()>=deadline)return null;
    const virtual=board.slice();
    for(const i of [...cells[0],...cells[color]])virtual[i]=color;
    const maximum=enclosed(virtual,width,height,color);
    for(let i=0;i<board.length;i++){
      if(virtual[i]===color)continue;
      if(maximum[i]!==territory[color][i])return null;
    }
    for(const i of cells[0]){
      if(performance.now()>=deadline)return null;
      virtual[i]=0;
      const sealed=enclosed(virtual,width,height,color)[i];
      virtual[i]=color;
      if(sealed)return null;
    }
    // Red gets its capture pass before blue removes an invading red stone.
    // Even an otherwise doomed red entry must not cut a wall or take an
    // earlier neutral placement while that one stone is temporarily live.
    if(color===redCode||redCode===undefined){
      for(const entry of cells[3-color]){
        if(performance.now()>=deadline)return null;
        const x=entry%width,y=Math.floor(entry/width);
        let neighbors=0;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          if((dx||dy)&&x+dx>=0&&x+dx<width&&y+dy>=0&&y+dy<height
            &&virtual[entry+dy*width+dx]===color)neighbors++;
        }
        // A leaf in the wall graph cannot complete a closed contour.
        if(neighbors<2)continue;
        virtual[entry]=color;
        const withEntry=enclosed(virtual,width,height,color);
        for(let i=0;i<board.length;i++){
          if(virtual[i]!==color&&withEntry[i]!==territory[color][i])return null;
        }
        for(const i of cells[0]){
          if(performance.now()>=deadline)return null;
          virtual[i]=0;
          const sealed=enclosed(virtual,width,height,color)[i];
          virtual[i]=color;
          if(sealed)return null;
        }
        virtual[entry]=0;
      }
    }
  }

  const stride=outside+1, plane=(theirs+1)*stride;
  const max=new Int16Array((ours+1)*plane),min=new Int16Array(max.length);
  for(let a=0;a<=ours;a++)for(let b=0;b<=theirs;b++){
    if(performance.now()>=deadline)return null;
    for(let n=0;n<=outside;n++){
      const i=a*plane+b*stride+n;
      if(!i)continue;
      max[i]=Math.max(a?min[i-plane]:-Infinity,b?min[i-stride]-1:-Infinity,n?min[i-1]:-Infinity);
      min[i]=Math.min(a?max[i-plane]+1:Infinity,b?max[i-stride]:Infinity,n?max[i-1]:Infinity);
    }
  }
  const i=ours*plane+theirs*stride+outside, material=materialScore(board);
  const values=[outside?material+min[i-1]:-Infinity,ours?material+min[i-plane]:-Infinity,
    theirs?material+min[i-stride]-1:-Infinity];
  const value=material+max[i],best=values.findIndex(v=>v===value);
  return {move:cells[best][0],value,category,values,outside,ours,theirs};
}

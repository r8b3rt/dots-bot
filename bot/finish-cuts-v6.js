/**
 * Return a bit mask at each possible added wall: which selected finish
 * squares would become sealed by that wall? Old enclosed squares are
 * omitted, so callers can combine the result with their old territory.
 */
export function finishCuts(board, width, wall, finishes) {
  const size=board.length;
  const marked=new Uint32Array(size), seen=new Int32Array(size), low=new Int32Array(size);
  const stack=new Int32Array(size), step=new Uint8Array(size), result=new Uint32Array(size);
  finishes.forEach((index,bit)=>{marked[index]|=1<<bit;});
  let id=1;
  const border=i=>i<width||i>=size-width||i%width===0||i%width===width-1;
  const begin=i=>{seen[i]=++id;low[i]=border(i)?1:id;};
  for(let root=0;root<size;root++){
    if(seen[root]||board[root]===wall||!border(root))continue;
    begin(root);
    let depth=0;
    stack[0]=root;
    while(depth>=0){
      const i=stack[depth], d=step[i]++;
      if(d===4){
        if(depth-->0){
          const parent=stack[depth];
          if(low[i]>=seen[parent])result[parent]|=marked[i];
          low[parent]=Math.min(low[parent],low[i]);
          marked[parent]|=marked[i];
        }
        continue;
      }
      if((d===0&&i%width===0)||(d===1&&i%width===width-1))continue;
      const j=d===0?i-1:d===1?i+1:d===2?i-width:i+width;
      if(j<0||j>=size||board[j]===wall)continue;
      if(!seen[j]){
        begin(j);
        stack[++depth]=j;
      }else if(depth===0||stack[depth-1]!==j)low[i]=Math.min(low[i],seen[j]);
    }
  }
  return result;
}

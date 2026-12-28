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

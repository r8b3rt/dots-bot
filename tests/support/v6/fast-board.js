// Exact finite-board flood and captures for widths up to 30. Each row is a
// 32-bit mask; horizontal propagation doubles the reach each step.
function horizontal(seed,pass,w){let l=seed,r=seed,lp=pass,rp=pass;for(let s=1;s<w;s*=2){l|=(l<<s)&lp;r|=(r>>>s)&rp;lp&=lp<<s;rp&=rp>>>s;}return (l|r)&pass;}
function flood(wall,w,h){
 const full=(1<<w)-1,side=(1<<(w-1))|1,pass=new Int32Array(h),reach=new Int32Array(h),queued=new Uint8Array(h),q=new Int32Array(w*h+h);
 let head=0,tail=0;
 for(let y=0;y<h;y++){const p=full&~wall[y];pass[y]=p;const s=(y===0||y===h-1)?p:(side&p);if(s){reach[y]=horizontal(s,p,w);q[tail++]=y;queued[y]=1;}}
 while(head<tail){const y=q[head++];queued[y]=0;const r=reach[y];for(const k of [y-1,y+1])if(k>=0&&k<h){const seed=r&pass[k]&~reach[k];if(!seed)continue;const next=horizontal(reach[k]|seed,pass[k],w);if(next!==reach[k]){reach[k]=next;if(!queued[k]){queued[k]=1;q[tail++]=k;}}}}
 const inside=new Int32Array(h);for(let y=0;y<h;y++)inside[y]=pass[y]&~reach[y];return inside;
}
function walls(b,w,h,wall){const rows=new Int32Array(h);for(let y=0;y<h;y++){let mask=0;for(let x=0;x<w;x++)if(b[y*w+x]===wall)mask|=1<<x;rows[y]=mask;}return rows;}
export function fastEnclosed(b,w,h,wall){const inside=flood(walls(b,w,h,wall),w,h),out=new Uint8Array(b.length);for(let y=0;y<h;y++){let r=inside[y];while(r){const j=r&-r,x=31-Math.clz32(j);out[y*w+x]=1;r^=j;}}return out;}
const pop=v=>{v>>>=0;v-=((v>>>1)&0x55555555);v=(v&0x33333333)+((v>>>2)&0x33333333);return Math.imul((v+(v>>>4))&0x0f0f0f0f,0x01010101)>>>24;};
export function fastApplyMove(b,i,w,h,player,enemy,enemyTerritory,red){
 if(b[i]!==0)return null;
 const all=[null,new Int32Array(h),new Int32Array(h)],live=[null,new Int32Array(h),new Int32Array(h)];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let v=b[y*w+x];if(!v)continue;const c=v===1||v===3?1:2;all[c][y]|=1<<x;if(v<3)live[c][y]|=1<<x;}
 const before=live[enemy].slice(),oy=Math.floor(i/w),ox=i%w;all[player][oy]|=1<<ox;live[player][oy]|=1<<ox;const blue=3-red;
 let cached=null;if(enemyTerritory&&enemy===red){cached=new Int32Array(h);for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(enemyTerritory[y*w+x])cached[y]|=1<<x;}
 for(let round=0;round<20;round++){let changed=false;for(const wall of [red,blue]){const victim=3-wall,mask=round===0&&wall===enemy&&wall===red&&cached?cached:flood(live[wall],w,h);for(let y=0;y<h;y++){const next=all[victim][y]&~mask[y];if(live[victim][y]!==next){live[victim][y]=next;changed=true;}}}if(!changed)break;}
 let captured=0;for(let y=0;y<h;y++)captured+=pop(before[y]&~live[enemy][y]);
 const out=b.slice();out[i]=player;for(let y=0;y<h;y++)for(const c of [1,2]){let row=all[c][y];while(row){const j=row&-row,x=31-Math.clz32(j);out[y*w+x]=(live[c][y]&j)?c:c+2;row^=j;}}
 return {board:out,captured,selfCaptured:out[i]===player+2};
}

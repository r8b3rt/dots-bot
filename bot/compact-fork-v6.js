import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';
import { proveForkGain } from './fork-defense.js';

const OURS = 1;
const THEIR = 2;

function vicinity(index, width, height, radius) {
  const x = index % width;
  const y = Math.floor(index / width);
  const out = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height) out.push(index + dx + dy * width);
    }
  }
  return out;
}

// A two-point pocket can be worth saving when the normal search already
// completes cleanly. Require an actual fork against its selected move and
// prove that the alternative does not concede another such fork anywhere.
export function avoidCompactFork(board, width, height, red, last, choice, root, deadline) {
  if (!last || !Number.isInteger(choice) || board[choice] || root.captures[1].length
    || root.captures[2].length || performance.now() >= deadline) return -1;
  const initial = materialScore(board), origin=last[0]+last[1]*width;
  if (initial < 4 || !vicinity(origin,width,height,2).includes(choice)) return -1;
  const play = (p,i,c,zone) => applyMove(p,i,width,height,c,3-c,zone,red).board;
  const old=play(board,choice,OURS,root.masks[THEIR]);
  if (materialScore(old)!==initial || old[choice]!==OURS) return -1;
  const budget=()=>performance.now()<deadline;
  const fork = (p, index, friendly) => {
    const next=play(p,index,THEIR,friendly);
    const mat=materialScore(next);
    if (mat < initial) return true;
    const mask=enclosed(next,width,height,OURS);
    const ends=captureMoves(next,width,height,THEIR,OURS,mask,red)
      .filter(m=>m.count>=2 && materialScore(play(next,m.index,THEIR,mask))<initial).map(m=>m.index);
    if (ends.length<2) return false;
    const result=proveForkGain(next,THEIR,ends,play,deadline,Math.max(1,mat-initial+2));
    return result===null?null:result>0;
  };
  const existing=enclosed(old,width,height,OURS);
  const threats=captureMoves(old,width,height,THEIR,OURS,existing,red);
  if (threats.length) return -1;
  for (const index of vicinity(origin,width,height,2)) {
    if (!budget()) return -1;
    if (old[index] || board[index] || existing[index]
      || !vicinity(index,width,height,1).some(i=>old[i]===THEIR)) continue;
    if (fork(old,index,existing)!==true) continue;
    const fixed=play(board,index,OURS,root.masks[THEIR]);
    if (fixed[index]!==OURS || materialScore(fixed)<initial
      || reserveMargin(fixed,width,height)<reserveMargin(old,width,height)) continue;
    const zone=enclosed(fixed,width,height,OURS);
    if (captureMoves(fixed,width,height,THEIR,OURS,zone,red).length) continue;
    let secure = true;
    for (let reply=0; reply<fixed.length; reply++) {
      if (!budget()) return -1;
      if (fixed[reply]) continue;
      if (zone[reply] && red!==THEIR) {
        // Their blue intrusions die before closing an enemy wall.
        const entry=play(fixed,reply,THEIR,zone);
        if (entry[reply]===4 && materialScore(entry)>=initial
          && entry.every((v,i)=>i===reply||v===fixed[i])) continue;
      }
      // An isolated exterior placement cannot create a two-finish
      // closure, but apply it normally if it changes any old stone.
      if (!zone[reply] && !vicinity(reply,width,height,1).some(i=>fixed[i]===THEIR)) {
        const quiet = play(fixed, reply, THEIR, zone);
        if (materialScore(quiet) === materialScore(fixed)
          && quiet.every((v,i)=>i===reply||v===fixed[i])) continue;
      }
      if (fork(fixed,reply,zone)!==false) {secure=false;break;}
    }
    if (secure && budget()) return index;
  }
  return -1;
}

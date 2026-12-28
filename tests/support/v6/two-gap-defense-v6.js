import { applyMove, captureMoves, enclosed, materialScore, reserveMargin } from './index.js';

const OURS = 1, THEIRS = 2;

// A wall with two missing stones can grow into a ladder in which every direct
// block adds another victim. Measure the strongest potential closure after
// every hostile preparation, not just preparations near the last move.
export function twoGapRisk(board, width, height, redCode, deadline, threshold = 5, frontierOnly = false) {
  const own = enclosed(board, width, height, OURS);
  // When no existing single closure reaches the threshold, an isolated
  // preparation cannot complete a cycle with just one additional stone:
  // it would have only one live friendly neighbour. Keep the general scan
  // unchanged unless this optional proof precondition holds.
  const frontier = frontierOnly && (captureMoves(board,width,height,THEIRS,OURS,own,redCode)[0]?.count??0)<threshold;
  const adjacentEnemy = i => {
    const x=i%width,y=Math.floor(i/width);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)
      if((dx||dy)&&x+dx>=0&&x+dx<width&&y+dy>=0&&y+dy<height&&board[i+dx+dy*width]===THEIRS)return true;
    return false;
  };
  const alarms = [];
  for (let i = 0; i < board.length; i++) {
    if (performance.now() >= deadline) return null;
    if (board[i] !== 0 || frontier && !adjacentEnemy(i)) continue;
    const after = applyMove(board, i, width, height, THEIRS, OURS, own, redCode).board;
    if (after[i] !== THEIRS) continue;
    const zone = enclosed(after, width, height, OURS);
    const endings = captureMoves(after, width, height, THEIRS, OURS, zone, redCode);
    if ((endings[0]?.count ?? 0) < threshold) continue;
    const danger = endings.filter(m => m.count >= threshold).map(m => ({ index: m.index, count: m.count }));
    alarms.push({ index: i, count: danger[0].count, endings: danger });
  }
  if (performance.now() >= deadline) return null;
  alarms.sort((a,b) => b.count-a.count || a.index-b.index);
  const peak = alarms[0]?.count ?? 0;
  const pairs = new Map();
  for (const alarm of alarms) for (const end of alarm.endings) {
    const key = [alarm.index, end.index].sort((a,b)=>a-b).join(':');
    pairs.set(key, Math.max(pairs.get(key) ?? 0, end.count));
  }
  return { peak, burden: [...pairs.values()].reduce((a,b)=>a+b,0), alarms };
}

// Change a quiet move only for a substantial, completely compared decrease
// in wall exposure, without sacrificing points, the existing capture option
// or any exclusive waiting cell. An unfinished comparison is not evidence.
export function preemptTwoGapWall(board, width, height, redCode, choice, root, deadline) {
  if (!Number.isInteger(choice) || board[choice] || performance.now() >= deadline
      || root.captures[OURS].length || root.captures[THEIRS].length) return -1;
  const play = i => applyMove(board, i, width, height, OURS, THEIRS, root.masks[THEIRS], redCode).board;
  const selected = play(choice);
  const material = materialScore(selected);
  if (selected[choice] !== OURS || material !== materialScore(board)) return -1;
  const own = enclosed(selected,width,height,OURS), foe = enclosed(selected,width,height,THEIRS);
  if (captureMoves(selected,width,height,THEIRS,OURS,own,redCode).length) return -1;
  // Act before a four-point gap grows into a forced ladder. While a game is
  // close, or the concession allowance is already used, smaller alarms matter.
  const losses = board.reduce((n,cell)=>n+Number(cell===3),0);
  const inDanger = materialScore(board) <= 6 || losses >= 4;
  const threshold = inDanger ? 3 : 5;
  const risk = twoGapRisk(selected,width,height,redCode,deadline,threshold);
  const minPeak = inDanger ? Math.max(4,Math.ceil(Math.sqrt(board.length)/5))
    : Math.max(8,Math.ceil(Math.sqrt(board.length)/3));
  if (!risk || risk.peak < minPeak) return -1;
  const reserve = reserveMargin(selected,width,height);
  const attack = captureMoves(selected,width,height,OURS,THEIRS,foe,redCode)[0]?.count ?? 0;
  const candidates = new Set();
  for (const {index,endings} of risk.alarms.slice(0,4)) {
    candidates.add(index);
    for (const end of endings.slice(0,3)) candidates.add(end.index);
  }
  let best = -1, bestRisk = risk, bestCost = Infinity;
  for (const i of candidates) {
    if (performance.now() >= deadline) break;
    if (i === choice || board[i] !== 0) continue;
    const result = play(i);
    if (result[i] !== OURS || materialScore(result) < material) continue;
    const ours = enclosed(result,width,height,OURS), theirs = enclosed(result,width,height,THEIRS);
    // Never dismantle an already completed safe pool. It is permissible to
    // postpone creating one new waiting cell in order to avoid a major trap.
    if (root.masks[OURS].some((v,j)=>v && !root.masks[THEIRS][j] && !board[j] &&
      j !== i && (!ours[j] || theirs[j])) || captureMoves(result,width,height,THEIRS,OURS,ours,redCode).length) continue;
    const lostNew = own.reduce((n,v,j)=>n+Number(v && !foe[j] && !selected[j] && (!ours[j] || theirs[j])),0);
    const reserveCost = Math.max(0,reserve-reserveMargin(result,width,height));
    const attackCost = Math.max(0,attack-(captureMoves(result,width,height,OURS,THEIRS,theirs,redCode)[0]?.count ?? 0));
    if (lostNew > 1 || reserveCost > 1 || ((lostNew || reserveCost || attackCost) && (!inDanger || risk.peak < 8))) continue;
    const next = twoGapRisk(result,width,height,redCode,deadline,threshold);
    if (!next) break;
    const cost = Math.max(lostNew,reserveCost)*2 + attackCost*2;
    if (next.peak > risk.peak - 2 - cost || next.burden > risk.burden) continue;
    // Compare net risk reduction, not just the raw number of enclosed dots.
    // A speculative attack is not material, but is still priced in the choice.
    const net = next.peak + cost, bestNet = bestRisk.peak + (best < 0 ? 0 : bestCost);
    if (net < bestNet || (net === bestNet && (cost < bestCost || next.burden < bestRisk.burden))) {
      best = i; bestRisk = next; bestCost = cost;
      if (!next.peak && !cost) break;
    }
  }
  return best;
}

// A large, already existing two-gap wall must be cut before the clock-sensitive
// development/search stages. In a close opening the loss of a large group is
// irreversible even if a later immediate-block guard finds a legal move.
export function guardCriticalOpeningWall(board,width,height,redCode,root,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  const material=materialScore(board);
  if(board.length<100||board.length>1024||occupied<scale||occupied>7*scale||
    material<0||material>6||root.captures[OURS].length||root.captures[THEIRS].length||
    performance.now()>=deadline)return -1;
  const floor=reserveMargin(board,width,height);
  // In a sparse tied opening an opponent can prepare a six-point wall
  // long before the established guard's usual occupancy threshold.
  // Require a completely neutral reserve and a stronger residual proof.
  const sparse=occupied<4*scale;
  if(sparse&&(material!==0||floor!==0))return -1;
  const risk=twoGapRisk(board,width,height,redCode,deadline,Math.max(6,Math.ceil(scale/4)));
  if(!risk||!risk.alarms.length)return -1;
  const candidates=new Set();
  for(const a of risk.alarms.slice(0,4)){
    candidates.add(a.index);
    for(const e of a.endings.slice(0,3))candidates.add(e.index);
  }
  for(const i of candidates){
    if(performance.now()>=deadline)return -1;
    if(board[i])continue;
    const save=applyMove(board,i,width,height,OURS,THEIRS,root.masks[THEIRS],redCode).board;
    if(save[i]!==OURS||materialScore(save)<material||reserveMargin(save,width,height)<floor)continue;
    const own=enclosed(save,width,height,OURS),foe=enclosed(save,width,height,THEIRS);
    if(root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])))continue;
    if(captureMoves(save,width,height,THEIRS,OURS,own,redCode).length)continue;
    const residual=twoGapRisk(save,width,height,redCode,deadline,sparse?3:4);
    if(residual&&residual.peak===0&&performance.now()<deadline)return i;
  }
  return -1;
}

// A sparse counterattack must interrupt a developing three-gap wall while
// there is still a choice. Blocking the first two-gap alarm can already be
// too late if the enemy can extend the wall into a forced ladder.
export function guardSparseCounterwall(board,w,h,red,root,last,deadline){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  if(!last||board.length<100||board.length>1024||occupied<scale||occupied>2*scale||
    materialScore(board)!==0||reserveMargin(board,w,h)!==0||
    root.captures[OURS].length||root.captures[THEIRS].length||performance.now()>=deadline)return -1;
  const origin=last[0]+last[1]*w, threshold=Math.max(5,Math.ceil(scale/4));
  const around=(i,r)=>{const a=[],x=i%w,y=Math.floor(i/w);for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++)
    if(x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h)a.push(i+dx+dy*w);return a;};
  const play=(b,i,c)=>applyMove(b,i,w,h,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,w,h,c,3-c,enclosed(b,w,h,3-c),red);
  const local=around(origin,2).filter(i=>!board[i]&&around(i,1).some(j=>board[j]===THEIRS))
    .sort((a,b)=>Math.max(Math.abs(a%w-last[0]),Math.abs(Math.floor(a/w)-last[1]))-Math.max(Math.abs(b%w-last[0]),Math.abs(Math.floor(b/w)-last[1]))||a-b);
  let baseline;
  for(const i of local){
    if(performance.now()>=deadline)return -1;
    const save=play(board,i,OURS);
    if(save[i]!==OURS||materialScore(save)!==0||reserveMargin(save,w,h)<0||caps(save,THEIRS).length||
      (caps(save,OURS)[0]?.count??0)<3)continue;
    const own=enclosed(save,w,h,OURS),foe=enclosed(save,w,h,THEIRS);
    if(root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])))continue;
    // The counterattack must occupy a real hostile preparation cell.
    const enemy=play(board,i,THEIRS);
    if(enemy[i]!==THEIRS||materialScore(enemy)!==0)continue;
    const threat=twoGapRisk(enemy,w,h,red,deadline,threshold,true);
    if(!threat)return -1;
    if(threat.peak<threshold)continue;
    baseline??=twoGapRisk(board,w,h,red,deadline,1,true);
    if(!baseline)return -1;
    if(baseline.peak>2)continue;
    const residual=twoGapRisk(save,w,h,red,deadline,1,true);
    if(!residual)return -1;
    if(residual.peak>baseline.peak||residual.burden>baseline.burden)continue;
    let safe=true;
    // Check the whole enemy frontier, including disconnected preparations
    // next to another enemy stone. An expired comparison is not a proof.
    for(const j of root.free){
      if(performance.now()>=deadline)return -1;
      if(save[j]||!around(j,1).some(k=>save[k]===THEIRS))continue;
      const p=play(save,j,THEIRS);
      if(p[j]!==THEIRS)continue;
      if(materialScore(p)<0){safe=false;break;}
      const next=twoGapRisk(p,w,h,red,deadline,threshold,true);
      if(!next)return -1;
      if(next.peak>=threshold){safe=false;break;}
    }
    if(safe&&performance.now()<deadline)return i;
  }
  return -1;
}
// A positive score is not a license to concede a growing wall. Before
// development, compare complete two-gap threat maps, including small forks.
// A cut must protect existing reserves and never trade away captured points.
export function guardLeadingWall(board,width,height,redCode,root,deadline,last){
  const scale=Math.sqrt(board.length),occupied=board.length-root.free.length;
  const material=materialScore(board);
  if(board.length<100||board.length>1024||occupied<4*scale||occupied>9*scale||
    material<1||root.captures[OURS].length||root.captures[THEIRS].length||
    performance.now()>=deadline)return -1;
  const losses=board.reduce((n,cell)=>n+Number(cell===3),0);
  const floor=reserveMargin(board,width,height);
  const risk=twoGapRisk(board,width,height,redCode,deadline,1);
  if(!risk||risk.peak<2)return -1;
  const candidates=new Set();
  for(const alarm of risk.alarms.slice(0,6)){
    candidates.add(alarm.index);
    for(const end of alarm.endings.slice(0,4))candidates.add(end.index);
  }
  let best=-1,bestRisk=risk;
  // When two cuts remove exactly the same risk, stay close to the active
  // enemy frontier rather than selecting by array-index order.
  const distance=i=>last?Math.abs(i%width-last[0])+Math.abs(Math.floor(i/width)-last[1]):0;
  for(const i of candidates){
    if(performance.now()>=deadline)break;
    if(board[i])continue;
    const save=applyMove(board,i,width,height,OURS,THEIRS,root.masks[THEIRS],redCode).board;
    if(save[i]!==OURS||materialScore(save)<material||reserveMargin(save,width,height)<floor||
      save.reduce((n,cell)=>n+Number(cell===3),0)>losses)continue;
    const own=enclosed(save,width,height,OURS),foe=enclosed(save,width,height,THEIRS);
    if(root.masks[OURS].some((v,j)=>v&&!root.masks[THEIRS][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])))continue;
    if(captureMoves(save,width,height,THEIRS,OURS,own,redCode).length)continue;
    const residual=twoGapRisk(save,width,height,redCode,deadline,1);
    if(!residual)break;
    if(residual.peak>=risk.peak||residual.burden>=risk.burden)continue;
    if(residual.peak<bestRisk.peak||residual.peak===bestRisk.peak&&(residual.burden<bestRisk.burden||
      residual.burden===bestRisk.burden&&distance(i)<distance(best))){
      best=i;bestRisk=residual;
      if(!residual.peak)break;
    }
  }
  // Only fully evaluated candidates can become best, even on budget expiry.
  return best;
}

import { inspectRace, race } from './anchor-route-v6.js';
import {
  chooseHeuristicMove as legacyMove, buildBoard, applyMove, captureMoves, enclosed,
  rankMoves, evaluatePosition, materialScore, findFreeIndex, reserveMargin,
} from './index.js';
import { requestBudget } from './time-budget.js';
import { solveEndgame } from './endgame.js';
import { proveForkGain } from './fork-defense.js';
import { scanField, analyzeReserve, waitingBalance } from './reserve-v6.js';
import { sparseCounterthreat } from './counterthreat-v6.js';
import { shoulderDefense } from './shoulder-defense-v6.js';
import { frontierDefense } from './frontier-defense-v6.js';
import { ladderDefense, shallowForkDefense } from './ladder-defense-v6.js';
import { quietRelief } from './quiet-relief-v6.js';
import { guardOuterPerimeter, guardCompactTiedGap } from './frontier-cut-v6.js';
import { guardActiveEnclosure } from './active-enclosure-v6.js';
import { guardContourTempo } from './contour-tempo-v6.js';
import { guardStrategicPerimeter } from './strategic-perimeter-v6.js';
import { inspectContourRace, chooseContourRace } from './contour-race-v6.js';
import { inspectHorizon, chooseHorizon, guardGroundedLead } from './contour-horizon-v6.js';
import { develop, nearbyPincer } from './development-v6.js';
import { poolMove } from './pool-planner-v6.js';
import { tactical } from './contour-tactical-v6.js';
import { inspectPortfolio, choosePortfolio } from './portfolio-v6.js';
import { inspectPoolRace, choosePoolRace } from './pool-race-v6.js';
import { preemptTwoGapWall, twoGapRisk, guardCriticalOpeningWall, guardLeadingWall, guardSparseCounterwall } from './two-gap-defense-v6.js';
import { immediateZeroDefense, preemptConcessionFork, preemptQuietGap, preemptCounterblock, activeOpeningCut, preemptThreeGapWall, guardEstablishedReserve, guardNeutralWall, guardEarlyForkCluster, guardLateThreeGapWall, guardSparseIsolatedFork, guardDeferredForkCapture, guardOpeningDoubleFork, guardDevelopingThreeGapWall, guardSettledIsolatedFork, guardOpeningPressure, guardEarlyReserveGap, guardQuietPairedGap, guardLeadingFrontier, guardTiedFrontier } from './zero-concession-v6.js';

const OURS = 1;
const THEIRS = 2;
const EMPTY = 0;
const EXPIRED = Symbol('search deadline');

function coordinates(index, width) {
  return index < 0 ? null : { x: index % width, y: Math.floor(index / width) };
}

function moveIndex(move, board, width, height) {
  if (!move || !Number.isInteger(move.x) || !Number.isInteger(move.y)
    || move.x < 0 || move.y < 0 || move.x >= width || move.y >= height) return -1;
  const index = move.y * width + move.x;
  return board[index] === EMPTY ? index : -1;
}

// Consider preparations on every part of the frontier, alternating the two
// ends of the candidate list to avoid giving one edge all the probe budget.
function preparationCandidates(board, width, height, redCode, scan, deadline) {
  const frontier = [null, [], []];
  for (const index of scan.free) {
    if (scan.masks[OURS][index] || scan.masks[THEIRS][index]) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    const adjacent = [0, 0, 0];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const cell = board[index + dx + dy * width];
        if (cell === OURS || cell === THEIRS) adjacent[cell]++;
      }
    }
    for (const color of [OURS, THEIRS]) {
      if (adjacent[color] >= 2) frontier[color].push(index);
    }
  }
  const found = [];
  const probes = Math.min(Math.max(frontier[OURS].length, frontier[THEIRS].length),
    Math.max(4, Math.floor(24000 / board.length)));
  for (let offset = 0; offset < probes; offset++) {
    for (const color of [OURS, THEIRS]) {
      if (performance.now() >= deadline) return found;
      const list = frontier[color];
      if (offset >= list.length) continue;
      const index = list[offset % 2 ? list.length - 1 - Math.floor(offset / 2) : Math.floor(offset / 2)];
      if (index === undefined) continue;
      const next = applyMove(board, index, width, height, color, 3 - color, scan.masks[3 - color], redCode).board;
      const reply = scanField(next, width, height, redCode);
      if (reply.captures[color].length) {
        found.push({ index, color, count: reply.captures[color][0].count, closures: reply.captures[color] });
      }
    }
  }
  for (const candidate of found.sort((a, b) => b.count - a.count)) {
    if (performance.now() >= deadline) break;
    if (candidate.closures.length < 2) continue;
    const color = candidate.color;
    const next = applyMove(board, candidate.index, width, height, color, 3 - color,
      scan.masks[3 - color], redCode).board;
    const gain = proveForkGain(next, color, candidate.closures.slice(0, 4).map(move => move.index),
      (position, index, turn) => applyMove(position, index, width, height, turn, 3 - turn, undefined, redCode).board,
      deadline, 1);
    // Two closure cells only count as independent when at least one retains
    // a material gain after every legal opposing move.
    candidate.proven = gain === 1;
  }
  return found;
}

function chooseMoveCore(request, { checkpoint,onProof } = {}) {
  if (request.field.infinite) return legacyMove(request, { checkpoint });

  const started = performance.now();
  const budget = requestBudget(request);
  const remaining = request.field.width * request.field.height - request.points.red.length - request.points.blue.length;
  const clockShare = Number.isFinite(request.timeLeftMs)
    ? request.timeLeftMs / Math.max(1, Math.ceil(remaining / 2))
    : Infinity;
  let deadline = started + Math.max(0, Math.min(budget * 0.82, clockShare));
  const { board, width, height } = buildBoard(request);
  const redCode = request.you === 'red' ? OURS : THEIRS;
  let best = findFreeIndex(board, width, height);
  if (best < 0) return null;
  const remember = move => {
    const index = moveIndex(move, board, width, height);
    if (index >= 0) {
      best = index;
      checkpoint?.(coordinates(best, width));
    }
  };
  remember(coordinates(best, width));
  if (remaining === board.length || remaining === 1) return coordinates(best, width);

  const check = () => {
    if (performance.now() >= deadline) throw EXPIRED;
  };
  const simulate = (position, index, color, masks) =>
    applyMove(position, index, width, height, color, 3 - color, masks?.[3 - color], redCode).board;
  function protectQuietChoice() {
    let alreadyProtected = false;
    // Use spare time only. Never change the existing legal result without a
    // concrete forced line and a replacement preserving the position's floor.
    const redLadder = redCode === OURS && remaining * 2 >= board.length
      && board.length - remaining >= 20 && materialScore(board) > 0;
    const blueLate = redCode === THEIRS && remaining * 3 <= board.length
      && remaining >= 10 && materialScore(board) >= 8;
    if ((redLadder || blueLate) && board.length <= 1024 && budget >= 330) {
      const until = Math.min(started + budget * 0.94, started + clockShare,
        performance.now() + (redLadder ? 165 : 78));
      if (performance.now() < until) {
        const root = scanField(board,width,height,redCode);
        const guard = redLadder ? ladderDefense : shallowForkDefense;
        const cut = guard(board,width,height,redCode,request.last,best,root,until);
        if (cut >= 0) {
          remember(coordinates(cut,width));
          onProof?.();return coordinates(best,width);
        }
      }
    }
    // Sparse/mid-opening wall protection, using only spare time and keeping
    // the existing checkpoint unless a concrete trap and safe cut are proven.
    if (remaining * 5 >= board.length * 3 && board.length - remaining >= 20
      && board.length <= 1024 && budget >= 220
      && redCode === THEIRS) {
      const until = Math.min(started + budget * 0.94, started + clockShare, performance.now() + 105);
      if (performance.now() < until) {
        const root = scanField(board, width, height, redCode);
        if (!root.captures[OURS].length && !root.captures[THEIRS].length) {
          const replacement = remaining * 4 >= board.length * 3
            ? shoulderDefense(board,width,height,redCode,request.last,best,until)
            : -1;
          const cut = replacement >= 0 ? replacement
            : frontierDefense(board,width,height,redCode,request.last,best,root,until);
          if (cut >= 0) {
            remember(coordinates(cut,width));
            onProof?.();return coordinates(best,width);
          }
        }
      }
    }
    // With a solid lead, examine the small preparations that can grow into
    // large closures. Exhausting this budget leaves the established move.
    if (redCode === THEIRS && remaining * 20 <= board.length * 11
      && remaining >= 20 && board.length <= 1024 && budget >= 330 && materialScore(board) >= 12) {
      const now = performance.now();
      const until = Math.min(started + budget * 0.94, started + clockShare, now + 145);
      if (now < until) {
        const root = scanField(board,width,height,redCode);
        const large = remaining * 3 > board.length ? shallowForkDefense(board,width,height,redCode,
          request.last,best,root,Math.min(until,now+72),Math.max(6,Math.floor(Math.sqrt(board.length)/4))) : -1;
        const cut = large >= 0 ? large : ladderDefense(board,width,height,redCode,request.last,best,root,until,true);
        if (cut >= 0) {
          remember(coordinates(cut,width));
          onProof?.();return coordinates(best,width);
        }
      }
    }
    // Keep the successful blue openings untouched. In a tied red opening,
    // a proved four-point fork merits a cut if it keeps the full safe reserve.
    if (redCode === OURS && remaining * 4 >= board.length * 3 && board.length - remaining >= 20
      && board.length <= 1024 && budget >= 330 && materialScore(board) === 0) {
      const until = Math.min(started + budget * 0.94, started + clockShare, performance.now() + 85);
      if (performance.now() < until) {
        const cut = frontierDefense(board,width,height,redCode,request.last,best,
          scanField(board,width,height,redCode),until,true);
        if (cut >= 0) {
          remember(coordinates(cut,width));
          onProof?.();return coordinates(best,width);
        }
      }
    }
    // Guard the concession budget only while comfortably ahead. Do not
    // change openings or trade away our own immediate capture for one point.
    if (redCode === THEIRS && remaining * 5 <= board.length * 3 && remaining >= 20
      && board.length <= 1024 && budget >= 330 && materialScore(board) >= 12) {
      const lost = board.reduce((n,cell)=>n+Number(cell===3),0);
      if (lost === 4 || lost === 5) {
        const until = Math.min(started + budget * 0.94, started + clockShare, performance.now() + 85);
        if (performance.now() < until) {
          const cut = shallowForkDefense(board,width,height,redCode,request.last,best,
            scanField(board,width,height,redCode),until,1);
          if (cut >= 0) {
            remember(coordinates(cut,width));
            onProof?.();return coordinates(best,width);
          }
        }
      }
    }
    // When narrowly ahead, suppress only a substantial pressure cluster
    // and only if the existing counterattack and all safe cells survive.
    if (redCode === THEIRS && remaining * 3 > board.length
      && remaining * 4 <= board.length * 3 && board.length <= 1024 && budget >= 330
      && materialScore(board) >= 4 && materialScore(board) <= 7
      && board.reduce((lost,cell)=>lost+Number(cell===3),0)>=2) {
      const until = Math.min(started + budget * 0.94, started + clockShare, performance.now() + 95);
      if (performance.now() < until) {
        const cut = quietRelief(board,width,height,redCode,request.last,best,
          scanField(board,width,height,redCode),until);
        if (cut >= 0) { remember(coordinates(cut,width)); alreadyProtected = true;onProof?.(); }
      }
    }
    // Long two-gap walls are dangerous even before either side has a lead.
    // Leave the quiet legacy/search choice intact unless a completed, broader
    // comparison preserves the material and reserve and reduces the exposure.
    if (board.length >= 100 && board.length <= 1024 && remaining >= 12
      && board.length - remaining >= 24 && budget >= 330) {
      const until = Math.min(started + budget * 0.94, started + clockShare,
        performance.now() + Math.min(230, budget * 0.18));
      if (performance.now() < until) {
        const root = scanField(board,width,height,redCode);
        const cut = preemptTwoGapWall(board,width,height,redCode,best,root,until);
        if (cut >= 0) { remember(coordinates(cut,width)); onProof?.();return coordinates(best,width); }
      }
    }
    if (!alreadyProtected && board.length >= 100 && board.length <= 1024 && remaining >= 8
      && board.length - remaining >= 16 && budget >= 330) {
      const until = Math.min(started + budget * 0.94, started + clockShare,
        performance.now() + Math.min(145,budget*0.15));
      if (performance.now() < until) {
        const root=scanField(board,width,height,redCode);
        const cut=preemptQuietGap(board,width,height,redCode,best,root,until);
        const fork=cut>=0?cut:preemptConcessionFork(board,width,height,redCode,request.last,best,root,until);
        if(fork>=0) {
          remember(coordinates(fork,width));
          onProof?.();return coordinates(best,width);
        }
      }
    }
    // Do not steal time from established tactical and reserve guards.
    if (!alreadyProtected && board.length >= 100 && board.length <= 1024 && remaining >= 8
      && board.length - remaining >= board.length/3 && budget >= 330) {
      const until=Math.min(started+budget*0.96,started+clockShare,performance.now()+Math.min(190,budget*0.20));
      if(performance.now()<until) {
        const root=scanField(board,width,height,redCode);
        const cut=preemptCounterblock(board,width,height,redCode,best,root,until);
        if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
      }
    }
    if (!alreadyProtected && board.length >= 100 && board.length <= 1024 && remaining >= 8 && budget >= 330) {
      const occupied=board.length-remaining;
      if(occupied<=3*Math.sqrt(board.length)||occupied>=board.length*0.45){
        const until=Math.min(started+budget*0.96,started+clockShare,performance.now()+Math.min(420,budget*0.45));
        if(performance.now()<until){
          const root=scanField(board,width,height,redCode);
          const cut=occupied<=Math.sqrt(board.length)
            ? activeOpeningCut(board,width,height,redCode,best,root,until)
            : occupied>=board.length*0.45?preemptThreeGapWall(board,width,height,redCode,request.last,best,root,until)
            : guardEstablishedReserve(board,width,height,redCode,best,root,until);
          if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
        }
      }
    }
    // Long-range complete-group contours are considered before the smaller
    // attacking plans, but never override a completed earlier tactical proof.
    if(!alreadyProtected&&budget>=500&&board.length>=100&&board.length<=1024){
      const until=Math.min(started+clockShare,started+budget*.96,performance.now()+Math.min(720,budget*.40));
      if(performance.now()<until){
        const wide=guardStrategicPerimeter(board,width,height,redCode,best,scanField(board,width,height,redCode),until);
        if(wide>=0){remember(coordinates(wide,width));return coordinates(best,width);}
      }
    }
    // Existing defensive proofs and immediate captures always take priority.
    // Spend remaining time on a validated large attacking contour instead
    // of an otherwise quiet placement which merely preserves the position.
    if(!alreadyProtected&&budget>=330&&board.length>=100&&board.length<=1024){
      const until=Math.min(started+clockShare,started+budget*0.96,performance.now()+Math.min(330,budget*0.28));
      if(performance.now()<until){
        const cut=guardActiveEnclosure(board,width,height,redCode,best,scanField(board,width,height,redCode),request.last,until);
        if(cut>=0){remember(coordinates(cut,width));return coordinates(best,width);}
      }
    }
    if(!alreadyProtected&&budget>=330&&board.length>=100&&board.length<=1024){
      const until=Math.min(started+clockShare,started+budget*.96,performance.now()+Math.min(480,budget*.25));
      if(performance.now()<until){
        const tempo=guardContourTempo(board,width,height,redCode,best,scanField(board,width,height,redCode),request.last,until);
        if(tempo>=0){remember(coordinates(tempo,width));return coordinates(best,width);}
      }
    }
    return coordinates(best, width);
  }
  // A concrete major fork in a tied developed position gets its own
  // completed proof before time-sensitive legacy candidate selection.
  const scale=Math.sqrt(board.length),occupied=board.length-remaining;
  if(board.length>=100&&board.length<=1024&&occupied>=3*scale&&occupied<=5*scale&&
    budget>=330&&materialScore(board)===0&&reserveMargin(board,width,height)>=scale/2){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(220,budget*0.25));
    const cut=guardNeutralWall(board,width,height,redCode,request.last,scanField(board,width,height,redCode),until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  // Protect major early/midgame walls before the broad search spends its
  // wall-clock budget on development (especially under simultaneous requests).
  const openingMaterial=materialScore(board);
  // In a developed small lead a completely quiet frontier can conceal a
  // three-gap wall. Give its existing full proof priority before generic
  // wall scans consume the clock, but don't override any immediate threat.
  const developingReserve=board.length>=100&&board.length<=1024&&budget>=330&&
    occupied>=5*scale&&occupied<=6*scale&&openingMaterial>=8&&openingMaterial<=12&&
    reserveMargin(board,width,height)>=1&&reserveMargin(board,width,height)<=scale/4;
  let quietDevelopingChecked=false;
  const developingLosses=developingReserve?board.reduce((n,cell)=>n+Number(cell===3),0):0;
  if(developingReserve&&developingLosses>=1&&developingLosses<=3){
    const t=performance.now(),root=scanField(board,width,height,redCode);
    if(!root.captures[OURS].length&&!root.captures[THEIRS].length){
      const until=Math.min(started+clockShare,started+budget*0.88,t+Math.min(760,budget*0.79));
      const risk=twoGapRisk(board,width,height,redCode,until,1,true);
      if(risk&&risk.peak===0){
        quietDevelopingChecked=true;
        const cut=guardDevelopingThreeGapWall(board,width,height,redCode,root,until,request.last);
        if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
      }
    }
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  if(budget>=330&&openingMaterial===0&&occupied>=scale&&occupied<=4*scale&&
    (board.length>=576&&board.length<=1024||board.length>=100&&board.length<=256)){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(460,budget*0.52));
    const root=scanField(board,width,height,redCode);
    const cut=board.length>=576?guardOuterPerimeter(board,width,height,redCode,root,request.last,until)
      :guardCompactTiedGap(board,width,height,redCode,root,request.last,until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  if(board.length>=100&&board.length<=1024&&budget>=330&&openingMaterial===0&&occupied>=scale&&occupied<=6*scale&&
    reserveMargin(board,width,height)>=1&&reserveMargin(board,width,height)<=scale/4){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(760,budget*0.65));
    const cut=guardTiedFrontier(board,width,height,redCode,scanField(board,width,height,redCode),request.last,until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  const sparseWall=board.length>=100&&board.length<=1024&&budget>=330&&
    occupied>=scale&&occupied<4*scale&&openingMaterial===0&&reserveMargin(board,width,height)===0;
  if(board.length>=100&&board.length<=1024&&(sparseWall||occupied>=4*scale&&occupied<=9*scale)&&
    budget>=330&&openingMaterial>=0&&(openingMaterial>0||occupied<=7*scale)){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(420,budget*0.33));
    const root=scanField(board,width,height,redCode);
    let cut=guardCriticalOpeningWall(board,width,height,redCode,root,until);
    if(cut<0&&sparseWall&&occupied<=2*scale)cut=guardSparseCounterwall(board,width,height,redCode,root,request.last,until);
    if(cut<0&&openingMaterial>0)cut=guardLeadingWall(board,width,height,redCode,root,until,request.last);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  if(board.length>=100&&board.length<=1024&&budget>=330&&openingMaterial>=6&&((occupied>=3*scale&&occupied<=4.5*scale&&openingMaterial<=12)||(occupied>=board.length*0.7&&remaining>=12&&openingMaterial<=scale/2))){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(350,budget*0.32));
    const root=scanField(board,width,height,redCode);
    const cut=guardEarlyForkCluster(board,width,height,redCode,root,until);
    const late=cut>=0?cut:guardLateThreeGapWall(board,width,height,redCode,root,request.last,until);
    if(late>=0){remember(coordinates(late,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  if(board.length>=100&&board.length<=1024&&budget>=330&&openingMaterial>=4&&openingMaterial<=10&&occupied>=3*scale&&occupied<=5*scale){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(280,budget*0.25));
    const cut=guardDeferredForkCapture(board,width,height,redCode,scanField(board,width,height,redCode),until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  // Keep the strongest verified dual pressure even when the broad search
  // might finish a different number of positional evaluations under load.
  if(board.length>=100&&board.length<=1024&&budget>=330&&openingMaterial===0&&occupied>=3*scale&&occupied<3.5*scale&&reserveMargin(board,width,height)===0){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(390,budget*0.45));
    const cut=guardOpeningPressure(board,width,height,redCode,scanField(board,width,height,redCode),until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  // In the midgame the opening wall guard is no longer applicable. A large
  // exposed frontier can still erase the lead, so afford a complete bounded
  // scan before the clock-sensitive search chooses quiet development.
  if(board.length>=100&&board.length<=1024&&budget>=330&&occupied>9*scale&&
    occupied<board.length*2/3&&openingMaterial>=scale/2&&reserveMargin(board,width,height)<=scale/3){
    const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(380,budget*0.40));
    const cut=guardLeadingFrontier(board,width,height,redCode,scanField(board,width,height,redCode),request.last,until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
    deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
  }
  // Preserve the material and established reserve before more speculative growth.
  if(board.length>=100&&board.length<=1024&&budget>=330&&openingMaterial>=6){
    const early=occupied>=3.5*scale&&occupied<4*scale&&openingMaterial<=12;
    const matureWall=occupied>=7*scale&&occupied<=9*scale&&openingMaterial>=scale&&openingMaterial<=scale*1.25&&reserveMargin(board,width,height)>=scale;
    const developing=(!quietDevelopingChecked&&occupied>=5*scale&&occupied<=7*scale&&openingMaterial>=8&&openingMaterial<=12)||matureWall;
    const earlyReserve=occupied>=4*scale&&occupied<=5*scale&&openingMaterial>=6&&openingMaterial<=8&&reserveMargin(board,width,height)>scale/2;
    const settled=occupied>=board.length*0.5&&occupied<board.length*2/3&&openingMaterial>=scale*0.75;
    if(early||developing||settled||earlyReserve){
      const t=performance.now(),until=Math.min(started+clockShare,deadline,t+Math.min(matureWall?680:developing?460:180,budget*(matureWall?0.70:developing?0.48:0.22)));
      const root=scanField(board,width,height,redCode);
      const cut=early?guardOpeningDoubleFork(board,width,height,redCode,root,until):developing?guardDevelopingThreeGapWall(board,width,height,redCode,root,until,request.last):earlyReserve?guardEarlyReserveGap(board,width,height,redCode,root,until):guardSettledIsolatedFork(board,width,height,redCode,root,until);
      if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
      deadline=Math.min(deadline+performance.now()-t,started+budget*0.95);
    }
  }
  // Protect an existing winning position before the broader search can
  // consume the clock on a quiet move. A qualified fork is fully checked.
  if (remaining >= 10 && remaining * 3 <= board.length
    && materialScore(board) >= Math.max(8, Math.floor(Math.sqrt(board.length) / 2))
    && clockShare >= budget * 0.95 && budget >= 120) {
    const guardStart = performance.now();
    try {
      check();
      // Near the end, blue cannot rely on its own first-settlement escape.
      // Give a large existing lead enough time for the complete reply proof.
      const forkBudget = redCode === THEIRS ? Math.min(90, budget * 0.16) : Math.min(55, budget * 0.13);
      const until = Math.min(deadline, guardStart + forkBudget);
      const defense = protectLead(scanField(board, width, height, redCode), board, until);
      if (defense >= 0) {
        remember(coordinates(defense, width));
        onProof?.();return coordinates(best,width);
      }
    } catch (error) {
      if (error !== EXPIRED) throw error;
    }
    // Reserve room for the original search when the guard has no answer.
    // The worker still has its own hard deadline and last legal checkpoint.
    deadline = Math.min(deadline + performance.now() - guardStart, started + budget * 0.95);
  }
  // Prove the red opening cut before broad search can consume the clock.
  // The fallback is only the quiet probe; we return a replacement only after
  // a complete proof that it preserves the material floor and waiting cells.
  if (redCode === OURS && remaining * 4 >= board.length * 3 && board.length - remaining >= 20
    && board.length <= 1024 && budget >= 200 && materialScore(board) === 0) {
    const now = performance.now();
    const until = Math.min(deadline, now + Math.min(140, budget * 0.6));
    if (now < until) {
      const cut = frontierDefense(board,width,height,redCode,request.last,best,
        scanField(board,width,height,redCode),until,true);
      if (cut >= 0) {
        remember(coordinates(cut,width));
        onProof?.();return coordinates(best,width);
      }
      deadline = Math.min(deadline + performance.now() - now, started + budget * 0.95);
    }
  }
  // The legacy policy is always a root candidate and the fallback if the
  // experimental search fails to finish a complete iteration.
  let verified = false;
  remember(legacyMove({ ...request, moveTimeoutMs: Math.max(0, Math.min(budget, deadline - performance.now())) },
    { checkpoint: remember, verified: () => { verified = true; } }));
  if(sparseWall&&occupied<=2*scale){
    const t=performance.now(),until=Math.min(started+clockShare,started+budget*0.96,t+Math.min(80,budget*0.12));
    const cut=guardSparseIsolatedFork(board,width,height,redCode,best,scanField(board,width,height,redCode),until);
    if(cut>=0){remember(coordinates(cut,width));onProof?.();return coordinates(best,width);}
  }
  // Established proofs can extend further than the general bounded search.
  if (verified) { onProof?.();return protectQuietChoice(); }
  const legacy = best;

  const density = remaining / board.length;
  const baseWidth = Math.max(2, Math.min(7, Math.floor((90 + (1 - density) * 25) / Math.sqrt(board.length))));

  function candidates(position, scan, color, ply, forcingOnly = false) {
    check();
    if (scan.free.length <= 9 && !forcingOnly) return scan.free;
    const enemy = 3 - color;
    const moves = new Set();
    if (ply === 0) moves.add(legacy);
    for (const lists of [scan.captures[color], scan.captures[enemy]]) {
      for (const move of lists) moves.add(move.index);
    }
    const quiet = findFreeIndex(position, width, height, scan.masks[color], scan.masks[enemy]);
    if (quiet >= 0) moves.add(quiet);
    if (forcingOnly) return [...moves];

    const cap = ply === 0 ? baseWidth : Math.max(2, baseWidth - ply);
    // Both sides' territory closures are candidates, even when distant from
    // the current contact area. Internal waiting moves remain legal.
    for (const side of [color, enemy]) {
      const closures = captureMoves(position, width, height, side, EMPTY, scan.masks[3 - side], redCode);
      for (const move of closures.slice(0, Math.max(1, Math.floor(cap / 2)))) moves.add(move.index);
    }
    const waiting = scan.free.find(index => scan.masks[color][index] && !scan.masks[enemy][index]);
    if (waiting !== undefined) moves.add(waiting);
    if (ply === 0 || (ply === 1 && !scan.captures[OURS].length && !scan.captures[THEIRS].length)) {
      const probeDeadline = Math.min(deadline, performance.now() + (ply === 0
        ? Math.min(35, budget * 0.035) : Math.min(8, budget * 0.008)));
      const preparations = preparationCandidates(position, width, height, redCode, scan, probeDeadline);
      preparations.sort((a, b) => Number(Boolean(b.proven)) - Number(Boolean(a.proven)) || b.count - a.count);
      for (const move of preparations.slice(0, cap)) moves.add(move.index);
      for (const move of preparations.filter(item => item.proven && item.color !== color)) {
        for (const { index } of move.closures.slice(0, 4)) moves.add(index);
      }
    }
    const ranked = rankMoves(position, width, height, color, enemy, cap,
      Math.min(deadline, performance.now() + Math.min(20, budget * 0.02)),
      scan.masks[color], scan.masks[enemy], [], redCode, true);
    for (const move of ranked ?? []) moves.add(move.index);
    check();
    return [...moves];
  }

  function evaluate(position, scan, turn) {
    const material = materialScore(position);
    if (!scan.free.length) return material * 5000;
    check();
    // Keep the existing positional terms, with a symmetric material weight.
    const ownDead = position.reduce((count, cell) => count + Number(cell === 3), 0);
    const ordinary = evaluatePosition(position, width, height, false) + ownDead * 400;
    const profile = analyzeReserve(position, width, height, redCode, scan, check);
    const ours = profile.sides[OURS];
    const theirs = profile.sides[THEIRS];
    const reserveBalance = ours.retained - theirs.retained;
    const phase = 1 - scan.free.length / board.length;
    // Reserve matters more as open space disappears. Never account for a
    // point as both captured material and a future waiting move.
    const estimate = waitingBalance(profile, turn);
    return ordinary + reserveBalance * (1 - phase) * 460 + estimate * phase * phase * 5000;
  }

  function minimax(position, turn, depth, extra, alpha, beta, ply, materialOnly = false) {
    check();
    const scan = scanField(position, width, height, redCode);
    if (!scan.free.length) return materialScore(position) * 5000;
    const tacticalLeaf = depth <= 0;
    if (tacticalLeaf && (extra <= 0
      || (!scan.captures[OURS].length && !scan.captures[THEIRS].length))) {
      return materialOnly ? materialScore(position) * 5000 : evaluate(position, scan, turn);
    }
    let value = turn === OURS ? -Infinity : Infinity;
    for (const index of candidates(position, scan, turn, ply, tacticalLeaf)) {
      check();
      const after = simulate(position, index, turn, scan.masks);
      const child = minimax(after, 3 - turn, depth - 1, tacticalLeaf ? extra - 1 : extra, alpha, beta, ply + 1, materialOnly);
      if (turn === OURS) {
        value = Math.max(value, child);
        alpha = Math.max(alpha, value);
      } else {
        value = Math.min(value, child);
        beta = Math.min(beta, value);
      }
      if (alpha >= beta) break;
    }
    return value;
  }

  function immediateRisk(position) {
    check();
    const scan = scanField(position, width, height, redCode);
    const dead = b => b.reduce((sum, cell) => sum + Number(cell === 3), 0);
    let lost = dead(position);
    let material = materialScore(position);
    for (const { index } of scan.captures[THEIRS]) {
      check();
      const after = simulate(position, index, THEIRS, scan.masks);
      lost = Math.max(lost, dead(after));
      material = Math.min(material, materialScore(after));
    }
    return { lost, material };
  }

  // The beam search can miss a preparatory reply. Before exchanging both a
  // better material floor and a larger reserve for a quiet move, check every
  // legal first reply, including remote moves outside the normal beam.
  function provesPromptCompensation(position, floor, proofDeadline) {
    const start = scanField(position, width, height, redCode);
    const urgent = start.captures[THEIRS].map(move => move.index);
    const replies = new Set([...urgent, ...start.free]);
    for (const index of replies) {
      if (performance.now() >= proofDeadline) return false;
      const after = simulate(position, index, THEIRS, start.masks);
      const next = scanField(after, width, height, redCode);
      if (!next.free.length) {
        if (materialScore(after) <= floor) return false;
        continue;
      }
      const quiet = findFreeIndex(after, width, height, next.masks[OURS], next.masks[THEIRS]);
      const answers = new Set([...next.captures[OURS].map(move => move.index),
        ...next.captures[THEIRS].map(move => move.index)]);
      if (quiet >= 0) answers.add(quiet);
      let compensated = false;
      for (const answer of answers) {
        if (performance.now() >= proofDeadline) return false;
        const leaf = simulate(after, answer, OURS, next.masks);
        if (materialScore(leaf) <= floor) continue;
        if (immediateRisk(leaf).material > floor) {
          compensated = true;
          break;
        }
      }
      if (!compensated) return false;
    }
    return replies.size > 0;
  }

  // A large chain can take several safe zones with it. When we already
  // lead, veto the current move only if an actual opponent preparation
  // forces a swing to a loss and a bounded check finds a safe replacement.
  function findLosingFork(position, until) {
    const ourTerritory = enclosed(position, width, height, OURS);
    const startMasks = [null, ourTerritory];
    const ply = (p, index, color) => simulate(p, index, color);
    const last = request.last;
    const distance = index => last ? Math.max(Math.abs(index % width - last[0]),
      Math.abs(Math.floor(index / width) - last[1])) : 0;
    const free = [];
    for (let i = 0; i < position.length; i++) if (position[i] === EMPTY) free.push(i);
    free.sort((a, b) => distance(a) - distance(b));
    const before = materialScore(position);
    for (const index of free) {
      if (performance.now() >= until) return null;
      const x = index % width;
      const y = Math.floor(index / width);
      let neighbour = false;
      for (let dy = -1; dy <= 1 && !neighbour; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy) && x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height
            && position[index + dx + dy * width] === THEIRS) {
            neighbour = true;
            break;
          }
        }
      }
      const next = simulate(position, index, THEIRS, startMasks);
      const score = materialScore(next);
      // A wholly isolated, unchanged placement cannot form a closed contour
      // with just one further stone. Keep placements that change any group.
      if (!neighbour && score === before && next.every((cell, i) => i === index || cell === position[i])) continue;
      // This guard is for preparations, not immediate captures.
      if (score <= 0) continue;
      // Only their finishing moves are needed here. Do not spend the
      // defense deadline rebuilding our unrelated attack list on each probe.
      const defenderTerritory = enclosed(next, width, height, OURS);
      const endings = captureMoves(next, width, height, THEIRS, OURS, defenderTerritory, redCode);
      if (endings.length < 2) continue;
      const finalMasks = [null, defenderTerritory];
      const critical = [];
      for (const reply of endings.slice(0, 6)) {
        if (performance.now() >= until) return null;
        if (materialScore(simulate(next, reply.index, THEIRS, finalMasks)) < 0) critical.push(reply.index);
      }
      if (critical.length < 2) continue;
      const gain = proveForkGain(next, THEIRS, critical, ply, until, score + 1);
      if (gain === null) return null;
      if (gain >= score + 1) return [index, ...critical];
    }
    return [];
  }

  function protectLead(root, baseline, until) {
    const initial = materialScore(board);
    if (initial <= 0) return -1;
    const floor = immediateRisk(baseline).material;
    if (floor <= 0 || performance.now() >= until) return -1;
    const alarm = findLosingFork(baseline, until);
    if (!alarm?.length) return -1;
    const reserve = reserveMargin(baseline, width, height);
    for (const index of alarm) {
      if (performance.now() >= until) break;
      if (board[index] !== EMPTY) continue;
      const defensive = simulate(board, index, OURS, root.masks);
      if (immediateRisk(defensive).material < floor || reserveMargin(defensive, width, height) < reserve) continue;
      const other = findLosingFork(defensive, until);
      if (other !== null && other.length === 0) return index;
    }
    return -1;
  }

  function reserveFloor(position) {
    let floor = reserveMargin(position, width, height);
    const scan = scanField(position, width, height, redCode);
    for (const index of scan.free) {
      check();
      const after = simulate(position, index, THEIRS, scan.masks);
      floor = Math.min(floor, reserveMargin(after, width, height));
    }
    return floor;
  }

  try {
    check();
    if (remaining <= 9) {
      const solved = solveEndgame(board, (position, index, color) => simulate(position, index, color), deadline, 9);
      if (solved?.solved || solved?.depth >= 3) remember(coordinates(solved.move, width));
      onProof?.();return coordinates(best,width);
    }
    const root = scanField(board, width, height, redCode);
    let anchor = legacy;
    let baseline = simulate(board, anchor, OURS, root.masks);
    let baselineRisk = immediateRisk(baseline);

    // Check clear tactical gains before broad search can use up its budget.
    // Only prefer a capture that survives the immediate opposing capture
    // scan, improves the floor, and does not spend our waiting reserve.
    if (root.captures[OURS][0]?.count >= 3) {
      const currentMaterial = materialScore(board);
      const waiting = reserveMargin(baseline, width, height);
      const tacticalDeadline = Math.min(deadline, performance.now() + Math.min(20, budget * 0.02));
      for (const { index, count } of root.captures[OURS].slice(0, 4)) {
        if (count < 3 || performance.now() >= tacticalDeadline) break;
        if (index === anchor) continue;
        const after = simulate(board, index, OURS, root.masks);
        const material = materialScore(after);
        if (material < currentMaterial + 3 || reserveMargin(after, width, height) < waiting) continue;
        const risk = immediateRisk(after);
        if (performance.now() >= tacticalDeadline) break;
        if (risk.lost > baselineRisk.lost || risk.material < material
          || risk.material < baselineRisk.material + 3) continue;
        anchor = index;
        baseline = after;
        baselineRisk = risk;
        remember(coordinates(anchor, width));
      }
    }

    const roots = candidates(board, root, OURS, 0);
    const quietRoot = !root.captures[OURS].length && !root.captures[THEIRS].length;
    const threat = quietRoot && budget >= 200
      ? sparseCounterthreat(board, width, height, redCode, root,
        Math.min(deadline, performance.now() + Math.min(14, budget * 0.02)))
      : -1;
    const newThreat = threat >= 0 && !roots.includes(threat);
    if (newThreat) roots.push(threat);
    const baselineReserve = quietRoot ? reserveMargin(baseline, width, height) : 0;
    const hasReserve = quietRoot && root.free.some(index => root.masks[OURS][index] !== root.masks[THEIRS][index]);
    let baselineReserveFloor;
    // Each completed iteration compares the same root list, including 0.5.0.
    // After three plies, extend active capture sequences by two more plies.
    for (const extra of [0, 2]) {
      let chosen = best;
      let alpha = -Infinity;
      const ordered = [best, ...roots.filter(index => index !== best)];
      for (const index of ordered) {
        check();
        const after = simulate(board, index, OURS, root.masks);
        const value = minimax(after, THEIRS, 2, extra, alpha, Infinity, 1);
        if (value > alpha) {
          alpha = value;
          chosen = index;
        }
      }
      if (chosen !== anchor) {
        const proposed = simulate(board, chosen, OURS, root.masks);
        const risk = immediateRisk(proposed);
        // A sacrifice is acceptable when the actual material search shows
        // compensation. A positional bonus alone cannot justify equal trades.
        const captureFloorDrop = root.captures[OURS][0]?.count >= 3
          && risk.material < baselineRisk.material
          && (anchor !== legacy || materialScore(baseline) > materialScore(board));
        // The short positional pass cannot give up a sound material gain.
        // Leave that decision to the longer, capture-extended comparison.
        if (captureFloorDrop && extra === 0) continue;
        const givesUpBoth = risk.material < baselineRisk.material
          && materialScore(baseline) > materialScore(board)
          && materialScore(proposed) < materialScore(baseline)
          && reserveMargin(proposed, width, height) < reserveMargin(baseline, width, height);
        if (givesUpBoth && (extra === 0 || !provesPromptCompensation(proposed, baselineRisk.material,
          Math.min(deadline, performance.now() + Math.min(20, budget * 0.02))))) continue;
        let needsCompensation = captureFloorDrop
          || (risk.lost > baselineRisk.lost && risk.material <= baselineRisk.material);
        if (quietRoot && risk.material <= baselineRisk.material
          && (hasReserve || baselineReserve !== 0 || reserveMargin(proposed, width, height) !== 0)) {
          baselineReserveFloor ??= reserveFloor(baseline);
          needsCompensation ||= reserveFloor(proposed) < baselineReserveFloor;
        }
        // A newly surfaced threat must beat the established move on
        // material search, not just on a positional score. A single block
        // against the distant capture is a real reply.
        if (newThreat && chosen === threat) {
          if (extra === 0) continue;
          needsCompensation = true;
        }
        if (needsCompensation) {
          const previous = minimax(baseline, THEIRS, 2, extra, -Infinity, Infinity, 1, true);
          const current = minimax(proposed, THEIRS, 2, extra, -Infinity, Infinity, 1, true);
          if (current <= previous) chosen = anchor;
        }
      }
      remember(coordinates(chosen, width));
    }
  } catch (error) {
    if (error !== EXPIRED) throw error;
  }
  return protectQuietChoice();
}

// Keep the existing deeper result if it already denies immediate captures.
// Only replace an unsafe quiet move, rather than overriding a planned
// counter-capture or a proven long-line defense before search begins.
function chooseMoveStandard(request, options = {}) {
  const started=performance.now(), budget=requestBudget(request);
  const choice=chooseMoveCore(request,options);
  if(!choice||request.field.infinite||budget<120||request.field.width*request.field.height>1024)return choice;
  const {board,width,height}=buildBoard(request), red=request.you==='red'?OURS:THEIRS;
  const index=moveIndex(choice,board,width,height);
  if(index<0)return choice;
  const remaining=board.reduce((n,cell)=>n+Number(cell===EMPTY),0);
  const clockShare=Number.isFinite(request.timeLeftMs)?request.timeLeftMs/Math.max(1,Math.ceil(remaining/2)):Infinity;
  const end=started+Math.min(budget*0.97,clockShare);
  if(performance.now()>=end)return choice;
  const root=scanField(board,width,height,red);
  if(!root.captures[THEIRS].length){
    const cut=guardQuietPairedGap(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(140,budget*0.18)));
    if(cut<0||cut===index){
      // A sparse zero-reserve opening has no protected waiting pool yet.
      // Compare early quiet moves before a small ring forks; do not reopen
      // any developed-position or compact-board proof from the core.
      if(board.length>=324&&board.length-remaining<=2*Math.sqrt(board.length)&&
        materialScore(board)===0&&reserveMargin(board,width,height)===0){
        const tempo=guardContourTempo(board,width,height,red,index,root,request.last,Math.min(end,performance.now()+Math.min(280,budget*.20)));
        if(tempo>=0){const result=coordinates(tempo,width);options.checkpoint?.(result);return result;}
      }
      // The exact guards above primarily retain an established lead; when
      // already behind, keep looking for a way outside a large net.
      if(materialScore(board)<0&&budget>=500){
        const wide=guardStrategicPerimeter(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(720,budget*.4)));
        if(wide>=0){const result=coordinates(wide,width);options.checkpoint?.(result);return result;}
      }
      return choice;
    }
    const result=coordinates(cut,width);options.checkpoint?.(result);options.onProof?.();return result;
  }
  const after=applyMove(board,index,width,height,OURS,THEIRS,root.masks[THEIRS],red).board;
  const enemy=captureMoves(after,width,height,THEIRS,OURS,enclosed(after,width,height,OURS),red);
  if(!enemy.length||materialScore(after)!==materialScore(board))return choice;
  const cut=immediateZeroDefense(board,width,height,red,root,Math.min(end,performance.now()+30));
  if(cut<0||cut===index)return choice;
  const save=applyMove(board,cut,width,height,OURS,THEIRS,root.masks[THEIRS],red).board;
  // Do not dodge one small closure at the price of a much larger developing wall.
  const risk=twoGapRisk(save,width,height,red,Math.min(end,performance.now()+80),Math.max(2,enemy[0].count+1));
  if(!risk)return choice;
  if(risk.peak>enemy[0].count){
    // In a secure lead, do not concede a small immediate capture for a
    // quiet tempo when the only alternative risk is a bounded future gap.
    // No attack or established reserve may be lost by the immediate block.
    const scale=Math.sqrt(board.length),occupied=board.length-remaining;
    if(occupied<6*scale||occupied>9*scale||materialScore(board)<scale/2||
      reserveMargin(board,width,height)<scale/2||root.captures[OURS].length||
      root.captures[THEIRS].length!==1||enemy[0].count>2||risk.peak>3||
      reserveMargin(save,width,height)<reserveMargin(board,width,height)||
      captureMoves(after,width,height,OURS,THEIRS,enclosed(after,width,height,THEIRS),red).length)return choice;
  }
  const result=coordinates(cut,width); options.checkpoint?.(result);options.onProof?.(); return result;
}

// Compare the completed general-engine result with a bounded strategic
// portfolio. A verified tactical or reserve proof retains priority.
// No search time is taken from the established algorithm.
function chooseMoveContourRace(request,options={}){
  const started=performance.now(),budget=requestBudget(request);
  let protectedChoice=false;
  const choice=chooseMoveStandard(request,{...options,onProof:()=>{protectedChoice=true;options.onProof?.();}});
  if(!choice||protectedChoice||request.field.infinite||budget<900||
    request.field.width*request.field.height<100||request.field.width*request.field.height>1024)return choice;
  const {board,width,height}=buildBoard(request),red=request.you==='red'?OURS:THEIRS;
  const index=moveIndex(choice,board,width,height);if(index<0)return choice;
  const remaining=board.reduce((n,x)=>n+Number(x===EMPTY),0);
  const share=Number.isFinite(request.timeLeftMs)?request.timeLeftMs/Math.max(1,Math.ceil(remaining/2)):Infinity;
  const end=started+Math.min(budget*.97,share);
  if(end-performance.now()<110)return choice;
  const root=scanField(board,width,height,red);
  const plan=inspectContourRace(board,width,height,red,root,Math.min(end,performance.now()+Math.min(85,budget*.05)));
  if(!plan)return choice;
  const proposed=chooseContourRace(board,width,height,red,index,root,plan,end);
  if(proposed<0||proposed===index)return choice;
  const move=coordinates(proposed,width);options.checkpoint?.(move);options.onProof?.();return move;
}

// A quiet proof is not a guarantee against a new, wider enemy contour. Keep
// all earlier tactical code unchanged, compare actual completed responses
// only with unused wall-clock budget, and preserve material and safe pools.
function chooseMoveHorizon(request,options={}){
  const started=performance.now(),budget=requestBudget(request);
  let proven=false;const choice=chooseMoveContourRace(request,{...options,onProof:()=>{proven=true;options.onProof?.();}});
  if(!choice||request.field.infinite||budget<900||request.field.width*request.field.height<100||request.field.width*request.field.height>1024)return choice;
  const {board,width,height}=buildBoard(request),red=request.you==='red'?OURS:THEIRS,index=moveIndex(choice,board,width,height);
  if(index<0)return choice;
  const remaining=board.reduce((n,x)=>n+Number(x===EMPTY),0),share=Number.isFinite(request.timeLeftMs)?request.timeLeftMs/Math.max(1,Math.ceil(remaining/2)):Infinity;
  const end=started+Math.min(budget*.96,share);
  if(proven||end-performance.now()<100)return choice;
  const root=scanField(board,width,height,red);
  if(root.captures[OURS].length||root.captures[THEIRS].length)return choice;
  const grounded=guardGroundedLead(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(180,budget*.12)));
  if(grounded>=0){const result=coordinates(grounded,width);options.checkpoint?.(result);return result;}
  if(end-performance.now()<135)return choice;
  const horizon=inspectHorizon(board,width,height,red,root,Math.min(end,performance.now()+Math.min(100,budget*.07)));
  if(!horizon)return choice;
  const proposal=chooseHorizon(board,width,height,red,index,root,horizon,Math.min(end,performance.now()+Math.min(520,budget*.3)));
  if(proposal<0)return choice;
  const result=coordinates(proposal,width);options.checkpoint?.(result);return result;
}

// Preserve every prior tactical result as the baseline. The opening planner
// may substitute a quiet development only after checking material, safe pools,
// bounded long contours and the strongest tested replies. It never extends
// the service deadline or removes an existing tactical capability.
function chooseMoveDevelopment(request,options={}){
  const started=performance.now(),budget=requestBudget(request);
  let proven=false;
  const choice=chooseMoveHorizon(request,{...options,onProof:()=>{proven=true;options.onProof?.();}});
  // The earlier proof belongs to its selected move, not to an arbitrary
  // later positional alternative. Do not retain the proof flag while silently
  // replacing the move with an unproved development move.
  if(proven){options.onDecision?.('proof-retained');return choice;}
  const n=request.field.width*request.field.height;
  if(!choice||request.field.infinite||budget<900||n<100||n>1024)return choice;
  const occupied=request.points.red.length+request.points.blue.length;
  if(occupied<6||occupied>Math.sqrt(n)*5)return choice;
  const share=Number.isFinite(request.timeLeftMs)?request.timeLeftMs/Math.max(1,Math.ceil((n-occupied)/2)):Infinity;
  const end=started+Math.min(budget*.97,share);
  if(end-performance.now()<100)return choice;
  const {board,width,height}=buildBoard(request),red=request.you==='red'?OURS:THEIRS,index=moveIndex(choice,board,width,height);
  if(index<0)return choice;
  const root=scanField(board,width,height,red);
  const proposed=develop(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(280,budget*.15)));
  if(proposed<0)return choice;
  const pincer=occupied<=Math.ceil(Math.sqrt(n)/2)&&nearbyPincer(board,width,height,Array.from(board.keys()).filter(i=>board[i]===OURS)); options.onDecision?.(pincer?'development-pincer':'development');
  const result=coordinates(proposed,width);options.checkpoint?.(result);return result;
}

// A large prospective capture and a shortage of safe waiting moves require
// different responses. Search the critical tactical line first, then develop
// or cut a pool only when the actual reserve/material floor is preserved.
// These bounded passes use only the remaining deadline, leaving the full
// established decision path and its legal checkpoint intact.
function chooseMoveExisting(request,options={}){
  const started=performance.now(),budget=requestBudget(request);
  let proven=false;
  const choice=chooseMoveDevelopment(request,{...options,onProof:()=>{proven=true;options.onProof?.();}});
  const n=request.field.width*request.field.height;
  if(!choice||proven||request.field.infinite||n<100||n>1024||budget<900)return choice;
  const occupied=request.points.red.length+request.points.blue.length;
  if(occupied<12||occupied>n*.7)return choice;
  const share=Number.isFinite(request.timeLeftMs)?request.timeLeftMs/Math.max(1,Math.ceil((n-occupied)/2)):Infinity;
  const end=started+Math.min(budget*.965,share);
  if(end-performance.now()<100)return choice;
  const {board,width,height}=buildBoard(request),red=request.you==='red'?OURS:THEIRS,index=moveIndex(choice,board,width,height);
  if(index<0)return choice;
  const root=scanField(board,width,height,red);
  let proposed=tactical(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(420,budget*.22)));
  if(proposed<0&&end-performance.now()>=100)
    proposed=poolMove(board,width,height,red,index,root,Math.min(end,performance.now()+Math.min(240,budget*.13)));
  if(proposed<0)return choice;
  const result=coordinates(proposed,width);options.checkpoint?.(result);return result;
}

// A wide developing threat deserves predictable search time, rather than
// whichever milliseconds remain after the ordinary search. Keep the existing
// engine unchanged outside this narrow risk class and retain every explicit
// tactical proof. The original legal checkpoint remains the fallback.
function chooseMovePortfolio(request, options = {}) {
  const budget = requestBudget(request), n = request.field.width * request.field.height;
  const occupied = request.points.red.length + request.points.blue.length;
  if (request.field.infinite || n < 100 || n > 1024 || budget < 1600
      || occupied < 10 || occupied > n * .78) return chooseMoveExisting(request, options);
  const { board, width, height } = buildBoard(request), red = request.you === 'red' ? OURS : THEIRS;
  const mat = materialScore(board);
  if (mat > 0 || (mat === 0 && reserveMargin(board, width, height) > 0))
    return chooseMoveExisting(request, options);
  const started = performance.now(), root = scanField(board, width, height, red);
  const plans = inspectPortfolio(board, width, height, red, root, started + 35);
  if (!plans) return chooseMoveExisting(request, options);
  const share = Number.isFinite(request.timeLeftMs) ? request.timeLeftMs / Math.ceil((n - occupied) / 2) : Infinity;
  const end = started + Math.min(budget * .965, share);
  if (end - performance.now() < 1500) return chooseMoveExisting(request, options);
  let proven = false;
  options.onDecision?.('portfolio-baseline'); const baseline = chooseMoveExisting({ ...request, moveTimeoutMs: Math.min(budget * .57,
    Math.max(900, end - performance.now() - 760)) }, { ...options, onProof: () => { proven = true; options.onProof?.(); } });
  if (!baseline || proven) return baseline;
  const index = moveIndex(baseline, board, width, height);
  if (index < 0 || end - performance.now() < 100) return baseline;
  const selected = choosePortfolio(board, width, height, red, index, root, end, plans);
  if (selected < 0) return baseline; options.onDecision?.('portfolio-used');const result = coordinates(selected, width); options.checkpoint?.(result); return result;
}

// Give exact prospective empty-reserve geometry dedicated time only in the
// quiet risk class. The old portfolio retains priority on tactical positions.
function chooseMoveBaseline(request, options = {}) {
  const budget = requestBudget(request), n = request.field.width * request.field.height;
  const occupied = request.points.red.length + request.points.blue.length;
  options.onDecision?.('portfolio');
  if (request.field.infinite || n < 100 || n > 625 || budget < 1750 || occupied < 16 || occupied > n * .65)
    return chooseMovePortfolio(request, options);
  const started = performance.now();
  const { board, width, height } = buildBoard(request), red = request.you === 'red' ? OURS : THEIRS;
  const mat = materialScore(board);
  if (mat > 0 || (mat === 0 && reserveMargin(board, width, height) >= Math.sqrt(n) * .35))
    return chooseMovePortfolio(request, options);
  const share = Number.isFinite(request.timeLeftMs) ? request.timeLeftMs / Math.ceil((n - occupied) / 2) : Infinity;
  const end = started + Math.min(budget * .965, share), root = scanField(board, width, height, red);
  const plans = inspectPoolRace(board, width, height, red, root, Math.min(end, started + 265));
  if (!plans || end - performance.now() < 1450) return chooseMovePortfolio(request, options);
  options.onDecision?.('pool-baseline');
  let proven = false;
  const baseline = chooseMovePortfolio({ ...request, moveTimeoutMs: Math.min(budget * .57,
    Math.max(900, end - performance.now() - 735)) }, { ...options, onProof: () => { proven = true; options.onProof?.(); } });
  if (!baseline || proven) return baseline;
  const index = moveIndex(baseline, board, width, height);
  if (index < 0 || end - performance.now() < 100) return baseline;
  const selected = choosePoolRace(board, width, height, red, index, root, end, plans);
  if (selected < 0) return baseline;
  options.onDecision?.('pool-race');
  const result = coordinates(selected, width); options.checkpoint?.(result); return result;
}
// Early contested groups sometimes need a route toward the edge before the
// enemy closes a wide contour. Restrict the extra search to this phase and
// preserve the established engine and every explicit tactical proof.
export function chooseMove(request, options = {}) {
  const started = performance.now(), n = request.field.width * request.field.height;
  const occupied = request.points.red.length + request.points.blue.length;
  const share = Number.isFinite(request.timeLeftMs) ? request.timeLeftMs / Math.max(1, Math.ceil((n - occupied) / 2)) : Infinity;
  const budget = Math.min(1950, requestBudget(request), share);
  if (request.field.infinite || n < 100 || n > 1024 || occupied < Math.sqrt(n) * 1.5 || occupied > Math.sqrt(n) * 3 || budget < 1750)
    return chooseMoveBaseline(request, options);
  const { board, width, height } = buildBoard(request), red = request.you === 'red' ? OURS : THEIRS;
  if (materialScore(board) !== 0 || reserveMargin(board, width, height) > 0) return chooseMoveBaseline(request, options);
  const root = scanField(board, width, height, red);
  const info = inspectRace(board, width, height, red, root, started + 70);
  if (!info) return chooseMoveBaseline(request, options);
  let proven = false;
  const choice = chooseMoveBaseline({ ...request, moveTimeoutMs: Math.min(budget - 330, started + budget - performance.now() - 350) }, {
    ...options, onProof: () => { proven = true; options.onProof?.(); }
  });
  const end = started + budget * .968;
  if (!choice || proven || performance.now() >= end - 95) return choice;
  const index = moveIndex(choice, board, width, height);
  if (index < 0) return choice;
  const selected = race(board, width, height, red, root, index, info, end);
  if (selected < 0) return choice;
  const move = coordinates(selected, width);
  options.checkpoint?.(move);
  options.onDecision?.('anchor-route-race');
  return move;
}

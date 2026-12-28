import { wallCuts } from './walls.js';
import { applyMove, buildBoard, captureTopology, findFreeIndex, enclosed, materialScore, scanTopologies } from './rules.js';
import { requestBudget } from './time-budget.js';
import { infiniteFallback } from './field-profile.js';

const now = () => Number(process.hrtime.bigint()) / 1e6;

// A graph pass gives both the stones and the empty space behind every
// single remaining exit. Reuse its work arrays between siblings.
function workspace(n) {
  const ints = () => new Int32Array(n);
  return {
    low: ints(), stack: ints(), targets: ints(), spaces: ints(),
    direction: new Uint8Array(n), seen: ints(), captures: ints(), pools: ints(),
  };
}

function geometry(w, h) {
  const cross = [], diagonal = [], center = [];
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    const a = [], d = [];
    if (x) a.push(i - 1);
    if (x + 1 < w) a.push(i + 1);
    for (const offset of [-w, w]) {
      if (i + offset < 0 || i + offset >= w * h) continue;
      a.push(i + offset);
      if (x) d.push(i + offset - 1);
      if (x + 1 < w) d.push(i + offset + 1);
    }
    cross.push(a);
    diagonal.push(d);
    center.push(1 - Math.hypot(x - (w - 1) / 2, y - (h - 1) / 2) / Math.max(w, h));
  }
  return { cross, diagonal, center };
}

function search(board, w, h, red, free, deadline, publish, last) {
  const n = board.length;
  const { cross, diagonal, center } = geometry(w, h);
  const a = workspace(n), b = workspace(n);
  const graphs = [null, a, b];
  // A fixed work budget makes completed iterations reproducible. The
  // wall clock remains an independent emergency brake on slower hosts.
  let nodes = Math.max(48, Math.floor(1900000 / (n + 30)));
  const expired = Symbol('expired');
  const check = () => { if (now() >= deadline) throw expired; };
  const exact = free <= 9;
  const table = new Map();
  const maxEntries = Math.min(30000, Math.floor(4000000 / n));
  const history = [null, new Float64Array(n), new Float64Array(n)];
  let previous = -1;
  let shortlist;
  const safety = new Float64Array(n);
  const alarms = [null, [], []];
  const pairs = [];
  const defenses = new Set();
  const shared = new Int32Array(n);
  const splitRisk = new Int32Array(n);
  const addedRisk = new Int32Array(n);
  const danger = new Float64Array(n);
  const forcedGain = new Int32Array(n);

  // Probe both colours at every plausible wall extension. Compare exits
  // with the original graph so an existing threat is never counted twice.
  const priority = new Float64Array(n);
  const preference = new Float64Array(n);
  function perimeter() {
    if (exact || n > 1600) return;
    const until = now() + (deadline - now()) * 0.1;
    for (const attacker of [2, 1]) {
      const weights = new Float64Array(n);
      for (const { exits, size, mandatory } of wallCuts(board, cross, attacker, () => now() >= until)) {
        if (attacker === 2) {
          for (const i of mandatory) shared[i] += size;
        }
        const weight = size * (exits.length === 2 ? 1 : 0.32);
        for (const i of exits) weights[i] += weight;
      }
      for (let i = 0; i < n; i++) {
        priority[i] += 210 * weights[i];
        preference[i] += Math.min(1150, (attacker === 2 ? 94 : 58) * Math.max(0, weights[i] - 1));
      }
    }
  }

  function preparations() {
    if (exact || n > 2500) return;
    const until = now() + (deadline - now()) * 0.16;
    const trial = workspace(n);
    const routes = new Set();
    const copy = board.slice();
    for (let i = 0; i < n; i++) {
      if (board[i] || now() >= until) continue;
      for (const side of [1, 2]) {
        const base = graphs[side], rival = graphs[3 - side];
        if (!rival.seen[i] || !base.seen[i] || base.captures[i]) continue;
        if (!diagonal[i].some(j => board[j] === side) && !cross[i].some(j => board[j] === side)) continue;
        copy[i] = side;
        captureTopology(copy, w, h, side, 3 - side, null, trial);
        copy[i] = 0;
        let first = 0, second = 0, pool = 0, end = -1;
        for (let j = 0; j < n; j++) {
          if (board[j] || j === i || !rival.seen[j]) continue;
          const gain = trial.captures[j] - base.captures[j];
          if (side === 2 && gain > 0 && !base.captures[j]) {
            const route = Math.min(i, j) * n + Math.max(i, j);
            if (!routes.has(route)) {
              routes.add(route);
              pairs.push({ left: i, right: j, size: gain });
            }
          }
          if (gain > first) { second = first; first = gain; end = j; }
          else second = Math.max(second, gain);
          pool = Math.max(pool, trial.pools[j] - base.pools[j]);
        }
        if (first) alarms[side].push({ i, end, first, second });
        if (side === 2 && first) {
          danger[i] = Math.min(5000, first * 520 + second * 1200);
        }
        if (side === 1) forcedGain[i] = second;
        priority[i] += 620 * first + 1800 * second + 155 * pool;
        preference[i] += (side === 1 ? 1 : 0.18) *
          (Math.min(3, first) * 32 + Math.min(3, second) * 235 + Math.min(4, pool) * 16);
      }
    }
  }

  // If two extra stones turn a quiet wall into a large one-move capture,
  // collect the three missing points. A common gap can stop every route.
  function threeGaps() {
    if (exact || n > 625 || pairs.some(p => p.size >= 3) || defenses.size
      || alarms[2].some(p => p.second > 0)
      || a.captures.some((v, i) => v && !board[i]) || b.captures.some((v, i) => v && !board[i])) return;
    const until = now() + (deadline - now()) * 0.21;
    const frontier = [];
    for (let i = 0; i < n; i++) {
      if (board[i] || !a.seen[i] || !b.seen[i]) continue;
      if (diagonal[i].some(j => board[j] === 2) || cross[i].some(j => board[j] === 2)) frontier.push(i);
    }
    // Do not start a batch that cannot finish within the probe cap.
    if (frontier.length * (frontier.length - 1) > 8000) return;
    const trial = workspace(n);
    const copy = board.slice();
    const seen = new Set(), routes = [];
    for (let x = 0; x < frontier.length; x++) {
      const i = frontier[x];
      copy[i] = 2;
      for (let y = x + 1; y < frontier.length; y++) {
        if (now() >= until) return;
        const j = frontier[y];
        copy[j] = 2;
        captureTopology(copy, w, h, 2, 1, null, trial);
        for (let k = 0; k < n; k++) {
          const size = trial.captures[k];
          if (size < 4 || copy[k] || !a.seen[k] || !b.seen[k]) continue;
          const gaps = [i, j, k].sort((x, y) => x - y);
          const key = gaps.join();
          if (!seen.has(key)) {
            seen.add(key);
            routes.push({ gaps, size });
          }
        }
        copy[j] = 0;
      }
      copy[i] = 0;
    }
    if (routes.length < 2) return;
    const peak = routes.reduce((v, r) => Math.max(v, r.size), 0);
    const urgent = routes.filter(r => r.size * 2 >= peak);
    for (const i of urgent[0].gaps) {
      if (!urgent.every(r => r.gaps.includes(i))) continue;
      priority[i] += 2000 * peak + 250 * shared[i];
      preference[i] += 140 * peak + 40 * shared[i];
      if (urgent.length > 1) defenses.add(i);
    }
  }

  // Both ends of a two-gap wall can close the same pocket. Count it once.
  // A shared exit may simultaneously defuse several independent routes.
  function wallExposure() {
    if (!pairs.length) return;
    // Occupying a pocket can turn a small threat into a larger one even
    // when the new stone is not adjacent to either end of the wall.
    const hypothetical = board.slice();
    for (const { left, right, size } of pairs.slice(0, 100)) {
      check();
      hypothetical[left] = hypothetical[right] = 2;
      const zone = enclosed(hypothetical, w, h, 2);
      hypothetical[left] = hypothetical[right] = 0;
      for (let k = 0; k < n; k++) if (!board[k] && zone[k] && b.seen[k]) addedRisk[k] += size;
    }
    const largest = pairs.reduce((max, p) => Math.max(max, p.size), 0);
    const leading = materialScore(board) > 0;
    const weights = new Float64Array(n);
    const opened = new Int32Array(n);
    let peaks = 0;
    for (const { left, right, size } of pairs) {
      if (size === largest) {
        opened[left]++;
        opened[right]++;
        peaks++;
      }
      weights[left] += size;
      weights[right] += size;
    }
    for (const { i, first, second } of alarms[2]) {
      splitRisk[i] = Math.min(first, second);
      if (second >= 3) defenses.add(i);
    }
    for (let i = 0; i < n; i++) {
      if (!weights[i]) continue;
      const removesPeak = opened[i] === peaks;
      const weight = Math.min(7, weights[i]) * (leading ? 85 : 46);
      const bonus = removesPeak && largest >= 2 ? Math.min(5, largest) * (leading ? 270 : 135) : 0;
      if (removesPeak && largest >= (leading ? 2 : 3)) defenses.add(i);
      preference[i] += weight + bonus;
      priority[i] += weight + bonus;
    }
  }

  // A single threat can force an extension into a double attack. After
  // the direct block, look for a second closing route near either end.
  function ladderRisk(side) {
    const rival = 3 - side;
    if (graphs[side].captures.some((v, j) => v && !board[j])) return;
    const until = now() + (deadline - now()) * 0.12;
    const scratch = workspace(n);
    alarms[side].sort((x, y) => y.first - x.first);
    for (const { i, end, first, second } of alarms[side].slice(0, 20)) {
      if (now() >= until) return;
      // Counter a fork by making the pivot itself capturable. Playing
      // directly on the pivot can strand the whole defending chain.
      if (side === 2 && second && cross[i].length === 4) {
        const gaps = cross[i].filter(j => board[j] === 0);
        if (gaps.length === 2 && cross[i].filter(j => board[j] === 1).length === 2) {
          for (const j of gaps) {
            const answer = gaps.find(k => k !== j);
            if (!b.seen[j] || !b.seen[answer]) continue;
            const guard = applyMove(board, j, w, h, 1, 2, null, red).board;
            const pivot = applyMove(guard, i, w, h, 2, 1, null, red).board;
            const counter = applyMove(pivot, answer, w, h, 1, 2, null, red).board;
            if (counter[i] === 4 && materialScore(counter) > materialScore(board)) {
              priority[j] += 2400;
              preference[j] += 275;
            }
          }
        }
      }
      let risk = second;
      if (!second) {
        const prep = applyMove(board, i, w, h, side, rival, null, red).board;
        const blocked = applyMove(prep, end, w, h, rival, side, null, red).board;
        if (blocked[i] !== side || materialScore(blocked) !== materialScore(board)) continue;
        const nearby = new Set([...diagonal[i], ...cross[i], ...diagonal[end], ...cross[end]]);
        for (const j of nearby) {
          if (now() >= until) return;
          if (blocked[j] || !graphs[rival].seen[j]) continue;
          blocked[j] = side;
          captureTopology(blocked, w, h, side, rival, null, scratch);
          blocked[j] = 0;
          let top = 0, next = 0;
          for (let k = 0; k < n; k++) {
            if (blocked[k] || k === j || !graphs[rival].seen[k]) continue;
            const size = scratch.captures[k];
            if (size > top) { next = top; top = size; }
            else next = Math.max(next, size);
          }
          risk = Math.max(risk, Math.min(first, next));
        }
      }
      if (risk) {
        preference[i] += risk === 1 ? 55 : Math.min(6000, 620 * risk);
        priority[i] += 2200 * risk;
        if (side === 2) danger[i] += 1200 * risk;
      }
    }
  }

  // Evaluate the immediate exchange before spending time on distant lines.
  // A block can revive stones or destroy a wall, so replay actual captures.
  function screen(candidates) {
    if (exact || n > 2500) return;
    const until = now() + (deadline - now()) * 0.18;
    const initial = materialScore(board);
    const canTake = a.captures.some((v, j) => v && !board[j]);
    let floor = -Infinity;
    for (const m of candidates) {
      if (now() >= until) return;
      const after = applyMove(board, m.i, w, h, 1, 2, null, red).board;
      const scan = scanTopologies(after, w, h, red);
      const current = materialScore(after);
      let worst = current;
      for (const reply of scan.captures[2]) {
        if (now() >= until) return;
        const leaf = applyMove(after, reply.index, w, h, 2, 1, null, red).board;
        worst = Math.min(worst, materialScore(leaf));
      }
      const loss = current - worst;
      // A quiet double threat may be better than cashing in one stone.
      const fork = scan.captures[1][1]?.count ?? 0;
      const credit = loss ? 0 : Math.max(0, Math.min(fork, forcedGain[m.i]) - 0.25);
      // A smaller concession can be preferable to a double closure on a
      // large group. Give urgent forks priority over a cosmetic block.
      const rescue = !canTake && splitRisk[m.i] >= Math.max(5, 2 * loss + 1) && current >= initial
        ? 0.6 * splitRisk[m.i] : 0;
      m.floor = worst + credit + rescue - (loss ? 0.1 : 0);
      if (defenses.has(m.i) && !loss && current >= initial && a.seen[m.i]) {
        // With a lead, preserve territory and prefer an active block
        // close to the latest incursion when the same wall has two exits.
        const distance = last ? Math.abs(m.i % w - last[0]) + Math.abs(Math.floor(m.i / w) - last[1]) : 0;
        m.cover = 300 * a.pools[m.i] + Math.max(0, 100 - distance)
          + 150 * (scan.captures[1][0]?.count ?? 0) - 200 * addedRisk[m.i]
          + 400 * splitRisk[m.i];
      }
      floor = Math.max(floor, m.floor);
      safety[m.i] = 100 * Math.min(3, worst - initial) - 330 * Math.min(3, loss);
    }
    const safe = candidates.filter(m => m.floor >= floor);
    const cover = Math.max(0, ...safe.map(m => m.cover ?? 0));
    shortlist = new Set(safe.filter(m => !cover || m.cover === cover).map(m => m.i));
    publish(shortlist.values().next().value);
  }

  function inspect(pos, side, ply, depth, preferred) {
    captureTopology(pos, w, h, 1, 2, null, a);
    captureTopology(pos, w, h, 2, 1, null, b);
    const us = graphs[side], them = graphs[3 - side];
    let material = 0, reserve = 0, shape = 0, neutral = 0;
    let bestTake = 0, bestLoss = 0, secondLoss = 0;
    const moves = [];
    // Count solid sides around each possible target. Two opposing sides
    // are a ladder seed, three are urgent, border stones cannot be killed.
    const pressure = new Int8Array(n);
    for (let i = 0; i < n; i++) {
      if (pos[i] >= 3) {
        material += pos[i] === side + 2 ? -1 : 1;
        continue;
      }
      if (!pos[i]) {
        if (!us.seen[i]) reserve++;
        if (!them.seen[i]) reserve--;
        if (us.seen[i] && them.seen[i]) neutral++;
      }
      if (cross[i].length < 4) continue;
      let own = 0, enemy = 0;
      for (const j of cross[i]) {
        if (pos[j] === side) own++;
        if (pos[j] === 3 - side) enemy++;
      }
      pressure[i] = own - enemy;
      if (pos[i]) {
        const ours = pos[i] === side;
        const danger = ours ? enemy : own;
        const support = ours ? own : enemy;
        const risk = danger >= 3 ? 115 : danger === 2 ? 42 : danger * 7;
        shape += (ours ? 1 : -1) * (center[i] * 5 - risk / (1 + support));
      } else if (us.seen[i] && them.seen[i]) {
        // Empty diamonds are future waiting moves, contested gaps are not.
        if (!enemy) shape += own === 3 ? 64 : own === 2 ? 15 : own;
        if (!own) shape -= enemy === 3 ? 64 : enemy === 2 ? 15 : enemy;
      }
    }

    for (let i = 0; i < n; i++) {
      if (pos[i]) continue;
      if (!ply && shortlist && !shortlist.has(i)) continue;
      const inside = !them.seen[i], saved = !us.seen[i];
      const take = inside && side !== red ? 0 : us.captures[i];
      const loss = saved && side === red ? 0 : them.captures[i];
      bestTake = Math.max(bestTake, take);
      if (loss > bestLoss) { secondLoss = bestLoss; bestLoss = loss; }
      else secondLoss = Math.max(secondLoss, loss);
      const pool = us.pools[i], cut = them.pools[i];
      const forcing = take || loss;
      if (!exact && depth <= 0 && !forcing) continue;
      let link = 0, split = 0, attack = 0, defend = 0, contact = 0;
      for (const j of diagonal[i]) {
        if (pos[j] === side) link++;
        if (pos[j] === 3 - side) split++;
      }
      for (const j of cross[i]) {
        if (pos[j] === 3 - side) {
          contact++;
          if (pressure[j] >= 2) attack++;
        } else if (pos[j] === side) {
          if (pressure[j] <= -2) defend++;
        }
      }
      let order = 10000 * Math.max(take, loss) + 600 * take + 300 * loss
        + 350 * (pool + cut) + 380 * attack + 280 * defend
        + 38 * link + 24 * split + 13 * contact + 16 * center[i]
        - (cross[i].length < 4 ? 25 : 0) - (inside && !take ? 50000 : saved ? 5000 : 0);
      if (!ply) order += priority[i];
      if (ply === 1) order += danger[i];
      if (i === preferred) order += 1e8;
      order += Math.min(30, history[side][i]);
      moves.push({ i, order, simulate: exact || inside || take > 0, forcing });
    }
    // A reserve is worth roughly half a point when the neutral moves run
    // out. Never include initiative or territory in the final game score.
    const bonus = neutral < 18 ? 490 : 360;
    const value = material * 1000 + reserve * bonus + shape
      + bestTake * 850 - secondLoss * 740 - bestLoss * 45;
    moves.sort((l, r) => r.order - l.order || l.i - r.i);
    const width = ply === 0 ? 32 : ply === 1 ? 14 : ply === 2 ? 9 : 6;
    if (!exact && moves.length > width) moves.length = width;
    return { moves, value, bestTake };
  }

  function visit(pos, side, depth, alpha, beta, ply) {
    check();
    if (--nodes < 0 && !exact) throw expired;
    if (ply === free) {
      let score = 0;
      for (const c of pos) if (c >= 3) score += c === side + 2 ? -1000 : 1000;
      return score;
    }
    const key = depth > 0 && n <= 1024 ? String(side) + String.fromCharCode(...pos) : null;
    const cached = key && table.get(key);
    if (cached?.depth === depth && (cached.type === 'exact' ||
      (cached.type === 'lower' && cached.value >= beta) ||
      (cached.type === 'upper' && cached.value <= alpha))) return cached.value;
    const { moves, value, bestTake } = inspect(pos, side, ply, depth, ply ? cached?.move : previous);
    // Continue through direct threats, including countercaptures. When
    // defending, allow declining the block rather than following a ladder
    // off the board. The estimated cost is the largest pending capture.
    if (depth <= 0 && (exact || !moves.length || depth <= -4)) return value;
    let best = -Infinity, choice = -1;
    const start = alpha;
    if (depth <= 0 && !bestTake) {
      best = value - 955 * Math.max(...moves.map(m => m.forcing));
      alpha = Math.max(alpha, best);
      if (alpha >= beta) return best;
    }
    for (const m of moves) {
      check();
      let next;
      if (m.simulate) next = applyMove(pos, m.i, w, h, side, 3 - side, null, red).board;
      else {
        // No victim behind this exit and no invasion: no life status changes.
        next = pos.slice();
        next[m.i] = side;
      }
      const bonus = !ply && !exact ? preference[m.i] + safety[m.i] : 0;
      const result = bonus - visit(next, 3 - side, depth - 1, bonus - beta, bonus - alpha, ply + 1);
      if (result > best) { best = result; choice = m.i; }
      alpha = Math.max(alpha, best);
      if (alpha >= beta) {
        if (depth > 0) history[side][m.i] += depth;
        break;
      }
    }
    if (key && table.size < maxEntries) {
      const type = best <= start ? 'upper' : best >= beta ? 'lower' : 'exact';
      table.set(key, { depth, value: best, move: choice, type });
    }
    if (!ply) { previous = choice; publish(choice); }
    return best;
  }

  try {
    const first = inspect(board, 1, 0, 1, -1).moves[0];
    publish(first.i);
    preparations();
    wallExposure();
    perimeter();
    threeGaps();
    for (const side of [2, 1]) if (alarms[side].length) ladderRisk(side);
    check();
    if (!exact && n <= 2500) screen(inspect(board, 1, 0, 1, -1).moves);
    if (shortlist?.size === 1) return;
    for (let depth = 1; depth <= Math.min(free, 14); depth++) {
      visit(board, 1, depth, -Infinity, Infinity, 0);
    }
  } catch (e) {
    if (e !== expired) throw e;
  }
}

function unlimited(request, options) {
  const { points, dead } = request;
  const all = [...points.red, ...points.blue];
  if (!all.length) return { x: 0, y: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of all) {
    x0 = Math.min(x0, x - 4); y0 = Math.min(y0, y - 4);
    x1 = Math.max(x1, x + 4); y1 = Math.max(y1, y + 4);
  }
  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  if (width * height > 12000 || ![x0, x1, y0, y1].every(Number.isSafeInteger)) {
    const taken = new Set(all.map(p => p.join()));
    const lost = new Set([...(dead?.red ?? []), ...(dead?.blue ?? [])].map(p => p.join()));
    for (const [x, y] of all) {
      if (lost.has([x, y].join())) continue;
      for (const dx of [-1, 1]) if (Number.isSafeInteger(x + dx) && !taken.has([x + dx, y].join())) return { x: x + dx, y };
    }
    return infiniteFallback(points);
  }
  const shift = group => Object.fromEntries(['red', 'blue'].map(c =>
    [c, (group?.[c] ?? []).map(([x, y]) => [x - x0, y - y0])]));
  const back = m => ({ x: m.x + x0, y: m.y + y0 });
  const shifted = shift(points);
  // With no live friendly stones and an unsettled snapshot, stay near the
  // centre of the contact area without treating dead stones as walls.
  if (points[request.you].length === (dead?.[request.you]?.length ?? 0)
      && (dead?.red?.length || dead?.blue?.length)) {
    const { board } = buildBoard({ ...request, points: shifted, dead: shift(dead), field: { width, height } });
    const target = findFreeIndex(board, width, height, null, enclosed(board, width, height, 2));
    return back({ x: target % width, y: Math.floor(target / width) });
  }
  return back(chooseMove({ ...request, points: shifted, dead: shift(dead), field: { width, height } },
    { checkpoint: m => options.checkpoint?.(back(m)) }));
}

export function chooseMove(request, options = {}) {
  const start = now();
  if (request.field.infinite) return unlimited(request, options);
  if (!request.points.red.length && !request.points.blue.length) {
    return { x: Math.floor(request.field.width / 2), y: Math.floor(request.field.height / 2) };
  }
  const { board, width, height } = buildBoard(request);
  const ourZone = enclosed(board, width, height, 1);
  const enemyZone = enclosed(board, width, height, 2);
  let index = findFreeIndex(board, width, height, ourZone, enemyZone);
  if (index < 0) return null;
  const move = () => ({ x: index % width, y: Math.floor(index / width) });
  const free = board.length - request.points.red.length - request.points.blue.length;
  if (free === 1 || Math.min(width, height) < 3) {
    options.checkpoint?.(move());
    return move();
  }
  if (ourZone[index] && !enemyZone[index] && !board.some((c, i) => !c && !ourZone[i] && !enemyZone[i])) {
    // All neutral space is gone. Check for an invasion before waiting.
    if (!scanTopologies(board, width, height, request.you === 'red' ? 1 : 2).captures[1].length) return move();
  }
  const budget = Math.min(requestBudget(request) * 0.88,
    (request.timeLeftMs ?? Infinity) / Math.max(1, Math.ceil(free / 2)));
  if (budget < 2 || board.length > 50000) return move();
  options.checkpoint?.(move());
  // On large sparse boards keep all stones and a four-cell escape margin.
  // Never crop a remote group, and map every checkpoint back to arena space.
  let left = 0, top = 0, w = width, h = height, position = board;
  if (board.length > 1600 && board.length - free < 500) {
    let right = 0, bottom = 0;
    left = width;
    top = height;
    for (let i = 0; i < board.length; i++) {
      if (!board[i]) continue;
      const x = i % width, y = Math.floor(i / width);
      left = Math.min(left, Math.max(0, x - 4));
      top = Math.min(top, Math.max(0, y - 4));
      right = Math.max(right, Math.min(width, x + 5));
      bottom = Math.max(bottom, Math.min(height, y + 5));
    }
    w = right - left;
    h = bottom - top;
    position = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = (y + top) * width + left;
      position.set(board.subarray(row, row + w), y * w);
    }
  }
  search(position, w, h, request.you === 'red' ? 1 : 2, free, start + budget, local => {
    const i = (top + Math.floor(local / w)) * width + left + local % w;
    if (index === i) return;
    index = i;
    options.checkpoint?.(move());
  }, request.last && [request.last[0] - left, request.last[1] - top]);
  options.onDecision?.('search-v7');
  return move();
}

import { territoryPlans, escapeRoutes } from './territory.js';
import { wallCuts } from './walls.js';
import { reserveMargin, applyMove, buildBoard, captureTopology, findFreeIndex, enclosed, materialScore, scanTopologies } from './rules.js';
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
  const peakBlocks = new Set();
  const relief = new Float64Array(n);
  const pressure = new Float64Array(n);
  const escape = new Float64Array(n);
  const routeWeight = new Float64Array(n);
  const sharedLadder = new Int32Array(n);
  const ladder = new Int32Array(n);
  const shared = new Int32Array(n);
  const counter = new Int32Array(n);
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
      const wide = attacker === 2 && n - free <= n / 2;
      const limit = wide ? Math.min(12, 1 + Math.ceil(Math.sqrt(n) / 3)) : 4;
      const cuts = wallCuts(board, cross, attacker, () => now() >= until, limit, graphs[3-attacker].seen);
      for (const { exits, outer, size, mandatory, victims } of cuts) {
        // A unique pivot with two interchangeable closing routes can
        // create several double threats without committing to either.
        if (attacker === 1 && exits.length === 3 && mandatory.length === 1 && victims >= 5) {
          const pivot = mandatory[0];
          pressure[pivot] = Math.max(pressure[pivot], victims);
          priority[pivot] += 300 * victims;
        }
        // With no common exit the attacker can shift the wall. Contest
        // its far side before extending our own trapped group.
        if (wide && !mandatory.length && exits.length <= 4 && victims >= 4 * exits.length) {
          for (const i of [...outer, ...exits]) {
            const contact = diagonal[i].filter(j => board[j] === 2).length;
            const support = cross[i].filter(j => board[j] === 1).length;
            const open = outer.includes(i) && contact && !support;
            const rim = outer.includes(i) ? outer : exits;
            const isolated = !cross[i].some(j => rim.includes(j)) &&
              !diagonal[i].some(j => rim.includes(j));
            const weight = victims * 100 + (open ? 80 : 0) + (isolated && exits.length === 3 ? 100 : 0) + 10 * contact;
            relief[i] = Math.max(relief[i], weight);
            priority[i] += weight;
          }
        }
        if (wide && exits.length >= 3 && mandatory.length && mandatory.length < exits.length &&
            victims >= 5 && (exits.length <= 4 || victims >= 1.75 * exits.length)) {
          for (const i of mandatory) {
            escape[i] = Math.max(escape[i], victims / exits.length);
            priority[i] += 200 * size;
          }
        }
        if (exits.length >= 4) continue;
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

  // Survey the entire field before enumerating local threats. Price each
  // missing intersection twice: expensive cuts isolate urgent pockets,
  // cheaper ones identify a developing outer wall.
  const large = n > 1600;
  const strategic = new Float64Array(n);
  const agenda = [];
  function survey() {
    if (exact || n > 2500 || n < 100 || n-free < 16) return;
    const stopAt = now() + (deadline-now()) * (large ? 0.45 : 0.21);
    const stop = () => now() >= stopAt;
    // When short of waiting moves on a compact board, preserve the
    // existing reserve search instead of chasing speculative territory.
    if (!large && reserveMargin(board,w,h) < 0) return;
    const live = board.reduce((sum,c)=>sum+Number(c === 1),0);
    const ours = escapeRoutes(board, cross, 1, a);
    const theirs = large && escapeRoutes(board, cross, 2, b);
    const planValues = new Float64Array(n);
    const urgency = new Float64Array(n);
    // Complete the urgent pass for both colours before the wider one.
    // A deadline in a later pass must not discard earlier complete cuts.
    const enemy = board.reduce((sum,c)=>sum+Number(c === 2),0);
    passes: for (const price of large ? [18,6] : [6,3]) {
      for (const side of large ? [2,1] : [2]) {
        if ((side === 2 ? enemy : live) < 4) continue;
        const routes = side === 2 ? ours : theirs;
        const plans = territoryPlans(board, cross, side, graphs[side], graphs[3-side], price, stop);
        if (!plans) break passes;
        for (const {stones,pool,exits,fixed,gains} of plans) {
          const cost = exits.length;
          const encircled = !large && cost <= 4 && stones >= 8 && stones * 2 >= live && pool >= 6;
          if (!large && !encircled && (price < 6 || cost !== 2 || stones < 10 || pool < 6)) continue;
          if (cost > 12) continue;
          const stake = stones + pool * 0.4;
          const value = stake / cost;
          for (const i of exits) {
            if (board[i] || !a.seen[i] || !b.seen[i]) continue;
            const onRoute = Math.min(1, routes.weight[i] / Math.max(1,stones));
            const anchor = routes.distance[i] === 1;
            const gain = gains.get(i) ?? 0;
            const importance = value * (0.65 + 0.35 * onRoute + 0.25 * Number(anchor)
              + 0.1 * Number(fixed.includes(i))) * (side === 2 ? 1 : 0.8) + gain;
            planValues[i] = Math.max(planValues[i], importance);
            if (cost <= 5 && (side === 2 || large)) {
              urgency[i] = Math.max(urgency[i], importance * (cost === 2 ? 1.4 : 1) * (encircled ? 3 : 1));
            }
          }
        }
      }
    }
    for (let i=0; i<n; i++) {
      if (board[i] || !a.seen[i] || !b.seen[i]) continue;
      const weight = ours.weight[i];
      if (large) {
        const anchor = ours.distance[i] === 1 && cross[i].some(j => board[j] === 1);
        const progress = (anchor ? 2 : 0.45) * Math.min(weight, 30)
          + 0.22 * Math.min(20, theirs.weight[i]);
        preference[i] += 12 * progress + 110 * Math.min(12,a.pools[i]) + 105 * Math.min(12,b.pools[i]);
        priority[i] += 35 * progress;
        const pool = Math.max(a.pools[i],b.pools[i]);
        if (pool >= 4) urgency[i] = Math.max(urgency[i], pool * 0.6);
      }
      if (!planValues[i] && !urgency[i]) continue;
      priority[i] += 300 * planValues[i];
      preference[i] += 50 * Math.min(14,planValues[i]);
      strategic[i] = urgency[i];
      agenda.push(i);
    }
    agenda.sort((i,j)=>strategic[j]-strategic[i] || i-j);
  }

  function preparations() {
    if (exact || n > 2500) return;
    const until = now() + (deadline - now()) * (large ? 0.34 : 0.16);
    const trial = workspace(n);
    const routes = new Set();
    const copy = board.slice();
    const planned = new Set(agenda);
    for (let k = -agenda.length; k < n; k++) {
      if (k >= 0 && planned.has(k)) continue;
      const i = k < 0 ? agenda[k + agenda.length] : k;
      if (now() >= until) break;
      if (board[i]) continue;
      for (const side of [1, 2]) {
        const base = graphs[side], rival = graphs[3 - side];
        if (!rival.seen[i] || !base.seen[i] || base.captures[i]) continue;
        if (!diagonal[i].some(j => board[j] === side) && !cross[i].some(j => board[j] === side)) continue;
        copy[i] = side;
        captureTopology(copy, w, h, side, 3 - side, null, trial);
        copy[i] = 0;
        let first = 0, second = 0, pool = 0, end = -1, width = 0;
        for (let j = 0; j < n; j++) {
          if (board[j] || j === i) continue;
          let gain = trial.captures[j] - base.captures[j];
          if (!rival.seen[j]) {
            if (gain <= 0 || side !== red) continue;
            // A red closure inside blue territory can revive immediately.
            copy[i] = side;
            gain = applyMove(copy, j, w, h, side, 3-side, null, red).captured - base.captures[j];
            copy[i] = 0;
          }
          if (side === 2 && gain > 0 && !base.captures[j]) {
            const route = Math.min(i, j) * n + Math.max(i, j);
            if (!routes.has(route)) {
              routes.add(route);
              pairs.push({ left: i, right: j, size: gain });
            }
          }
          if (gain > 0) width++;
          if (gain > first) { second = first; first = gain; end = j; }
          else second = Math.max(second, gain);
          pool = Math.max(pool, trial.pools[j] - base.pools[j]);
        }
        if (first) alarms[side].push({ i, end, first, second, width });
        if (side === 2 && first) {
          danger[i] = Math.min(5000, first * 520 + second * 1200);
        }
        if (side === 1) {
          forcedGain[i] = second;
          counter[i] = first;
        }
        priority[i] += 620 * first + 1800 * second + 155 * pool;
        preference[i] += (side === 1 ? 1 : 0.18) *
          (Math.min(3, first) * 32 + Math.min(3, second) * 235 + Math.min(4, pool) * 16);
      }
    }
  }

  // If two extra stones turn a quiet wall into a large one-move capture,
  // collect the three missing points. A common gap can stop every route.
  function threeGaps() {
    if (exact || n > 625 || pairs.some(p => p.size >= 3)
      || a.captures.some((v, i) => v && !board[i] && b.seen[i])
      || b.captures.some((v, i) => v && !board[i] && a.seen[i])) return;
    // Dense fronts need more probes. Keep at least half the remaining
    // clock for verifying replies and completing the search.
    const until = now() + (deadline - now()) * 0.44;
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
    if (!routes.length) return;
    if (routes.length === 1) {
      // Keep the initiative if an attacking move also interrupts the wall.
      for (const i of routes[0].gaps) {
        if (counter[i] >= 2 && routes[0].size >= 5) {
          routeWeight[i] = routes[0].size;
          priority[i] += 800 * routes[0].size;
        }
      }
      return;
    }
    const peak = routes.reduce((v, r) => Math.max(v, r.size), 0);
    const urgent = routes.filter(r => r.size === peak);
    if (peak < 8 && alarms[2].some(p => p.second) && !alarms[1].some(p => p.first >= 3)) return;
    const frequency = new Map();
    for (const {gaps} of urgent) {
      for (const i of gaps) frequency.set(i, (frequency.get(i) ?? 0) + 1);
    }
    const most = Math.max(...frequency.values());
    if (most < 2 || most < urgent.length - 1) return;
    for (const [i, count] of frequency) {
      if (count < most) continue;
      routeWeight[i] = peak * count;
      priority[i] += 2000 * peak + 250 * shared[i];
      preference[i] += 140 * peak + 40 * shared[i];
      defenses.add(i);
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
      if (removesPeak && largest >= (leading ? 2 : 3)) {
        defenses.add(i);
        peakBlocks.add(i);
      }
      preference[i] += weight + bonus;
      priority[i] += weight + bonus;
    }
  }

  // A single threat can force an extension into a double attack. After
  // the direct block, look for a second closing route near either end.
  function ladderRisk(side) {
    const rival = 3 - side;
    if (graphs[side].captures.some((v, j) => v > 1 && !board[j])) return;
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
          if (side === 2 && next >= 4 && first >= 4) sharedLadder[j] += Math.min(first, next);
          risk = Math.max(risk, Math.min(first, next));
        }
      }
      if (risk) {
        if (!second) ladder[i] = Math.max(ladder[i], risk);
        preference[i] += risk === 1 ? 55 : Math.min(6000, 620 * risk);
        priority[i] += 2200 * risk;
        if (side === 2) danger[i] += 1200 * risk;
      }
    }
  }

  // Evaluate a double threat after an actual move. A reply can occupy
  // a finish, capture the attacking wall or close a defensive pocket.
  // Other placements cannot destroy a wall or invalidate both finishes.
  function forkFloor(pos, attacker, scan, until) {
    const defender = 3 - attacker;
    const sign = attacker === 1 ? 1 : -1;
    const wins = scan.captures[attacker];
    if (wins.length < 2) return 0;
    const answers = new Set([...wins, ...scan.captures[defender]].map(m => m.index));
    const graph = workspace(n);
    captureTopology(pos, w, h, defender, attacker, null, graph);
    for (let i = 0; i < n; i++) if (!pos[i] && graph.pools[i]) answers.add(i);
    const before = sign * materialScore(pos);
    let floor = wins[1].count;
    for (const i of answers) {
      if (now() >= until) return 0;
      const reply = applyMove(pos, i, w, h, defender, attacker, null, red).board;
      let gain = -Infinity;
      for (const { index } of wins) {
        if (index === i) continue;
        const closed = applyMove(reply, index, w, h, attacker, defender, null, red).board;
        gain = Math.max(gain, sign * materialScore(closed) - before);
        if (gain >= floor) break;
      }
      if (gain <= 0) return 0;
      floor = Math.min(floor, gain);
    }
    return floor;
  }

  // Evaluate remaining two-move threats on the board after a proposed
  // block. Count each pair once, including newly endangered defenders.
  function residual(pos, until) {
    const scratch = workspace(n);
    const visible = enclosed(pos, w, h, 1);
    const routes = new Set();
    let peak = 0, burden = 0;
    for (let i = 0; i < n; i++) {
      if (pos[i] || visible[i]) continue;
      if (!cross[i].some(j => pos[j] === 2) && !diagonal[i].some(j => pos[j] === 2)) continue;
      if (now() >= until) return null;
      pos[i] = 2;
      captureTopology(pos, w, h, 2, 1, null, scratch);
      for (let j = 0; j < n; j++) {
        if (pos[j] || !scratch.captures[j] || (visible[j] && red !== 2)) continue;
        const key = Math.min(i,j) * n + Math.max(i,j);
        if (routes.has(key)) continue;
        const count = visible[j] ? applyMove(pos, j, w, h, 2, 1, visible, red).captured : scratch.captures[j];
        routes.add(key);
        peak = Math.max(peak, count);
        burden += count;
      }
      pos[i] = 0;
    }
    return { peak, burden };
  }

  // Evaluate the immediate exchange before spending time on distant lines.
  // A block can revive stones or destroy a wall, so replay actual captures.
  // Develop only in quiet positions. A boundary contact anchors every
  // orthogonally connected stone, even if the opposing line closes later.
  const development = new Float64Array(n);
  function develop() {
    if (exact || n > 1600 || Math.min(w,h) < 6) return;
    const score = materialScore(board);
    const count = (cells, side) => cells.filter(j => board[j] === side).length;
    const friendly = [], hostile = [];
    let reserve = 0;
    for (let i = 0; i < n; i++) {
      if (board[i] === 1) friendly.push(i);
      if (board[i] === 2) hostile.push(i);
      if (!board[i]) reserve += b.seen[i] > 0 ? Number(!a.seen[i]) : -Number(!!a.seen[i]);
    }
    const distance = (i,j) => Math.abs(i%w-j%w) + Math.abs(Math.floor(i/w)-Math.floor(j/w));
    const quiet = !pairs.length && !alarms[1].some(p => p.first > 1);
    const opening = !score && n-free < Math.sqrt(n);
    const compact = opening && !reserve && friendly.length >= 3 && !alarms[1].length &&
      friendly.every(i => friendly.every(j => distance(i,j) <= 3)) &&
      hostile.some(i => count(cross[i],2) >= 1) &&
      hostile.every(i => friendly.some(j => distance(i,j) <= 2) || friendly.every(j => distance(i,j) > 6));
    for (let i = 0; i < n; i++) {
      if (board[i] || !a.seen[i] || !b.seen[i] || addedRisk[i]) continue;
      const own = count(cross[i],1), enemy = count(cross[i],2);
      const link = count(diagonal[i],1), split = count(diagonal[i],2);
      const edge = cross[i].length < 4;
      let value = 0;
      if (edge && compact && friendly.length < Math.sqrt(n)/2) {
        const reach = friendly.reduce((sum,j) => sum + distance(i,j),0);
        value = Math.max(0, 100 - reach);
      }
      if (edge && score < 0 && own && enemy && split && n-free < n/4 &&
          !alarms[1].some(p=>p.first>2)) value = 500 + 50 * own;
      // Preserve an existing lead by extending the exposed flank instead
      // of putting a new stone between two enemy neighbours.
      if (quiet && reserve > 0 && score >= 0) {
        if ((score > 0 || opening) && own && enemy === 0 && !edge) {
          for (const j of cross[i]) {
            if (counter[j] && count(cross[j],2) === 2 && !count(cross[j],1)) {
              value = Math.max(value, 200 + split * 10);
            }
          }
        }
        if (score > 0 && counter[i] && !edge && enemy === 2 && link && reserve > score && cross[i].some(j=>cross[j].length<4)) {
          value = Math.max(value, 2200);
        }
      }
      if (!score && reserve > 0 && !alarms[1].length && b.pools[i] && !own && split >= 2) {
        value = 300 * b.pools[i];
      }
      // Reinforce the end of a contested line one step from safety.
      if (score > 0 && reserve > 0 && !pairs.length && !edge && cross[i].some(j=>cross[j].length<4)
          && own && own+link >= 2 && enemy+split >= 2 && own+link+enemy+split >= 5) {
        value = 300 * score + 100 * own;
      }
      if (opening && pairs.length === 1 && alarms[1].length >= 4 &&
          counter[i] && enemy === 2 && link && !split && !own) {
        value = 100 - center[i];
      }
      // A diagonal extension beyond a packed front can reach both
      // wings without presenting a new target for an immediate block.
      if (!score && !edge && !own && !enemy && link === 1 && !split &&
          ((reserve > 0 && !alarms[1].length && !pairs.length) || alarms[1].some(p => p.first >= 10))) {
        const ring = j => Math.max(Math.abs(j%w-i%w), Math.abs(Math.floor(j/w)-Math.floor(i/w))) === 2;
        const support = friendly.filter(ring).length;
        const opponents = hostile.filter(ring).length;
        if (support >= 2 && opponents >= 4) value = 3000 + opponents * 50 - support;
      }
      if (value > 0) {
        development[i] = value;
        priority[i] += 1500 + value;
      }
    }
  }

  // A sequence of single-exit blocks can feed a whole line into a
  // double closure. Follow growing threats only. A timeout, side capture
  // or alternate defence invalidates the line, never the candidate.
  function chaseLength(after, pivot, size, until) {
    const scratch = workspace(n);
    let probes = 0;
    function follow(pos, end, loss, depth) {
      if (cross[end].length < 4 || depth >= Math.min(60, Math.max(w,h))) return 0;
      const replies = [];
      for (const i of [...cross[end], ...diagonal[end]]) {
        if (pos[i]) continue;
        if (++probes > 240 || now() >= until) return 0;
        pos[i] = 2;
        captureTopology(pos,w,h,2,1,null,scratch);
        pos[i] = 0;
        if (!scratch.captures.some((v,j) => v > loss && j !== i && !pos[j])) continue;
        const attack = applyMove(pos,i,w,h,2,1,null,red);
        if (attack.board[i] !== 2 || attack.captured) continue;
        const pending = scanTopologies(attack.board,w,h,red);
        const first = pending.captures[2][0];
        if (!first || first.count <= loss || pending.captures[1].length) continue;
        if (pending.captures[2][1]?.count > loss &&
            forkFloor(attack.board,2,pending,until) > loss) return depth+1;
        if (!cross[end].includes(first.index)) continue;
        // A pocket can protect a closing point without occupying it.
        captureTopology(attack.board,w,h,1,2,null,scratch);
        let alternate = false;
        for (let j=0; j<n; j++) {
          if (!scratch.pools[j] || attack.board[j] || j === first.index) continue;
          if (now() >= until) return 0;
          const guarded = applyMove(attack.board,j,w,h,1,2,null,red).board;
          if (applyMove(guarded,first.index,w,h,2,1,null,red).captured < first.count) {
            alternate = true;
            break;
          }
        }
        if (!alternate) replies.push({ board:attack.board, first });
      }
      for (const reply of replies) {
        const {index,count} = reply.first;
        const block = applyMove(reply.board,index,w,h,1,2,null,red);
        if (block.captured || block.board[index] !== 1) continue;
        const result = follow(block.board,index,count,depth+1);
        if (result) return result;
      }
      return 0;
    }
    return follow(after,pivot,size,0);
  }

  // Resolve a race through a narrow exit by the number of independent
  // routes left after our move, not just by distance from the last stone.
  function reliefRace(safe, peak) {
    const routes = pairs.filter(p => p.size === peak);
    if (routes.length !== 1 || peak < (large ? 4 : 6)) return;
    const {left,right} = routes[0];
    // Do not trade a much larger ongoing enclosure for one exit.
    if (safe.some(m => (m.cover ?? 0) > 0 && strategic[m.i] > peak * 2)) return;
    const endpoints = safe.filter(m => m.i === left || m.i === right);
    // A proven forcing pivot takes precedence over geometric escape.
    if (!endpoints.length || endpoints.some(m => ladder[m.i] >= peak)) return;
    const closed = board.slice();
    closed[left] = closed[right] = 2;
    const mask = enclosed(closed,w,h,2);
    const target = board.findIndex((v,i) => v === 1 && mask[i] && b.seen[i]);
    if (target < 0) return;
    const before = escapeRoutes(board,cross,1,a).distance[target];
    if (before > (large ? 10 : 2)) return;
    const scores = [];
    for (const m of endpoints) {
      if (now() >= deadline) return;
      const pos = applyMove(board,m.i,w,h,1,2,null,red).board;
      const graph = captureTopology(pos,w,h,1,2);
      const after = escapeRoutes(pos,cross,1,graph).distance[target];
      const cuts = wallCuts(pos,cross,2,()=>false,5,graph.seen,[target]);
      const paths = cuts[0]?.exits.length ?? 5;
      if (paths < 3) continue;
      const joins = cross[m.i].filter(j => board[j] === 1).length;
      // A solid joint supported on two sides stays useful even if the
      // opponent occupies the next point on the shortest route.
      const support = joins >= 2 ? 600 : 0;
      scores.push([m,peak * (2000 + 300*paths + 250*(before-after) + support)]);
    }
    if (!large && !endpoints.some(m => cross[m.i].some(j => cross[j].length < 4))) return;
    for (const [m,value] of scores) m.cover = Math.max(value,m.cover ?? 0);
  }

  function screen(candidates) {
    if (exact || n > 2500) return;
    const until = now() + (deadline - now()) * (large ? 0.32 : 0.18);
    const initial = materialScore(board);
    const reserves = large ? reserveMargin(board,w,h) : 0;
    const root = scanTopologies(board, w, h, red);
    const canTake = root.captures[1].length > 0;
    const direct = root.captures[2][0];
    const threatsAfterBlock = new Map();
    const reserve = a.pools.some((p, i) => !board[i] && p >= 3);
    const threats = alarms[2].filter(p => p.second > 0).sort((a,b) => b.second - a.second);
    const immediate = Boolean(direct);
    const largestWall = alarms[2].reduce((v, t) => Math.max(v, t.first), 0);
    const credible = new Map();
    for (const alarm of threats.slice(0, 8)) {
      if (now() >= until) return;
      const prep = applyMove(board, alarm.i, w, h, 2, 1, null, red).board;
      const pending = scanTopologies(prep, w, h, red);
      const gain = forkFloor(prep, 2, pending, until);
      if (gain) credible.set(alarm.i, gain);
    }
    const hasFork = credible.size > 0;
    const strongest = Math.max(0, ...credible.values());
    const bigAttack = alarms[1].some(p => p.first >= 3);
    const urgentAttack = initial !== 0 && alarms[1].some(p => p.first > 3 && ladder[p.i] > 1);
    const commonWall = routeWeight.some(weight => weight >= 16);
    const stablePool = !hasFork && largestWall < 3 && !urgentAttack && !threats.some(p => p.second >= 2);
    const maxTake = root.captures[1][0]?.count ?? 0;
    // In an even opening without a counterattack, interrupt the only
    // ladder at the end that splits more opposing diagonal connections.
    const loneGap = !initial && !canTake && !immediate && !alarms[1].length &&
      pairs.length === 1 && largestWall === 1 && n - free < n / 8 &&
      !board.some((stone, i) => !stone && (!a.seen[i] || !b.seen[i]));
    let floor = -Infinity;
    for (const m of candidates) {
      if (now() >= until) return;
      const after = applyMove(board, m.i, w, h, 1, 2, null, red).board;
      const scan = scanTopologies(after, w, h, red);
      const current = materialScore(after);
      // In an exchange the opponent may prefer a smaller capture that
      // secures hundreds of future moves. Compare the resulting boards.
      let worst = current;
      let exchange = Infinity;
      for (const reply of scan.captures[2]) {
        if (now() >= until) return;
        const leaf = applyMove(after, reply.index, w, h, 2, 1, null, red).board;
        const net = materialScore(leaf);
        worst = Math.min(worst, net);
        if (large) exchange = Math.min(exchange, net + 0.4 * (reserveMargin(leaf,w,h)-reserves));
      }
      const loss = current - worst;
      // A quiet double threat may be better than cashing in one stone.
      const fork = scan.captures[1][1]?.count ?? 0;
      let credit = loss ? 0 : Math.max(0, Math.min(fork, forcedGain[m.i]) - 0.25);
      if (!loss && fork && canTake && current === initial &&
          (direct?.index === m.i || (splitRisk[m.i] >= 3 && threats.length > 1))) {
        const kept = forkFloor(after, 1, scan, until);
        if (kept >= maxTake) {
          const pivot = applyMove(board, m.i, w, h, 2, 1, null, red).board;
          const possible = scanTopologies(pivot, w, h, red).captures[2];
          const balanced = possible[1]?.count >= possible[0]?.count;
          if (balanced || direct?.index === m.i) credit = Math.max(credit, kept + 0.2);
        }
      }
      // A direct block sometimes lengthens the victim group by one.
      // Compare that forced loss with playing the pivot immediately.
      const exposedBlock = immediate && !loss && current === initial && b.captures[m.i] && !canTake;
      // Keeping the line alive buys a tempo when we are one
      // preparation away from closing a much larger counter-wall.
      if (large && direct?.index === m.i && !canTake && !scan.captures[1].length &&
          !alarms[1].some(p => p.first > 2 * direct.count) &&
          direct.count > loss && current === initial) {
        const depth = chaseLength(after,m.i,direct.count,now() + (until-now()) * 0.6);
        if (depth) {
          // The same pocket is already priced into the exchange for
          // alternatives. Charge it on the losing extension as well.
          const closed = applyMove(board,m.i,w,h,2,1,null,red).board;
          const stake = initial - materialScore(closed) +
            0.4 * (reserves - reserveMargin(closed,w,h));
          m.exposure = Math.max(0,stake - loss + Math.min(depth,6));
        }
      }
      // Extending a chain can create an entirely new fork absent at
      // the root. Prove it after the block, including all countercaptures.
      if (exposedBlock && initial >= 0 && direct.count >= 3 && !scan.captures[1].length && n <= 1024) {
        for (const i of [...cross[m.i],...diagonal[m.i]]) {
          if (after[i] || !a.seen[i] || now() >= until) continue;
          const prep = applyMove(after,i,w,h,2,1,null,red).board;
          const pending = scanTopologies(prep,w,h,red);
          if (!(pending.captures[2][1]?.count > direct.count)) continue;
          const forced = forkFloor(prep,2,pending,until);
          if (forced > direct.count && candidates.some(c => c.i === i)) {
            threatsAfterBlock.set(i,forced);
            m.exposure = Math.max(m.exposure ?? 0,forced);
          }
        }
      }
      if (exposedBlock && b.captures[m.i] < 8 && (initial < 0 || splitRisk.some(v => v > direct.count))) {
        for (const alarm of threats.slice(0, 6)) {
          if (alarm.i === m.i || alarm.second < b.captures[m.i]) continue;
          const prep = applyMove(after, alarm.i, w, h, 2, 1, null, red).board;
          if (prep[alarm.i] !== 2) continue;
          const pending = scanTopologies(prep, w, h, red);
          const forced = forkFloor(prep, 2, pending, until);
          if (forced > b.captures[m.i] && forced <= b.captures[m.i] + 2) {
            const distance = Math.abs(m.i % w - alarm.i % w) + Math.abs(Math.floor(m.i/w) - Math.floor(alarm.i/w));
            threatsAfterBlock.set(alarm.i, forced - 0.01 * distance);
            m.exposure = Math.max(m.exposure ?? 0, forced);
          }
        }
      }
      // A smaller concession can be preferable to a double closure on a
      // large group. Give urgent forks priority over a cosmetic block.
      const rescue = immediate && !canTake && splitRisk[m.i] >= Math.max(5, 2 * loss + 1) && current >= initial
        ? 0.6 * splitRisk[m.i] : 0;
      if (strongest > credit && !immediate && !canTake && credit > 0) {
        // Do not count projected captures twice. If a counter-fork survives
        // our preparation, compare both sequences on the same board.
        for (const [pivot, gain] of credible) {
          if (gain <= credit || after[pivot]) continue;
          const prep = applyMove(after, pivot, w, h, 2, 1, null, red).board;
          if (forkFloor(prep, 2, scanTopologies(prep, w, h, red), until) > 0) {
            credit = 0;
            break;
          }
        }
      }
      // A delayed fork does not pay for a larger double closure.
      if (!immediate && !canTake && strongest > credit && strongest >= 5 && peakBlocks.size) credit = 0;
      m.floor = worst + credit + rescue - (loss ? 0.1 : 0) - (m.exposure ?? 0);
      if (large && (immediate || canTake)) {
        const kept = current + 0.4 * (reserveMargin(after,w,h)-reserves);
        m.floor += Math.min(kept,exchange) - worst;
      }
      if (direct?.count === 1 && !canTake && loss === 1 && sharedLadder[m.i] > largestWall) {
        m.floor += 0.25 * sharedLadder[m.i];
      }

      if (!loss && current === initial && !immediate && !canTake) {
        if (threats.length > 1 && counter[m.i] >= 2 * Math.max(6, ...threats.map(p => p.second))) {
          m.cover = 200 * counter[m.i] - 25 * [...cross[m.i],...diagonal[m.i]].filter(j => board[j] === 1).length;
        }
        if (pressure[m.i] && !initial && largestWall <= 1 && !addedRisk[m.i] && strongest <= 1) {
          m.cover = Math.max(m.cover ?? 0, 750 * pressure[m.i]);
        }
        if (relief[m.i] >= Math.max(1000, 300 * largestWall) && strongest <= 1 && initial < 0) {
          m.cover = Math.max(m.cover ?? 0, relief[m.i] + 100 * fork);
        }
        if (stablePool && a.pools[m.i] >= 2) {
          m.cover = Math.max(m.cover ?? 0, a.pools[m.i] * 650);
        }
      }
      const counterAvailable = bigAttack || cross[m.i].filter(j => board[j] === 1).length >= 2;
      const smallFork = credible.has(m.i) && (initial || threats.length > 1 || !counterAvailable);
      const closeGap = (initial > 0 || loneGap) && largestWall === 1 && !canTake &&
        pairs.some(p => p.left === m.i || p.right === m.i);
      const guard = defenses.has(m.i) || credible.get(m.i) >= 2 || smallFork || closeGap;
      if (guard && !loss && current >= initial && a.seen[m.i]) {
        // With a lead, preserve territory and prefer an active block
        // close to the latest incursion when the same wall has two exits.
        const distance = last ? Math.abs(m.i % w - last[0]) + Math.abs(Math.floor(m.i / w) - last[1]) : 0;
        m.cover = 300 * a.pools[m.i] + Math.max(0, 100 - distance)
          + 150 * (scan.captures[1][0]?.count ?? 0) - 200 * addedRisk[m.i]
          + 400 * (credible.get(m.i) ?? 0) + 10 * splitRisk[m.i]
          + 150 * (threats.find(p => p.i === m.i)?.width ?? 0);
        if (loneGap) m.cover += 30 * diagonal[m.i].filter(j => board[j] === 2).length;
      }
      if (!immediate && !canTake && !loss && current === initial && a.seen[m.i]) {
        const coverRoutes = routeWeight[m.i] >= 16 || (routeWeight[m.i] &&
          (!hasFork || bigAttack || counter[m.i]) && (largestWall < 2 || routeWeight[m.i] >= 12));
        if (coverRoutes && strongest < 3) {
          m.cover = Math.max(m.cover ?? 0, 150 * routeWeight[m.i] + 250 * counter[m.i]);
        }
        if (initial && ladder[m.i] >= Math.max(3, largestWall) && !threats.length) m.cover = Math.max(m.cover ?? 0, 800 * ladder[m.i]);
        if (!commonWall && escape[m.i] && largestWall <= 2 && (!hasFork || escape[m.i] >= 2.5) && !reserve && (!routeWeight[m.i] || !hasFork || bigAttack)) {
          const distance = last ? Math.abs(m.i % w - last[0]) + Math.abs(Math.floor(m.i/w) - last[1]) : 0;
          const stops = pairs.reduce((sum, p) => sum + (p.left === m.i || p.right === m.i ? p.size : 0), 0);
          m.cover = Math.max(m.cover ?? 0, 700 * escape[m.i] + 30 * counter[m.i]
            + 100 * (stops - addedRisk[m.i]) + 50 * a.pools[m.i] - distance);
        }
      }
      if (!immediate && !canTake && !loss && current === initial && (!hasFork && largestWall <= 2 || development[m.i] >= 3000 && strongest <= 1) && development[m.i]) {
        m.cover = Math.max(m.cover ?? 0, development[m.i]);
      }
      floor = Math.max(floor, m.floor);
      safety[m.i] = 100 * Math.min(3, worst - initial) - 330 * Math.min(3, loss);
    }
    if (now() >= until) return;
    for (const m of candidates) {
      if (!threatsAfterBlock.has(m.i)) continue;
      m.floor += 0.1 + 0.01 * threatsAfterBlock.get(m.i);
      floor = Math.max(floor, m.floor);
    }
    const safe = candidates.filter(m => m.floor >= floor);
    const guards = safe.filter(m => m.cover > 0 && (!commonWall || routeWeight[m.i]) &&
      (defenses.has(m.i) || escape[m.i] || credible.has(m.i)));
    if (!immediate && !canTake && guards.length >= 2 && guards.length <= 6 && n <= 1024) {
      const risks = [];
      const stop = now() + (deadline - now()) * 0.13;
      for (const m of guards) {
        const pos = applyMove(board, m.i, w, h, 1, 2, null, red).board;
        const risk = residual(pos, stop);
        if (!risk) break;
        risks.push(risk);
      }
      if (risks.length === guards.length) {
        const low = Math.min(...risks.map(r => r.peak + r.burden * 0.4));

        for (const [k,m] of guards.entries()) {
          if (risks[k].peak + risks[k].burden * 0.4 > low) m.cover = 0;
        }
      }
    }
    if (!immediate && !canTake && largestWall >= 6 && (!initial || (initial < 0 && largestWall >= 8 && !hasFork))) {
      for (const m of safe) {
        if (peakBlocks.has(m.i) && m.cover > 0) {
          const outside = !diagonal[m.i].some(j => board[j] === 1);
          m.cover += 500 * largestWall + (outside && largestWall >= 8 ? 100 : 0);
        }
      }
    }
    // A provably losing reply cannot be rescued by positional bonuses.
    // Among equally safe moves prefer preventing a large reserve swing.
    if (!immediate && !canTake) {
      for (const m of safe) {
        const value = strategic[m.i];
        const relevant = value >= Math.max(large ? 5 : 10, 1.5 * largestWall)
          || (value >= 10 && peakBlocks.has(m.i));
        const safeRace = strongest < 4 || (large && (value > 5 * strongest || credible.has(m.i)));
        if (relevant && safeRace) {
          m.cover = Math.max(m.cover ?? 0, 320 * value + 400 * (credible.get(m.i) ?? 0));
        }
      }
    }
    if (!immediate && !canTake && !hasFork) reliefRace(safe,largestWall);
    const cover = Math.max(0, ...safe.map(m => m.cover ?? 0));
    if (cover) safe.sort((x, y) => x.i - y.i);
    shortlist = new Set(safe.filter(m => !cover || m.cover === cover).map(m => m.i));
    if (cover && shortlist.size > 1) shortlist = new Set([shortlist.values().next().value]);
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
    const opening = inspect(board, 1, 0, 1, -1).moves;
    const first = opening[0];
    publish(first.i);
    // Fewer than three stones cannot close a wall this turn. If all
    // are at risk, spend the available time on escape and counterplay.
    const isolate = large && first.forcing && b.captures[first.i] > 0 &&
      b.captures[first.i] <= 2 &&
      board.reduce((sum,c)=>sum+Number(c === 1),0) === b.captures[first.i];
    if (isolate) screen(opening);
    if (!shortlist) {
      survey();
      if (large && !first.forcing && strategic[agenda[0]] >= 5) publish(agenda[0]);
      preparations();
      wallExposure();
      perimeter();
      threeGaps();
      develop();
      for (const side of [2, 1]) if (alarms[side].length) ladderRisk(side);
      for (let i = 0; i < n; i++) priority[i] += 400 * sharedLadder[i];
      check();
      if (!exact && n <= 2500) screen(inspect(board, 1, 0, 1, -1).moves);
    }
    // If the full reply screen ran out of time, keep the immediate
    // tactical checkpoint. A shallow, unfiltered iteration can otherwise
    // displace the only block without verifying the exchange.
    if (shortlist?.size === 1 || (!exact && n <= 2500 && !shortlist && first.forcing)) return;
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
  if (board.length > 1600 && board.length - free < (board.length <= 2500 ? 16 : 500)) {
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

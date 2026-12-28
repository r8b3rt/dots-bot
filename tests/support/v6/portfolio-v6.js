import { applyMove, enclosed, materialScore, reserveMargin } from './index.js';
import { strategicContours, anchorDistances, flip } from './strategic-contours-v6.js';
import { scanField } from './reserve-v6.js';

// A narrow capture line is not the whole game: compare several competing
// contours, the waiting space inside them, and possible connections to the
// boundary. The search is deterministic except for its hard time limit.
const OURS = 1, THEIRS = 2;
const losses = board => board.reduce((count, v) => count + Number(v === 3), 0);
const urgency = (plan, tempo = 0) => (plan.count + .45 * plan.pool)
  / (Math.max(1, plan.cut.length - tempo) + .5) ** 1.35;

function contourValue(plans, tempo) {
  const perVictim = new Map(), ranked = [];
  for (const plan of plans) {
    const value = urgency(plan, tempo);
    for (const i of plan.victims) perVictim.set(i, Math.max(perVictim.get(i) || 0, value / plan.count));
    ranked.push([value, plan]);
  }
  ranked.sort((a, b) => b[0] - a[0]);
  let fork = 0, exposure = 0;
  for (const v of perVictim.values()) exposure += v;
  for (let i = 0; i < Math.min(ranked.length, 8); i++) {
    for (let j = i + 1; j < Math.min(ranked.length, 8); j++) {
      if (!ranked[i][1].cut.some(k => ranked[j][1].cut.includes(k))) {
        fork = Math.max(fork, Math.min(ranked[i][0], ranked[j][0]));
      }
    }
  }
  return (ranked[0]?.[0] ?? 0) + .65 * exposure + .75 * fork;
}

// Preserve established leads, protected waiting space, and immediate tactics.
// This extra search is for quiet positions in which a large net is already
// forming, or a smaller double route is about to deepen an existing deficit.
export function inspectPortfolio(board, w, h, red, root, deadline) {
  const mat = materialScore(board), reserve = reserveMargin(board, w, h);
  const occupied = board.length - root.free.length;
  if (board.length < 100 || board.length > 1024 || occupied < 10 || occupied > board.length * .78
    || mat > 0 || (mat === 0 && reserve > 0)
    || root.captures[OURS].length || root.captures[THEIRS].length
    || performance.now() >= deadline) return null;
  const plans = strategicContours(board, w, h, red, deadline, 8, 2, true);
  if (!plans?.some(p => (p.count >= 4 && p.cut.length <= 5 && p.pool >= 8)
    || (mat < 0 && ((p.count >= 4 && p.cut.length <= 3) || (p.count >= 10 && p.cut.length <= 7))))) return null;
  // Near-complete major forks are the responsibility of the established
  // forcing defense. Give that engine its full original budget.
  if (plans.some(p => p.cut.length <= 2 && p.count >= Math.ceil(Math.sqrt(board.length) * .4))) return null;
  // In a race, a nearby substantial capture may be stronger than spending
  // several turns on a distant threat. Keep the existing attack search unless
  // the hostile net is materially more urgent than that nearby opportunity.
  const attack = strategicContours(flip(board), w, h, 3 - red, deadline, 3, 5, true);
  if (!attack) return null;
  if (attack.length && Math.max(...plans.map(p => urgency(p)))
      <= 1.65 * Math.max(...attack.map(p => urgency(p)))) return null;
  return plans;
}

export function choosePortfolio(board, w, h, red, choice, root, deadline, hostilePlans) {
  if (!hostilePlans || board[choice] || performance.now() >= deadline) return -1;
  const n = board.length, mat = materialScore(board), reserve = reserveMargin(board, w, h);
  const plansFor = (a, c) => strategicContours(c === OURS ? flip(a) : a, w, h,
    c === OURS ? 3 - red : red, deadline, 8, 2, true);
  const distances = (a, c) => anchorDistances(a, w, h, c);
  const play = (a, i, c) => applyMove(a, i, w, h, c, 3 - c, undefined, red).board;
  const attacks = plansFor(board, OURS);
  if (!attacks) return -1;
  const targetWeights = plans => {
    const result = new Float64Array(n);
    for (const plan of plans) for (const j of plan.victims) {
      result[j] = Math.max(result[j], 1 / (plan.cut.length + .5) ** .8);
    }
    return result;
  };
  const targets = [null, targetWeights(hostilePlans), targetWeights(attacks)];
  const debt = (d, t) => t.reduce((s, v, j) => s + v * Math.min(9, d[j]), 0);
  const cache = new Map();
  function profile(a, turn, knownDefense, knownAttack) {
    if (performance.now() >= deadline) return null;
    const key = turn + ':' + String.fromCharCode(...a);
    if (cache.has(key)) return cache.get(key);
    const defense = knownDefense ?? plansFor(a, THEIRS);
    const attack = knownAttack ?? plansFor(a, OURS);
    if (!defense || !attack) return null;
    const scan = scanField(a, w, h, red), ad = distances(a, OURS), ae = distances(a, THEIRS);
    const danger = contourValue(defense, Number(turn === THEIRS));
    const opportunity = contourValue(attack, Number(turn === OURS));
    const loss = scan.captures[THEIRS][0]?.count ?? 0, gain = scan.captures[OURS][0]?.count ?? 0;
    const score = 12 * (materialScore(a) - mat) + .8 * (reserveMargin(a, w, h) - reserve)
      + 1.4 * opportunity - 1.7 * danger - .28 * debt(ad, targets[OURS]) + .18 * debt(ae, targets[THEIRS])
      + (turn === OURS ? 2 * gain - loss : gain - 3 * loss);
    const grounded = a.reduce((count, v, j) => count + Number(v === OURS && ad[j] === 0), 0);
    const result = { defense, attack, scan, score, loss, gain, grounded };
    cache.set(key, result);
    return result;
  }
  function candidates(a, p, color, limit, wide = false) {
    const weights = new Map();
    const add = (i, v) => { if (!a[i]) weights.set(i, (weights.get(i) || 0) + v); };
    for (const q of p.scan.captures[color]) add(q.index, 1000 + q.count * 10);
    for (const q of p.scan.captures[3 - color]) add(q.index, 800 + q.count * 10);
    for (const i of p.scan.free) {
      if (p.scan.masks[3 - color][i]) continue;
      const x = i % w, y = (i - x) / w;
      let value = 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
        const j = i + dx + dy * w;
        if (a[j] === color) value += .14;
        if (a[j] === 3 - color) value += .10;
      }
      if (value) add(i, value);
    }
    for (const [side, list] of [[THEIRS, p.defense], [OURS, p.attack]]) {
      for (const q of [...list].sort((a, b) => urgency(b) - urgency(a)).slice(0, 8)) {
        for (const j of q.cut) add(j, urgency(q) * (side === color ? 1 : 1.2));
      }
    }
    if (wide) {
      // All free cells compete for the root: find genuine escape routes for
      // our threatened groups and ways of cutting prospective enemy routes.
      const own = targets[color], foe = targets[3 - color];
      const ownDebt = debt(distances(a, color), own), foeDebt = debt(distances(a, 3 - color), foe);
      const ranked = [];
      for (const i of p.scan.free) {
        if (performance.now() >= deadline) return [];
        if (p.scan.masks[3 - color][i]) continue;
        const trial = a.slice(); trial[i] = color;
        const value = 2 * (ownDebt - debt(distances(trial, color), own))
          + 1.2 * (debt(distances(trial, 3 - color), foe) - foeDebt);
        if (value > .2) ranked.push([i, value]);
      }
      ranked.sort((a, b) => b[1] - a[1]);
      for (const [i, v] of ranked.slice(0, 8)) add(i, Math.min(v, 8));
    }
    return [...weights].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, limit).map(q => q[0]);
  }
  const start = profile(board, OURS, hostilePlans, attacks);
  if (!start) return -1;
  const base = play(board, choice, OURS), baseProfile = profile(base, THEIRS);
  if (!baseProfile || base[choice] !== OURS) return -1;
  // Retain a large imminent gain or multi-closure attack. Earlier exact
  // tactical proofs have separate priority at the entry point.
  if (baseProfile.gain >= 5 || baseProfile.scan.captures[OURS].length >= 2) return -1;
  const floor = materialScore(base), minReserve = reserveMargin(base, w, h), lossFloor = losses(base);
  const ownMask = enclosed(base, w, h, OURS), enemyMask = enclosed(base, w, h, THEIRS);
  const roots = [choice, ...candidates(board, start, OURS, 14, true).filter(i => i !== choice)];
  const shortlist = [];
  for (const i of roots) {
    if (performance.now() >= deadline) break;
    const a = i === choice ? base : play(board, i, OURS);
    if (a[i] !== OURS || materialScore(a) < floor || losses(a) > lossFloor || reserveMargin(a, w, h) < minReserve) continue;
    const om = enclosed(a, w, h, OURS), em = enclosed(a, w, h, THEIRS);
    if (ownMask.some((z, j) => z && !enemyMask[j] && !base[j] && j !== i && (!om[j] || em[j]))
      || root.masks[OURS].some((z, j) => z && !root.masks[THEIRS][j] && !board[j] && j !== i && (!om[j] || em[j]))) continue;
    const p = i === choice ? baseProfile : profile(a, THEIRS);
    if (!p) break;
    if (p.loss > baseProfile.loss || p.score < baseProfile.score - 3
      || (baseProfile.grounded >= start.grounded + 3 && p.grounded < baseProfile.grounded - 2)) continue;
    shortlist.push({ i, a, p });
  }
  shortlist.sort((a, b) => b.p.score - a.p.score);
  const baseline = shortlist.find(x => x.i === choice);
  if (!baseline) return -1;
  // A move must beat the baseline after real opponent replies and a real
  // counter-move. This is a bounded comparison, not a proof of forced win.
  function compare(q) {
    let worst = Infinity, worstMat = Infinity, worstLoss = 0;
    for (const j of candidates(q.a, q.p, THEIRS, 4)) {
      if (performance.now() >= deadline) return null;
      const a = play(q.a, j, THEIRS), p = profile(a, OURS);
      if (!p) return null;
      let best = -Infinity, m = -Infinity, ownLoss = 0;
      for (const k of candidates(a, p, OURS, 3)) {
        if (performance.now() >= deadline) return null;
        const y = play(a, k, OURS), p2 = profile(y, THEIRS);
        if (!p2) return null;
        if (p2.score > best) { best = p2.score; m = materialScore(y); ownLoss = losses(y); }
      }
      if (!Number.isFinite(best)) { best = p.score; m = materialScore(a); ownLoss = losses(a); }
      worst = Math.min(worst, best); worstMat = Math.min(worstMat, m); worstLoss = Math.max(worstLoss, ownLoss);
    }
    return { score: worst === Infinity ? q.p.score : worst,
      mat: worstMat === Infinity ? materialScore(q.a) : worstMat, loss: worst === Infinity ? losses(q.a) : worstLoss };
  }
  const old = compare(baseline);
  if (!old) return -1;
  let selected = choice, value = old.score;
  for (const q of shortlist.filter(x => x.i !== choice).slice(0, 4)) {
    const result = compare(q);
    if (!result) break;
    if (result.mat >= old.mat && result.loss <= old.loss && result.score > value + 1.25) { selected = q.i; value = result.score; }
  }
  return selected === choice ? -1 : selected;
}

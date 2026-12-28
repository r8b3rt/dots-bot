import { applyMove, enclosed, materialScore, reserveMargin } from './index.js';
import { strategicContours, anchorDistances, flip } from './strategic-contours-v6.js';
import { scanField } from './reserve-v6.js';
import { emptyCuts } from './empty-contours-v6.js';
const OURS = 1, THEIRS = 2;
const losses = b => b.reduce((n, x) => n + Number(x === 3), 0);
const val = (p, t = 0) => (p.free * .55 + p.enemy) * .79 ** Math.max(0, p.cut.length - t - 1);
const pure = (plans, turn = 0) => Math.max(0, ...plans.filter(p => p.free >= 12 && p.free >= p.enemy * 2)
  .map(p => p.free * .78 ** Math.max(0, p.cut.length - turn - 1)));
function planValue(ps, tempo = 0) {
  const sorted = [...ps].sort((a, b) => val(b, tempo) - val(a, tempo));
  if (!sorted.length) return 0;
  const top = sorted[0];
  let robust = Infinity, separate = 0;
  for (const j of top.cut) {
    const alternative = sorted.find(p => !p.cut.includes(j));
    robust = Math.min(robust, alternative ? val(alternative, tempo) : 0);
  }
  for (const p of sorted.slice(1, 12)) {
    if (p.inside.some(i => top.inside.includes(i)) || p.cut.some(i => top.cut.includes(i))) continue;
    separate = Math.max(separate, val(p, tempo));
  }
  return val(top, tempo) + .45 * (Number.isFinite(robust) ? robust : 0) + .25 * separate;
}

// A large *empty* future pool can decide the last hundred moves without an
// early material capture. Look for it even if our current reserve is positive.
// Established attack lines and close occupied-group tactics keep priority.
export function inspectPoolRace(b, w, h, red, root, deadline) {
  const n = b.length, occupied = n - root.free.length, mat = materialScore(b), reserve = reserveMargin(b, w, h);
  if (n < 100 || n > 625 || occupied < 16 || occupied > n * .65 || mat > 0
    || (mat === 0 && reserve >= Math.sqrt(n) * .35) || root.captures[OURS].length
    || root.captures[THEIRS].length || performance.now() >= deadline) return null;
  const d = emptyCuts(b, w, h, THEIRS, red, deadline, 9, 48);
  if (!d?.some(q => q.free >= Math.max(18, Math.sqrt(n) * .9)
      && (q.cut.length <= 6 || (q.free >= 32 && q.cut.length <= 8)) && q.free >= q.enemy * 2.35)) return null;
  const closeDefense = strategicContours(b, w, h, red, deadline, 3, 4, true);
  if (!closeDefense || closeDefense.length) return null;
  // An occupied-group threat is more urgent than future empty reserve. The
  // baseline owns that tactical class even when the contours overlap.
  const mixedDefense = strategicContours(b, w, h, red, deadline, 8, 6, true);
  if (!mixedDefense || mixedDefense.length || d.some(p => p.enemy >= 6 && p.cut.length <= 8)) return null;
  const active = strategicContours(flip(b), w, h, 3 - red, deadline, 3, 5, true);
  if (!active || active.some(p => (p.count >= 5 && p.cut.length <= 2) || (p.count >= 6 && p.cut.length <= 3))) return null;
  const a = emptyCuts(b, w, h, OURS, red, deadline, 9, 40);
  return a ? { a, d } : null;
}

export function choosePoolRace(b, w, h, red, choice, root, deadline, info) {
  if (!info || performance.now() >= deadline || b[choice]) return -1;
  const play = (a, i, c) => applyMove(a, i, w, h, c, 3 - c, undefined, red).board;
  const mat = materialScore(b), reserve = reserveMargin(b, w, h), base = play(b, choice, OURS);
  const baseMat = materialScore(base), baseReserve = reserveMargin(base, w, h), oldLoss = losses(base);
  const ownMask = enclosed(base, w, h, OURS), foeMask = enclosed(base, w, h, THEIRS);
  const baseScan = scanField(base, w, h, red);
  if (base[choice] !== OURS || baseMat > mat || baseScan.captures[OURS].length >= 2) return -1;
  const target = new Float64Array(b.length);
  for (const q of info.d.filter(p => p.free >= 12 && p.free >= p.enemy * 2)) {
    for (const j of q.inside) target[j] = Math.max(target[j], .82 ** Math.max(0, q.cut.length - 1));
  }
  const credit = a => {
    const d = anchorDistances(a, w, h, OURS);
    return target.reduce((sum, v, i) => sum + v * .78 ** Math.min(16, d[i]), 0);
  };
  const grounded = a => {
    const d = anchorDistances(a, w, h, OURS);
    return a.reduce((sum, v, i) => sum + Number(v === OURS && d[i] === 0), 0);
  };
  const startGround = grounded(b), baseGround = grounded(base);
  const threat = (a, c) => {
    const ps = strategicContours(c === OURS ? flip(a) : a, w, h, c === OURS ? 3 - red : red, deadline, 5, 2, true);
    return ps && Math.max(0, ...ps.map(p => (p.count + .3 * p.pool) / (p.cut.length + .5) ** 1.35));
  };
  const cache = new Map();
  function profile(a, turn) {
    if (performance.now() >= deadline) return null;
    const key = turn + ':' + String.fromCharCode(...a);
    if (cache.has(key)) return cache.get(key);
    const d = emptyCuts(a, w, h, THEIRS, red, deadline, 9, 32);
    const t = emptyCuts(a, w, h, OURS, red, deadline, 9, 32);
    if (!d || !t) return null;
    const r = scanField(a, w, h, red), risk = threat(a, THEIRS), attack = threat(a, OURS);
    if (risk === null || attack === null) return null;
    const lossNow = r.captures[THEIRS][0]?.count ?? 0, gainNow = r.captures[OURS][0]?.count ?? 0;
    const future = reserveMargin(a, w, h) + pure(t, Number(turn === OURS)) - pure(d, Number(turn === THEIRS));
    const progress = credit(a);
    const value = (materialScore(a) - mat) * 8 + (reserveMargin(a, w, h) - reserve) * 1.5
      + planValue(t, Number(turn === OURS)) * 1.7 - planValue(d, Number(turn === THEIRS)) * 2.1
      - risk * 1.4 + attack * .8 - lossNow * 4 + gainNow * .6 + .25 * progress;
    const p = { d, t, r, risk, attack, value, reserveForecast: future, credit: progress };
    cache.set(key, p);
    return p;
  }
  function candidates(a, p, color, limit) {
    const weights = new Map();
    const add = (i, v) => { if (!a[i]) weights.set(i, (weights.get(i) || 0) + v); };
    for (const q of p.r.captures[color]) add(q.index, 1000 + q.count);
    for (const q of p.r.captures[3 - color]) add(q.index, 800 + q.count);
    for (const [side, ps] of [[OURS, p.t], [THEIRS, p.d]]) {
      for (const q of ps.slice(0, 12)) for (const j of q.cut) add(j, val(q) * (side === color ? 1 : 1.3));
    }
    if (a === b && color === OURS) {
      // A grounded chain through an anticipated pool cannot be surrounded.
      // Consider all one-move connections to the boundary, not just cells on
      // the enemy's currently cheapest contour. Existing anchors stay safe.
      const distance = anchorDistances(a, w, h, OURS), baseCredit = credit(a), ranked = [];
      for (const i of p.r.free) {
        if (performance.now() >= deadline) break;
        if (distance[i] !== 1 || p.r.masks[THEIRS][i]) continue;
        const trial = a.slice(); trial[i] = OURS;
        const gain = credit(trial) - baseCredit;
        if (gain > .05) ranked.push([i, gain]);
      }
      ranked.sort((a, b) => b[1] - a[1]);
      for (const [i, gain] of ranked.slice(0, 8)) add(i, Math.min(20, 4 * gain));
    }
    return [...weights].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, limit).map(q => q[0]);
  }
  const rootProfile = { d: info.d, t: info.a, r: root }, baseline = profile(base, THEIRS);
  if (!baseline) return -1;
  const safe = (a, i) => {
    if (a[i] !== OURS || materialScore(a) < baseMat || reserveMargin(a, w, h) < baseReserve || losses(a) > oldLoss
      || (baseGround >= startGround + 3 && grounded(a) < baseGround - 2)) return false;
    const o = enclosed(a, w, h, OURS), e = enclosed(a, w, h, THEIRS);
    return !ownMask.some((v, j) => v && !foeMask[j] && !base[j] && j !== i && (!o[j] || e[j]))
      && !root.masks[OURS].some((v, j) => v && !root.masks[THEIRS][j] && !b[j] && j !== i && (!o[j] || e[j]));
  };
  const shortlist = [];
  for (const i of candidates(b, rootProfile, OURS, 10)) {
    if (performance.now() >= deadline) break;
    if (i === choice) continue;
    const a = play(b, i, OURS);
    if (!safe(a, i)) continue;
    const p = profile(a, THEIRS);
    if (!p) break;
    if ((p.r.captures[THEIRS][0]?.count ?? 0) > (baseline.r.captures[THEIRS][0]?.count ?? 0)
      || p.risk > baseline.risk + .7 || p.attack < baseline.attack - 1 || p.value < baseline.value - .5
      || (p.reserveForecast < baseline.reserveForecast + .25 && p.credit < baseline.credit + .3)) continue;
    shortlist.push({ i, a, p });
  }
  shortlist.sort((a, b) => b.p.value - a.p.value);
  if (!shortlist.length) return -1;
  function worst(q) {
    let value = Infinity, minMat = Infinity, loss = 0, future = Infinity;
    for (const j of candidates(q.a, q.p, THEIRS, 3)) {
      if (performance.now() >= deadline) return null;
      const a = play(q.a, j, THEIRS), p = profile(a, OURS);
      if (!p) return null;
      value = Math.min(value, p.value); minMat = Math.min(minMat, materialScore(a));
      loss = Math.max(loss, losses(a)); future = Math.min(future, p.reserveForecast);
    }
    return { value: Number.isFinite(value) ? value : q.p.value,
      mat: Number.isFinite(minMat) ? minMat : materialScore(q.a), loss,
      reserve: Number.isFinite(future) ? future : q.p.reserveForecast };
  }
  const old = worst({ a: base, p: baseline });
  if (!old) return -1;
  let best = choice, value = old.value;
  for (const q of shortlist.slice(0, 3)) {
    const next = worst(q);
    if (!next) break;
    if (next.value >= value + 1 && next.mat >= old.mat && next.loss <= old.loss && next.reserve >= old.reserve + .35) {
      best = q.i; value = next.value;
    }
  }
  return best === choice ? -1 : best;
}

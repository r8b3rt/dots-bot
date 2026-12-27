import { applyMove, enclosed } from './index.js';

// Unlike a cut around an occupied enemy group, this graph must be able to
// keep empty cells on the inside. Seed several neutral cells and use exact
// vertex cuts to discover flexible future pools (not fixed diamond rings).
const neighbors = (i, w, h) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1,
  i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1];
const boundary = (i, w, h) => i % w === 0 || i % w === w - 1 || i < w || i >= w * (h - 1);
const geometry = new Map();
function seedShapes(w, h, deadline) {
  const key = `${w}:${h}`;
  if (geometry.has(key)) return geometry.get(key);
  const list = [], templates = [];
  // These are only seed sets that select the inside of a min-cut. The actual
  // resulting wall is discovered by flow and may have any legal shape.
  function add(points) {
    const set = new Set(points.map(([x, y]) => `${x},${y}`)), border = new Map();
    for (const [x, y] of points) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const k = `${x + dx},${y + dy}`;
      if (!set.has(k)) border.set(k, [x + dx, y + dy]);
    }
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    templates.push({ cells: points.map(([x, y]) => x + y * w).sort((a, b) => a - b),
      wall: [...border.values()].map(([x, y]) => x + y * w),
      minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
  }
  add([[0, 0]]);
  for (const r of [1, 2, 3, 4]) {
    add(Array.from({ length: 2 * r + 1 }, (_, j) => [j - r, 0]));
    add(Array.from({ length: 2 * r + 1 }, (_, j) => [0, j - r]));
    const c = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -(r - Math.abs(dy)); dx <= r - Math.abs(dy); dx++) c.push([dx, dy]);
    add(c);
  }
  for (const dx of [1, 2, 3]) for (const dy of [1, 2, 3]) {
    const c = [];
    for (let yy = 0; yy <= dy; yy++) for (let xx = 0; xx <= dx; xx++) c.push([xx, yy]);
    add(c);
  }
  for (let y = 1; y < h - 1; y++) {
    if (performance.now() >= deadline) return null;
    for (let x = 1; x < w - 1; x++) {
      const i = x + y * w;
      for (const t of templates) {
        if (x + t.minX <= 0 || x + t.maxX >= w - 1 || y + t.minY <= 0 || y + t.maxY >= h - 1) continue;
        list.push({ cells: t.cells.map(j => i + j), boundary: t.wall.map(j => i + j) });
      }
    }
  }
  if (geometry.size >= 4) geometry.delete(geometry.keys().next().value);
  geometry.set(key, list);
  return list;
}

// A plan is an exact *conditional* enclosure: all its missing cells can be
// legally placed and after doing so the reported cells really are exclusive
// empty territory. It is not a claim that the opponent will allow the plan.
export function emptyCuts(b, w, h, color, red, deadline = Infinity, cap = 9, limit = 48) {
  if (!b.length || b.length > 625 || b.length !== w * h || performance.now() >= deadline) return null;
  const n = b.length, enemy = 3 - color, our = enclosed(b, w, h, color), their = enclosed(b, w, h, enemy);
  const source = 2 * n, sink = source + 1, nn = sink + 1, inf = cap + 1;
  const legal = i => !b[i] && !our[i] && !their[i];
  const seeds = [], shapes = seedShapes(w, h, deadline);
  if (!shapes) return null;
  for (const q of shapes) {
    if (performance.now() >= deadline) return null;
    if (q.cells.some(i => !legal(i) && b[i] !== enemy)) continue;
    let support = 0, blocking = 0, free = 0, foe = 0;
    for (const i of q.boundary) {
      if (b[i] === color) support++;
      else if (b[i] || their[i]) blocking++;
    }
    for (const i of q.cells) {
      if (legal(i)) free++;
      else if (b[i] === enemy) foe++;
    }
    if (support < 2 || free < 1 || blocking > 2) continue;
    const missing = q.boundary.length - support;
    const rank = (free * .65 + foe * 2) / (Math.max(1, missing) + 1.2) ** 1.1
      * (1 + support * .15) / (1 + blocking * .8);
    seeds.push({ ...q, rank });
  }
  seeds.sort((a, b) => b.rank - a.rank);
  const chosen = [];
  const overlap = (a, b) => a.cells.filter(i => b.cells.includes(i)).length / Math.min(a.cells.length, b.cells.length);
  for (const q of seeds) {
    if (performance.now() >= deadline) return null;
    if (chosen.some(x => x.cells.length === q.cells.length && overlap(x, q) > .7)) continue;
    chosen.push(q);
    if (chosen.length >= limit) break;
  }
  if (!chosen.length) return [];
  const adj = Array.from({ length: nn }, () => []), to = [], capacity = [];
  const add = (a, b, c) => {
    adj[a].push(to.length); adj[b].push(to.length + 1); to.push(b, a); capacity.push(c, 0);
  };
  for (let i = 0; i < n; i++) {
    if (b[i] === color) continue;
    add(i, i + n, legal(i) ? 1 : inf);
    for (const j of neighbors(i, w, h)) if (j >= 0 && b[j] !== color) add(i + n, j, inf);
    if (boundary(i, w, h)) add(i + n, sink, inf);
  }
  const sources = new Map();
  for (const q of chosen) for (const i of q.cells) if (!sources.has(i)) {
    // Connect to the OUT half of a seeded vertex, so the seed itself cannot
    // be used as the missing wall. A completed plan must still pass flood fill.
    sources.set(i, to.length); add(source, i + n, 0);
  }
  const original = Int16Array.from(capacity), pred = new Int32Array(nn), queue = new Int32Array(nn);
  const results = new Map();
  function record(side, flow) {
    if (performance.now() >= deadline) return;
    const cut = [];
    let potential = 0;
    for (let i = 0; i < n; i++) {
      if (side(i) && !side(i + n) && legal(i)) cut.push(i);
      if (side(i + n) && legal(i)) potential++;
    }
    if (cut.length !== flow || potential < 3 || results.has(cut.join(','))) return;
    let a = b;
    for (const i of cut) a = applyMove(a, i, w, h, color, enemy, undefined, red).board;
    if (!cut.every(i => a[i] === color)) return;
    const o = enclosed(a, w, h, color), e = enclosed(a, w, h, enemy), inside = [], victims = [];
    for (let i = 0; i < n; i++) {
      if (!a[i] && o[i] && !e[i] && (!our[i] || their[i])) inside.push(i);
      if (b[i] === enemy && a[i] === (enemy === 1 ? 3 : 4)) victims.push(i);
    }
    if (inside.length < 3) return;
    let contested = 0;
    for (const i of cut) if (neighbors(i, w, h).some(j => j >= 0 && b[j] === enemy)) contested++;
    const val = (inside.length * .65 + victims.length * 1.5) / (cut.length + 1.15) ** 1.18 / (1 + .08 * contested);
    results.set(cut.join(','), { cut, inside, free: inside.length, enemy: victims.length, val, victims });
  }
  for (const q of chosen) {
    if (performance.now() >= deadline) return null;
    const caps = original.slice();
    for (const i of q.cells) caps[sources.get(i)] = inf;
    let flow = 0;
    while (flow <= cap) {
      pred.fill(-1); pred[source] = -2;
      let head = 0, tail = 1; queue[0] = source;
      while (head < tail && pred[sink] === -1) {
        if ((head & 127) === 0 && performance.now() >= deadline) return null;
        const u = queue[head++];
        for (const k of adj[u]) if (caps[k] > 0 && pred[to[k]] === -1) { pred[to[k]] = k; queue[tail++] = to[k]; }
      }
      if (pred[sink] === -1) break;
      let amount = inf;
      for (let j = sink; j !== source; j = to[pred[j] ^ 1]) amount = Math.min(amount, caps[pred[j]]);
      flow += amount;
      for (let j = sink; j !== source; j = to[pred[j] ^ 1]) { caps[pred[j]] -= amount; caps[pred[j] ^ 1] += amount; }
      if (flow > cap) break;
    }
    if (!flow || flow > cap) continue;
    record(i => pred[i] !== -1, flow);
    // Both extremal equal-capacity cuts: the larger source side can expose
    // a large reserve even when the smallest cut only surrounds a few cells.
    const reach = new Uint8Array(nn); reach[sink] = 1;
    let head = 0, tail = 1; queue[0] = sink;
    while (head < tail) {
      const u = queue[head++];
      for (const k of adj[u]) if (caps[k ^ 1] > 0 && !reach[to[k]]) { reach[to[k]] = 1; queue[tail++] = to[k]; }
    }
    record(i => !reach[i], flow);
  }
  return performance.now() < deadline ? [...results.values()].sort((a, b) => b.val - a.val || b.free - a.free || a.cut.length - b.cut.length) : null;
}

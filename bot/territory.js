// Prize-collecting vertex cut. A source edge pays for each stone or
// vacant intersection left outside. Splitting a vertex charges for one
// missing wall point. The sink is the open boundary. One flow thus finds
// several threatened regions, even ones without a large connected group.
export function territoryPlans(board, cross, wall, own, other, price, stop) {
  const n = board.length, source = 2*n, sink = source + 1;
  const head = new Int32Array(sink+1).fill(-1);
  const next = new Int32Array(14*n), to = new Int32Array(14*n);
  const cap = new Int32Array(14*n);
  let length = 0;
  function edge(u,v,c) {
    to[length] = v; cap[length] = c; next[length] = head[u]; head[u] = length++;
    to[length] = u; next[length] = head[v]; head[v] = length++;
  }
  const gates = new Int32Array(n);
  const inf = n*10 + 1;
  for (let i=0; i<n; i++) {
    if (board[i] === wall || !own.seen[i]) continue;
    const input = i*2, output = input+1;
    // Do not pay a reward for the gap itself. Its input, but not its
    // output, belongs to the source component in the final cut.
    if (board[i] === 3-wall || !board[i]) edge(source,output,board[i] ? 10 : 4);
    gates[i] = length;
    edge(input,output,board[i] || !other.seen[i] ? inf : price*10);
    if (cross[i].length < 4) edge(output,sink,inf);
    for (const j of cross[i]) if (board[j] !== wall) edge(output,2*j,inf);
  }

  const level = new Int32Array(sink+1), queue = new Int32Array(sink+1);
  const ptr = new Int32Array(sink+1), path = new Int32Array(sink+1);
  function flood(start, reverse) {
    level.fill(-1);
    level[start] = 0;
    queue[0] = start;
    let tail = 1;
    for (let k=0; k<tail; k++) {
      const u = queue[k];
      for (let e=head[u]; e!==-1; e=next[e]) {
        const v = to[e];
        if (cap[e^reverse] && level[v] < 0) {
          level[v] = level[u]+1;
          queue[tail++] = v;
        }
      }
    }
  }
  // Iterative Dinic traversal also works for a long winding corridor.
  for (;;) {
    if (stop()) return null;
    flood(source,0);
    if (level[sink] < 0) break;
    ptr.set(head);
    let u = source, depth = 0;
    for (;;) {
      if (u === sink) {
        let flow = inf;
        for (let k=0; k<depth; k++) flow = Math.min(flow,cap[path[k]]);
        for (let k=0; k<depth; k++) {
          const e = path[k];
          cap[e] -= flow;
          cap[e^1] += flow;
        }
        u = source;
        depth = 0;
      }
      let e = ptr[u];
      while (e !== -1 && (!cap[e] || level[to[e]] !== level[u]+1)) e = next[e];
      ptr[u] = e;
      if (e !== -1) {
        path[depth++] = e;
        u = to[e];
      } else {
        if (!depth) break;
        level[u] = -1;
        u = to[path[--depth]^1];
      }
    }
  }
  const inside = level.slice();
  flood(sink,1);
  // Protecting a gap raises its capacity to infinity. The increase in
  // maximum flow equals the reduction in the opponent's best attainable
  // payoff, including any alternative contour. Reuse the residual graph.
  const backup = cap.slice(), parent = new Int32Array(sink+1);
  function leverage(i) {
    cap.set(backup);
    cap[gates[i]] = inf;
    let gain = 0;
    for (;;) {
      if (stop()) return 0;
      parent.fill(-1);
      parent[source] = -2;
      queue[0] = source;
      let tail = 1;
      for (let k=0; k<tail && parent[sink] < 0; k++) {
        const u = queue[k];
        for (let e=head[u]; e!==-1; e=next[e]) {
          const v = to[e];
          if (cap[e] && parent[v] === -1) {
            queue[tail++] = v;
            parent[v] = e;
          }
        }
      }
      if (parent[sink] < 0) return gain/10;
      let flow = inf;
      for (let v=sink; v!==source; v=to[parent[v]^1]) flow = Math.min(flow,cap[parent[v]]);
      gain += flow;
      for (let v=sink; v!==source; v=to[parent[v]^1]) {
        cap[parent[v]] -= flow;
        cap[parent[v]^1] += flow;
      }
    }
  }
  const plans = [], visited = new Uint8Array(n);
  for (let i=0; i<n; i++) {
    if (visited[i] || inside[2*i+1] < 0) continue;
    const cells = [i], gaps = new Set();
    visited[i] = 1;
    let stones = 0, pool = 0;
    for (const j of cells) {
      if (!board[j]) pool++;
      if (board[j] === 3-wall) stones++;
      for (const k of cross[j]) {
        if (visited[k] || board[k] === wall) continue;
        if (inside[2*k+1] < 0) gaps.add(k);
        else { cells.push(k); visited[k] = 1; }
      }
    }
    const exits = [...gaps];
    const fixed = exits.filter(j => level[2*j+1] >= 0);
    const gains = new Map();
    if (exits.length >= 2 && exits.length <= 12) {
      for (const j of fixed) {
        if (stop()) return null;
        gains.set(j, leverage(j));
      }
    }
    if (exits.length) plans.push({ stones, pool, exits, fixed, gains });
  }
  return plans;
}

// Number of friendly placements needed to make a permanent connection
// to the boundary. Share each stone's weight among equal shortest paths.
export function escapeRoutes(board, cross, side, graph) {
  const n = board.length;
  const distance = new Int32Array(n).fill(n+1);
  const weight = new Float64Array(n);
  const queue = new Int32Array(2*n+2);
  let head = n, tail = n;
  for (let i=0; i<n; i++) {
    if (board[i] === 3-side) continue;
    if (board[i] === side) weight[i] = 1;
    if (cross[i].length === 4) continue;
    distance[i] = !board[i] && graph.seen[i] ? 1 : 0;
    if (distance[i]) queue[tail++] = i;
    else queue[--head] = i;
  }
  const order = [];
  while (head<tail) {
    const i = queue[head++];
    order.push(i);
    for (const j of cross[i]) {
      if (board[j] === 3-side || distance[j] <= n) continue;
      const cost = !board[j] && graph.seen[j] ? 1 : 0;
      distance[j] = distance[i]+cost;
      if (cost) queue[tail++] = j;
      else queue[--head] = j;
    }
  }
  // Propagate backwards along the acyclic discovery order, including
  // zero-cost steps through connected stones.
  const rank = new Int32Array(n);
  order.forEach((v,k) => { rank[v] = k; });
  for (let k=order.length-1; k>=0; k--) {
    const i = order[k];
    if (!weight[i] || !distance[i] || cross[i].length < 4) continue;
    const prior = distance[i] - Number(!board[i] && !!graph.seen[i]);
    const links = cross[i].filter(j => rank[j]<k && distance[j] === prior);
    for (const j of links) weight[j] += weight[i]/links.length;
  }
  return { distance, weight };
}

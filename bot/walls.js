// Minimum number of empty intersections required to seal an escape route.
// Split each cell into input/output vertices. Live defenders and dead stones
// cannot be occupied by the attacker, so give those vertices high capacity.
// At the configured number of disjoint exits the group is outside our tactical horizon.
export function wallCuts(board, cross, attacker, stop, limit = 4, outside, sources) {
  const sink = board.length * 2;
  const edges = Array.from({ length: sink + 1 }, () => []);
  const to = [], capacity = [];
  function connect(u, v, room) {
    edges[u].push(to.length);
    edges[v].push(to.length + 1);
    to.push(v, u);
    capacity.push(room, 0);
  }
  for (let i = 0; i < board.length; i++) {
    if (board[i] === attacker) continue;
    connect(i * 2, i * 2 + 1, board[i] || (outside && !outside[i]) ? limit : 1);
    if (cross[i].length < 4) connect(i * 2 + 1, sink, limit);
    for (const j of cross[i]) {
      if (board[j] !== attacker) connect(i * 2 + 1, j * 2, limit);
    }
  }
  const parent = new Int32Array(sink + 1);
  const queue = new Int32Array(sink + 1);
  const residual = new Uint8Array(capacity);
  const visited = new Uint8Array(board.length);
  const cuts = [];
  for (const i of sources ?? board.keys()) {
    if (board[i] !== 3 - attacker || visited[i]) continue;
    if (stop()) break;
    // Orthogonally connected stones share every escape cut.
    const group = [i];
    visited[i] = 1;
    let anchored = false;
    for (const v of group) {
      if (cross[v].length < 4) anchored = true;
      for (const j of cross[v]) {
        if (board[j] === board[i] && !visited[j]) {
          visited[j] = 1;
          group.push(j);
        }
      }
    }
    if (anchored) continue;
    residual.set(capacity);
    const start = 2 * i;
    for (let flow = 0; flow < limit; flow++) {
      parent.fill(-1);
      parent[start] = -2;
      queue[0] = start;
      let tail = 1;
      for (let head = 0; head < tail && parent[sink] < 0; head++) {
        for (const e of edges[queue[head]]) {
          const v = to[e];
          if (residual[e] && parent[v] === -1) {
            queue[tail++] = v;
            parent[v] = e;
          }
        }
      }
      if (parent[sink] < 0) {
        if (flow >= 2) {
          const exits = [];
          let victims = 0;
          for (let k = 0; k < tail; k++) {
            const v = queue[k];
            if (!(v & 1) && board[v / 2] === 3 - attacker) victims++;
            if (!(v & 1) && parent[v + 1] === -1) exits.push(v / 2);
          }
          // An edge belonging to every minimum cut has its input on the
          // source side and its output on the sink side in every solution.
          // Find the latter set by traversing residual edges backwards.
          const reachesSink = new Uint8Array(sink + 1);
          reachesSink[sink] = 1;
          const reverse = [sink];
          for (const v of reverse) {
            for (const e of edges[v]) {
              if (residual[e ^ 1] && !reachesSink[to[e]]) {
                reachesSink[to[e]] = 1;
                reverse.push(to[e]);
              }
            }
          }
          const mandatory = exits.filter(j => reachesSink[j * 2 + 1]);
          // The complement of the sink-reachable set gives the outermost minimum cut.
          const outer = [];
          for (let j = 0; j < board.length; j++) {
            if (!board[j] && !reachesSink[2*j] && reachesSink[2*j+1]) outer.push(j);
          }
          cuts.push({ exits, outer, mandatory, victims, size: group.length });
        }
        break;
      }
      for (let v = sink; v !== start;) {
        const e = parent[v];
        residual[e]--;
        residual[e ^ 1]++;
        v = to[e ^ 1];
      }
    }
  }
  return cuts;
}

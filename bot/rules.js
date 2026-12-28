const EMPTY = 0;
const OUR_LIVE = 1;
const ENEMY_LIVE = 2;
const OUR_DEAD = 3;
const ENEMY_DEAD = 4;
function coordIndex(x, y, width) {
  return y * width + x;
}

function countLive(board, code) {
  let count = 0;
  for (let i = 0; i < board.length; i += 1) {
    if (board[i] === code) count += 1;
  }
  return count;
}

function materialScore(board) {
  let score = 0;
  for (const cell of board) {
    if (cell === ENEMY_DEAD) score++;
    else if (cell === OUR_DEAD) score--;
  }
  return score;
}

function buildBoard(request) {
  const { width, height } = request.field;
  const board = new Uint8Array(width * height);
  const dead = request.dead || { red: [], blue: [] };
  const deadSets = {
    red: new Set((dead.red || []).map(([x, y]) => coordIndex(x, y, width))),
    blue: new Set((dead.blue || []).map(([x, y]) => coordIndex(x, y, width))),
  };
  const ourColor = request.you;

  for (const color of ['red', 'blue']) {
    const ours = color === ourColor;
    const liveCode = ours ? OUR_LIVE : ENEMY_LIVE;
    const deadCode = ours ? OUR_DEAD : ENEMY_DEAD;
    for (const [x, y] of request.points[color]) {
      const index = coordIndex(x, y, width);
      board[index] = deadSets[color].has(index) ? deadCode : liveCode;
    }
  }

  return { board, width, height };
}

/** Клетки, недостижимые с края по четырём направлениям. */
function enclosed(board, width, height, wallCode) {
  const outside = new Uint8Array(board.length);
  const queue = new Int32Array(board.length);
  let head = 0;
  let tail = 0;
  const visit = (index) => {
    if (outside[index] || board[index] === wallCode) return;
    outside[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < board.length - width) visit(index + width);
  }
  for (let index = 0; index < board.length; index++) {
    outside[index] = Number(!outside[index] && board[index] !== wallCode);
  }
  return outside;
}
function deadCodeFor(playerCode) {
  return playerCode === OUR_LIVE ? OUR_DEAD : ENEMY_DEAD;
}

/** Моделирует пересчёт Arena v1: сначала красные, затем синие. */
export function applyMove(board, index, width, height, playerCode, enemyCode, enemyTerritory, redCode) {
  if (board[index] !== EMPTY) return null;

  const nextBoard = board.slice();
  nextBoard[index] = playerCode;
  const blueCode = redCode === playerCode ? enemyCode : playerCode;
  for (let round = 0; round < 20; round++) {
    let changed = false;
    for (const [wall, victim] of [[redCode, blueCode], [blueCode, redCode]]) {
      // Если противник проверяется первым, его стены ещё не изменились.
      const mask = round === 0 && wall === enemyCode && wall === redCode && enemyTerritory
        ? enemyTerritory
        : enclosed(nextBoard, width, height, wall);
      const dead = deadCodeFor(victim);
      for (let i = 0; i < nextBoard.length; i++) {
        const current = nextBoard[i];
        if (current !== victim && current !== dead) continue;
        const updated = mask[i] ? dead : victim;
        if (current !== updated) {
          nextBoard[i] = updated;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  let captured = 0;
  const enemyDead = deadCodeFor(enemyCode);
  for (let i = 0; i < board.length; i++) {
    if (board[i] === enemyCode && nextBoard[i] === enemyDead) captured++;
  }
  return { board: nextBoard, captured, selfCaptured: nextBoard[index] === deadCodeFor(playerCode) };
}

// Точка сочленения в графе клеток, проходимых из-за края поля: если
// поставить в неё стену, поддерево без обходного пути окажется в окружении.
export function captureTopology(board, width, height, wall, target, enemyTerritory, scratch) {
  const size = board.length;
  const seen = scratch?.seen ?? new Int32Array(size);
  const low = scratch?.low ?? new Int32Array(size);
  const targets = scratch?.targets ?? new Int32Array(size);
  const captures = scratch?.captures ?? new Int32Array(size);
  const stack = scratch?.stack ?? new Int32Array(size);
  const direction = scratch?.direction ?? new Uint8Array(size);
  const pools = scratch?.pools;
  const spaces = scratch?.spaces;
  if (scratch) {
    seen.fill(0);
    captures.fill(0);
    direction.fill(0);
    pools.fill(0);
  }
  const isBorder = (i) => i < width || i >= size - width
    || i % width === 0 || i % width === width - 1;
  let clock = 1;

  function enter(i) {
    seen[i] = ++clock;
    if (spaces) spaces[i] = Number(board[i] === EMPTY);
    low[i] = isBorder(i) ? 1 : clock;
    targets[i] = Number(board[i] === target && (target !== EMPTY || !enemyTerritory[i]));
  }

  for (let start = 0; start < size; start += 1) {
    if (seen[start] || board[start] === wall || !isBorder(start)) continue;
    enter(start);
    let depth = 0;
    stack[0] = start;
    while (depth >= 0) {
      const i = stack[depth];
      const dir = direction[i]++;
      if (dir === 4) {
        depth -= 1;
        if (depth >= 0) {
          const parent = stack[depth];
          if (low[i] >= seen[parent]) captures[parent] += targets[i];
          if (spaces) {
            if (low[i] >= seen[parent]) pools[parent] += spaces[i];
            spaces[parent] += spaces[i];
          }
          low[parent] = Math.min(low[parent], low[i]);
          targets[parent] += targets[i];
        }
        continue;
      }
      if ((dir === 0 && i % width === 0) || (dir === 1 && i % width === width - 1)) continue;
      const next = dir === 0 ? i - 1 : dir === 1 ? i + 1 : dir === 2 ? i - width : i + width;
      if (next < 0 || next >= size || board[next] === wall) continue;
      if (seen[next]) {
        if (depth === 0 || next !== stack[depth - 1]) low[i] = Math.min(low[i], seen[next]);
      } else {
        enter(next);
        stack[++depth] = next;
      }
    }
  }

  return { seen, captures };
}

function topologyTerritory(board, wall, seen) {
  const territory = new Uint8Array(board.length);
  for (let i = 0; i < board.length; i++) {
    if (!seen[i] && board[i] !== wall) territory[i] = 1;
  }
  return territory;
}

function topologyCaptures(board, width, height, wall, target, enemyTerritory, redCode, captures) {
  const moves = [];
  for (let index = 0; index < board.length; index += 1) {
    if (!captures[index] || board[index] !== EMPTY) continue;
    // Красные проверяются первыми: замыкание внутри синей территории
    // может разрушить её стены и спасти поставленную красную точку.
    const count = !enemyTerritory[index] ? captures[index] : target !== EMPTY && wall === redCode
      ? applyMove(board, index, width, height, wall, target, enemyTerritory, redCode).captured
      : 0;
    if (count) moves.push({ index, count });
  }
  return moves.sort((a, b) => b.count - a.count || a.index - b.index);
}

function captureMoves(board, width, height, wall, target, enemyTerritory, redCode) {
  const { captures } = captureTopology(board, width, height, wall, target, enemyTerritory);
  return topologyCaptures(board, width, height, wall, target, enemyTerritory, redCode, captures);
}

// Both territory and closing squares are properties of the same graph.
// Reuse each traversal; the red-entry exception still executes actual rules
// against the opposing mask rather than deducing it from graph shape.
export function scanTopologies(board, width, height, redCode) {
  const our = captureTopology(board, width, height, OUR_LIVE, ENEMY_LIVE);
  const their = captureTopology(board, width, height, ENEMY_LIVE, OUR_LIVE);
  const masks = [null, topologyTerritory(board, OUR_LIVE, our.seen), topologyTerritory(board, ENEMY_LIVE, their.seen)];
  const captures = [null,
    topologyCaptures(board, width, height, OUR_LIVE, ENEMY_LIVE, masks[ENEMY_LIVE], redCode, our.captures),
    topologyCaptures(board, width, height, ENEMY_LIVE, OUR_LIVE, masks[OUR_LIVE], redCode, their.captures),
  ];
  return { masks, captures };
}

function findFreeIndex(board, width, height, ownTerritory, enemyTerritory) {
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  let best = -1;
  let bestPriority = Infinity;
  for (let index = 0; index < board.length; index += 1) {
    if (board[index] !== EMPTY) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    const zone = enemyTerritory?.[index] ? 2 : ownTerritory?.[index] ? 1 : 0;
    const priority = zone * (width + height) + Math.abs(x - cx) + Math.abs(y - cy);
    if (priority < bestPriority) {
      best = index;
      bestPriority = priority;
    }
  }
  return best;
}

function reserveMargin(board, width, height) {
  const ours = enclosed(board, width, height, OUR_LIVE);
  const theirs = enclosed(board, width, height, ENEMY_LIVE);
  let balance = 0;
  for (let i = 0; i < board.length; i++) {
    if (board[i] === EMPTY) balance += ours[i] - theirs[i];
  }
  return balance;
}

export { buildBoard, enclosed, captureMoves, materialScore, findFreeIndex, reserveMargin };

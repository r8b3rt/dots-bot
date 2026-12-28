// Historical probes used only by the December replay tests.
export * from '../../../bot/index.js';
import { applyMove, enclosed, captureMoves, materialScore, findFreeIndex } from '../../../bot/index.js';
import { proveForkGain } from './fork-defense.js';
const EMPTY = 0;
const OUR_LIVE = 1;
const ENEMY_LIVE = 2;
const OUR_DEAD = 3;
const ENEMY_DEAD = 4;

const NEIGHBORS_8 = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0],             [1, 0],
  [-1, 1],  [0, 1],    [1, 1],
];


const CONFIG = {
  maxThinkFraction: 0.2375,
  thinkFraction: 0.52,
  gameClockDivisor: 120,
  rootMoves: 28,
  replyMoves: 10,
  tacticalRoots: 6,
  oversample: 2,
  earlyRadius: 2,
  lateRadius: 1,
  earlyGameStones: 450,
};

const WEIGHTS = {
  orderingCapture: 6_500,
  orderingReserve: 60,
  enclosedReserve: 400,
  selfCapturePenalty: 12_000,
  captured: 5_000,
  lost: 5_400,
  live: 1.8,
  connectivity: 13,
  frontier: 0.22,
  singleton: 0.8,
  groupSize: 0.12,
  rootCapture: 120,
  rootSelfCapture: 300,
  ownAdjacent: 8,
  enemyAdjacent: 7,
  ownNear: 1.5,
  enemyNear: 2.1,
  contact: 10,
  support: 4,
  crowding: 9,
  isolation: 8,
  bridge: 18,
  pressure: 5,
  edge: 3,
  center: 7,
};

function coordIndex(x, y, width) {
  return y * width + x;
}


/**
 * Создаёт группы точек одного цвета по 8 направлениям.
 * Возвращает id группы для каждой клетки и размеры групп.
 */
function buildGroups(board, width, height, code) {
  const ids = new Int32Array(board.length);
  const sizes = [0];
  const queue = new Int32Array(board.length);
  let groupId = 0;

  for (let start = 0; start < board.length; start += 1) {
    if (board[start] !== code || ids[start] !== 0) continue;
    groupId += 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    ids[start] = groupId;

    while (head < tail) {
      const index = queue[head++];
      const x = index % width;
      const y = Math.floor(index / width);
      for (const [dx, dy] of NEIGHBORS_8) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = coordIndex(nx, ny, width);
        if (board[next] !== code || ids[next] !== 0) continue;
        ids[next] = groupId;
        queue[tail++] = next;
      }
    }
    sizes[groupId] = tail;
  }

  return { ids, sizes };
}

function countAdjacentGroups(ids, x, y, width, height) {
  const seen = new Set();
  for (const [dx, dy] of NEIGHBORS_8) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    const groupId = ids[coordIndex(nx, ny, width)];
    if (groupId) seen.add(groupId);
  }
  return seen.size;
}

function positionalScore(
  board, index, width, height, ownCode, enemyCode, ownGroups, enemyGroups, liveTotal,
) {
  const x = index % width;
  const y = Math.floor(index / width);
  let ownAdjacent = 0;
  let enemyAdjacent = 0;
  let ownNear = 0;
  let enemyNear = 0;

  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const value = board[coordIndex(nx, ny, width)];
      const adjacent = Math.max(Math.abs(dx), Math.abs(dy)) === 1;
      if (value === ownCode) {
        if (adjacent) ownAdjacent += 1;
        else ownNear += 1;
      } else if (value === enemyCode) {
        if (adjacent) enemyAdjacent += 1;
        else enemyNear += 1;
      }
    }
  }

  const ownGroupCount = countAdjacentGroups(ownGroups.ids, x, y, width, height);
  const enemyGroupCount = countAdjacentGroups(enemyGroups.ids, x, y, width, height);

  let score = ownAdjacent * WEIGHTS.ownAdjacent + enemyAdjacent * WEIGHTS.enemyAdjacent;
  score += Math.min(ownNear, 8) * WEIGHTS.ownNear;
  score += Math.min(enemyNear, 8) * WEIGHTS.enemyNear;
  if (ownAdjacent && enemyAdjacent) score += WEIGHTS.contact;
  if (ownAdjacent >= 2) score += WEIGHTS.support;
  if (ownAdjacent >= 5) score -= WEIGHTS.crowding;
  if (ownAdjacent === 0 && enemyAdjacent === 0) score -= WEIGHTS.isolation;

  // Соединение разрозненных групп обычно полезнее, чем добавление точки
  // в уже плотную группу. Аналогично, контакт с несколькими вражескими
  // группами создаёт возможности для разделения и давления.
  score += Math.max(0, ownGroupCount - 1) * WEIGHTS.bridge;
  score += Math.max(0, enemyGroupCount - 1) * WEIGHTS.pressure;

  if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
    if (ownAdjacent || enemyAdjacent) score += WEIGHTS.edge;
  }

  if (liveTotal < 30) {
    const cx = (width - 1) / 2;
    const cy = (height - 1) / 2;
    const maxDistance = Math.max(1, cx + cy);
    const distance = Math.abs(x - cx) + Math.abs(y - cy);
    score += WEIGHTS.center * (1 - distance / maxDistance);
  }

  return score;
}

function generateCandidateIndices(board, width, height, ownCode, enemyCode, limit, forbiddenMask, enemyTerritory, ownGroups, enemyGroups) {
  const size = board.length;
  const marked = new Uint8Array(size);
  const candidates = [];
  let liveTotal = 0;
  for (let i = 0; i < size; i += 1) {
    if (board[i] === ownCode || board[i] === enemyCode) liveTotal += 1;
  }

  const radius = liveTotal < CONFIG.earlyGameStones
    ? CONFIG.earlyRadius
    : CONFIG.lateRadius;

  for (let index = 0; index < size; index += 1) {
    if (board[index] !== ownCode && board[index] !== enemyCode) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = coordIndex(nx, ny, width);
        if (board[next] !== EMPTY || marked[next] || forbiddenMask[next]) continue;
        marked[next] = 1;
        candidates.push(next);
      }
    }
  }

  if (liveTotal < 8) {
    const cx = Math.floor(width / 2);
    const cy = Math.floor(height / 2);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const index = coordIndex(x, y, width);
        if (board[index] === EMPTY && !marked[index] && !forbiddenMask[index]) {
          marked[index] = 1;
          candidates.push(index);
        }
      }
    }
  }

  // Если рядом с фронтиром нет безопасных клеток, ищем любую свободную
  // клетку вне закрытых территорий, затем внутри своей. В чужую идём
  // только если все свободные клетки там.
  if (candidates.length === 0) {
    for (let index = 0; index < size; index += 1) {
      if (board[index] === EMPTY && !forbiddenMask[index]) candidates.push(index);
    }
  }

  if (candidates.length === 0) {
    for (let index = 0; index < size; index += 1) {
      if (board[index] === EMPTY && !enemyTerritory[index]) candidates.push(index);
    }
  }

  if (candidates.length === 0) {
    for (let index = 0; index < size; index += 1) {
      if (board[index] === EMPTY) candidates.push(index);
    }
  }

  const ranked = candidates.map((index) => ({
    index,
    positional: positionalScore(
      board, index, width, height, ownCode, enemyCode,
      ownGroups, enemyGroups, liveTotal,
    ),
  }));
  ranked.sort((a, b) => b.positional - a.positional || a.index - b.index);
  return ranked.slice(0, limit).map((item) => item.index);
}

function rankMoves(board, width, height, playerCode, enemyCode, limit, deadline,
  ownTerritory, enemyTerritory, forced, redCode, valueReserves, analysis, advice) {
  // Любая клетка внутри закрытой области нежелательна:
  // - в чужой территории наша точка сразу погибнет и даст сопернику очко;
  // - в своей территории ход не приносит очков и расходует очередь, хотя
  //   такая клетка могла бы остаться ловушкой для точки соперника.
  const forbiddenMask = new Uint8Array(board.length);
  for (let i = 0; i < board.length; i += 1) {
    if (ownTerritory[i] || enemyTerritory[i]) forbiddenMask[i] = 1;
  }

  const groupsOwn = analysis?.own ?? buildGroups(board, width, height, playerCode);
  const groupsEnemy = analysis?.enemy ?? buildGroups(board, width, height, enemyCode);
  const rawCandidates = generateCandidateIndices(
    board, width, height, playerCode, enemyCode,
    Math.max(limit * CONFIG.oversample, limit), forbiddenMask, enemyTerritory, groupsOwn, groupsEnemy,
  );
  const liveTotal = countLive(board, playerCode) + countLive(board, enemyCode);
  const ranked = [];
  // Empty cells cut off from the border supply safe moves when neutral space runs out.
  const reserveMoves = new Map();
  if (valueReserves) {
    for (const [wall, opposingZone] of [[playerCode, enemyTerritory], [enemyCode, ownTerritory]]) {
      for (const { index, count } of captureMoves(board, width, height, wall, EMPTY, opposingZone, redCode)) {
        if (!forbiddenMask[index]) reserveMoves.set(index, Math.max(count, reserveMoves.get(index) ?? 0));
      }
    }
  }

  for (const index of new Set([...forced, ...reserveMoves.keys(), ...rawCandidates])) {
    if (performance.now() >= deadline) {
      if (!ranked.length || playerCode !== OUR_LIVE) return null;
      break;
    }
    const simulation = applyMove(
      board, index, width, height, playerCode, enemyCode, enemyTerritory, redCode,
    );
    if (!simulation) continue;

    const position = positionalScore(
      board, index, width, height, playerCode, enemyCode,
      groupsOwn, groupsEnemy, liveTotal,
    );
    const connection = analysis?.own.cuts.get(index);
    const cut = analysis?.enemy.cuts.get(index);
    const frontierBonus = (connection?.contested ? 12 : 0) + (cut?.contested ? 8 : 0);
    // Surface quiet preparations for a large enclosure among the opponent replies.
    const setup = playerCode === ENEMY_LIVE && board.length >= 100 && board.length <= 400
      ? projectedPressure(simulation.board, width, height, playerCode, enemyCode)
      : 0;
    const score = simulation.captured * WEIGHTS.orderingCapture + frontierBonus + setup
      + position + WEIGHTS.orderingReserve * (reserveMoves.get(index) ?? 0) + (advice?.(board, index, width, height) ?? 0)
      - (simulation.selfCaptured ? WEIGHTS.selfCapturePenalty : 0);

    ranked.push({
      index,
      board: simulation.board,
      captured: simulation.captured,
      selfCaptured: simulation.selfCaptured,
      orderScore: score,
    });
  }

  ranked.sort((a, b) => b.orderScore - a.orderScore || a.index - b.index);
  const shortlist = ranked.slice(0, limit);
  const required = new Set(forced);
  return ranked.filter(({ index }) => required.has(index))
    .concat(shortlist.filter(({ index }) => !required.has(index)));
}
function holdsAgainstCaptures(board, width, height, redCode, minimum, deadline) {
  if (materialScore(board) < minimum || performance.now() >= deadline) return false;
  const territory = enclosed(board, width, height, OUR_LIVE);
  return captureMoves(board, width, height, ENEMY_LIVE, OUR_LIVE, territory, redCode).every(({ index }) => {
    if (performance.now() >= deadline) return false;
    const leaf = applyMove(board, index, width, height, ENEMY_LIVE, OUR_LIVE, territory, redCode).board;
    return materialScore(leaf) >= minimum;
  });
}

function adjacentTo(board, index, width, ...codes) {
  const x = index % width;
  return NEIGHBORS_8.some(([dx, dy]) => x + dx >= 0 && x + dx < width
    && codes.includes(board[index + dy * width + dx]));
}

// Для каждого первого ответа нужен хотя бы один способ удержать счёт до конца горизонта.
function holdsAfterBlock(board, width, height, redCode, minimum, deadline, replies) {
  const territory = enclosed(board, width, height, OUR_LIVE);
  // An isolated border stone cannot die or complete a wall. It gives us a
  // legal waiting move in replies with no immediate capture on the board.
  const waiting = [];
  for (let i = 0; i < board.length && waiting.length < 2; i++) {
    const x = i % width;
    if (board[i] !== EMPTY || (i >= width && i < board.length - width && x !== 0 && x !== width - 1)) continue;
    if (!adjacentTo(board, i, width, OUR_LIVE, OUR_DEAD)) waiting.push(i);
  }
  for (let index = 0; index < board.length; index++) {
    if (board[index] !== EMPTY) continue;
    if (performance.now() >= deadline) return false;
    const reply = replies?.[index] ?? applyMove(board, index, width, height, ENEMY_LIVE, OUR_LIVE, territory, redCode).board;
    const ours = enclosed(reply, width, height, OUR_LIVE);
    const dangers = captureMoves(reply, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode);
    if (!dangers.length && materialScore(reply) >= minimum && waiting.some(i => reply[i] === EMPTY)) continue;
    const enemy = enclosed(reply, width, height, ENEMY_LIVE);
    const attacks = captureMoves(reply, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode);
    const answers = new Set([...attacks, ...dangers].map(move => move.index));
    const quiet = findFreeIndex(reply, width, height, ours, enemy);
    if (quiet >= 0) answers.add(quiet);
    const holds = [...answers].some(answer => {
      if (performance.now() >= deadline) return false;
      const after = applyMove(reply, answer, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode).board;
      return holdsAgainstCaptures(after, width, height, redCode, minimum, deadline);
    });
    if (!holds) return false;
  }
  return performance.now() < deadline;
}

// A single closure can force a block which in turn gives the attacker a fork.
// Check the direct block and every alternative defense on the actual board.
function forcesCaptureAfterBlock(prepared, finish, attacker, width, height, redCode, simulate, deadline, minimumGain) {
  const defender = 3 - attacker;
  const sign = attacker === OUR_LIVE ? 1 : -1;
  const initial = materialScore(prepared);
  const blocked = simulate(prepared, finish, defender);
  const bx = finish % width;
  const by = Math.floor(finish / width);
  let forkFound = false;
  for (let y = Math.max(0, by - 2); !forkFound && y <= Math.min(height - 1, by + 2); y++) {
    for (let x = Math.max(0, bx - 2); x <= Math.min(width - 1, bx + 2); x++) {
      if (performance.now() >= deadline) return false;
      const index = coordIndex(x, y, width);
      if (blocked[index] !== EMPTY || !adjacentTo(blocked, index, width, attacker)) continue;
      const next = simulate(blocked, index, attacker);
      const zone = enclosed(next, width, height, defender);
      const ends = captureMoves(next, width, height, attacker, defender, zone, redCode);
      if (ends.length < 2) continue;
      const requiredGain = Math.max(1, minimumGain - sign * (materialScore(next) - initial));
      const gain = proveForkGain(next, attacker, ends.slice(0, 4).map(m => m.index), simulate, deadline, requiredGain);
      if (gain !== null && gain >= requiredGain) {
        forkFound = true;
        break;
      }
    }
  }
  if (!forkFound) return false;
  for (let reply = 0; reply < prepared.length; reply++) {
    if (reply === finish || prepared[reply] !== EMPTY) continue;
    if (performance.now() >= deadline) return false;
    const defended = simulate(prepared, reply, defender);
    const closed = simulate(defended, finish, attacker);
    if (sign * (materialScore(closed) - initial) < minimumGain) return false;
  }
  return performance.now() < deadline;
}

export { rankMoves, holdsAfterBlock, forcesCaptureAfterBlock };

function countLive(board, code) { return board.reduce((n, c) => n + (c === code), 0); }

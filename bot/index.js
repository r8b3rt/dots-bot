import { doubleFrontAttack } from './double-front-v6.js';
/**
 * Dots Bot v0.5.0 — поиск с приоритетом защиты от немедленного захвата.
 *
 * Что делает алгоритм:
 *  - использует правила связности из спецификации: точки соединяются по 8
 *    направлениям, пустые области проверяются flood fill по 4 направлениям;
 *  - моделирует немедленный захват и мгновенную гибель точки внутри территории
 *    противника;
 *  - выбирает кандидатов не только рядом с последним ходом, а по всему фронтиру;
 *  - оценивает ходы по захватам, связности групп, изоляции и контролю фронтира;
 *  - для каждого нашего хода ищет сильнейшие ответы соперника и оценивает
 *    худший из них (2 полухода, выборочно до 4 в тактике);
 *  - ограничивает время поиска, оставляя запас до лимита API.
 *
 * Симуляция на конечном поле пересчитывает окружения и оживление точек.
 * На безграничном поле используется разреженный позиционный выбор без minimax.
 */

import { requestBudget, responseLimit } from './time-budget.js';
import { analyzePosition } from './position-analysis.js';
import { proveForkGain, unavoidableForkLoss } from './fork-defense.js';
import { solveEndgame } from './endgame.js';
import { fieldProfile } from './field-profile.js';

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

// Экспериментальные изменения выбора хода требуют отдельной абляции.
export const TACTICS = {
  frontierAnalysis: false,
  forkDefense: false,
  forcingAttack: false,
  exactEndgame: true,
  profile: undefined,
};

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
function captureTopology(board, width, height, wall, target, enemyTerritory) {
  const size = board.length;
  const seen = new Int32Array(size);
  const low = new Int32Array(size);
  const targets = new Int32Array(size);
  const captures = new Int32Array(size);
  const stack = new Int32Array(size);
  const direction = new Uint8Array(size);
  const isBorder = (i) => i < width || i >= size - width
    || i % width === 0 || i % width === width - 1;
  let clock = 1;

  function enter(i) {
    seen[i] = ++clock;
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

// Project only straight one-cell gaps. A virtual wall changes the search
// heuristic, never the live board or the official capture count.
function projectedPressure(board, width, height, wall, victim) {
  const projected = board.slice();
  for (let y = 1; y + 1 < height; y++) {
    for (let x = 1; x + 1 < width; x++) {
      const i = y * width + x;
      if (board[i] !== EMPTY) continue;
      if ((board[i - 1] === wall && board[i + 1] === wall)
          || (board[i - width] === wall && board[i + width] === wall)
          || (board[i - width - 1] === wall && board[i + width + 1] === wall)
          || (board[i - width + 1] === wall && board[i + width - 1] === wall)) projected[i] = wall;
    }
  }
  const inside = enclosed(projected, width, height, wall);
  let value = 0;
  for (let i = 0; i < board.length; i++) {
    if (inside[i]) value += board[i] === victim ? 100 : board[i] === EMPTY ? 4 : 0;
  }
  return value;
}

/**
 * Статическая оценка позиции с точки зрения OUR_LIVE.
 * Это не официальный счёт: он нужен только для сравнения веток поиска.
 */
function evaluatePosition(board, width, height, valueReserves) {
  const counts = [0, 0, 0, 0, 0];
  for (let i = 0; i < board.length; i += 1) counts[board[i]] += 1;
  const [, ownLive, enemyLive, ownDead, enemyDead] = counts;

  const ownGroups = buildGroups(board, width, height, OUR_LIVE);
  const enemyGroups = buildGroups(board, width, height, ENEMY_LIVE);

  function groupValue(groupSizes) {
    let value = 0;
    for (let id = 1; id < groupSizes.length; id += 1) {
      const size = groupSizes[id];
      if (size === 1) value -= WEIGHTS.singleton;
      else value += Math.sqrt(size) + Math.min(size, 8) * WEIGHTS.groupSize;
    }
    return value;
  }

  const pressure = board.length >= 100 && board.length <= 2500
    ? projectedPressure(board, width, height, OUR_LIVE, ENEMY_LIVE)
      - projectedPressure(board, width, height, ENEMY_LIVE, OUR_LIVE)
    : 0;
  let ownFrontier = 0;
  let enemyFrontier = 0;
  const ownZone = valueReserves && enclosed(board, width, height, OUR_LIVE);
  const enemyZone = valueReserves && enclosed(board, width, height, ENEMY_LIVE);
  let reserveBalance = 0;
  for (let index = 0; index < board.length; index += 1) {
    const x = index % width;
    const y = Math.floor(index / width);
    if (board[index] !== EMPTY) continue;
    if (valueReserves) reserveBalance += ownZone[index] - enemyZone[index];
    let nearOwn = false;
    let nearEnemy = false;
    for (const [dx, dy] of NEIGHBORS_8) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const value = board[coordIndex(nx, ny, width)];
      if (value === OUR_LIVE) nearOwn = true;
      else if (value === ENEMY_LIVE) nearEnemy = true;
      if (nearOwn && nearEnemy) break;
    }
    if (nearOwn) ownFrontier += 1;
    if (nearEnemy) enemyFrontier += 1;
  }

  return enemyDead * WEIGHTS.captured - ownDead * WEIGHTS.lost
    + pressure + reserveBalance * WEIGHTS.enclosedReserve + (ownLive - enemyLive) * WEIGHTS.live
    + (groupValue(ownGroups.sizes) - groupValue(enemyGroups.sizes))
      * WEIGHTS.connectivity
    + (ownFrontier - enemyFrontier) * WEIGHTS.frontier;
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

function threats(board, width, height, redCode) {
  const ours = enclosed(board, width, height, OUR_LIVE);
  const enemy = enclosed(board, width, height, ENEMY_LIVE);
  return {
    ours, enemy,
    attacks: captureMoves(board, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode),
    dangers: captureMoves(board, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode),
  };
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

function findQuietFork(board, width, height, redCode, { ours, enemy, attacks: immediate }, deadline, early, urgentOnly = false) {
  const minimumLoss = early && !immediate.length ? 2 : 6;
  const initial = materialScore(board);
  const simulate = (position, index, color) =>
    applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board;
  const attacks = [];
  const defenses = [];
  const forcing = [];
  const prepared = board.slice();
  const colors = urgentOnly || immediate.length ? [ENEMY_LIVE] : [ENEMY_LIVE, OUR_LIVE];
  for (let index = 0; index < board.length; index++) {
    if (board[index] !== EMPTY || ours[index] || enemy[index]) continue;
    if (performance.now() >= deadline) break;
    // Only simulate preparations this way for a side without a current capture.
    for (const color of colors) {
      if ((early || urgentOnly) && !adjacentTo(board, index, width, color)) continue;
      prepared[index] = color;
      const defendingZone = color === ENEMY_LIVE ? ours : enemy;
      const closures = captureMoves(prepared, width, height, color, 3 - color, defendingZone, redCode);
      if (urgentOnly && (closures[0]?.count ?? 0) < LONG_WALL_MIN_LOSS) continue;
      if ((closures[1]?.count ?? 0) >= (urgentOnly ? LONG_WALL_MIN_LOSS : minimumLoss)) {
        const candidates = color === ENEMY_LIVE ? defenses : attacks;
        candidates.push({ index, closures });
      } else if (!immediate.length && closures.length === 1 && closures[0].count >= 4) {
        forcing.push({ index, color, finish: closures[0].index, count: closures[0].count });
      }
    }
    prepared[index] = EMPTY;
  }
  const strongestFirst = (a, b) => b.closures[1].count - a.closures[1].count;
  for (const { index, closures } of attacks.sort(strongestFirst)) {
    if (performance.now() >= deadline) break;
    prepared[index] = OUR_LIVE;
    const gain = proveForkGain(prepared, OUR_LIVE, closures.slice(0, 4).map(move => move.index), simulate, deadline);
    prepared[index] = EMPTY;
    if (gain !== null && gain >= minimumLoss) return index;
  }
  for (const { index, closures } of defenses.sort(strongestFirst)) {
    if (performance.now() >= deadline) break;
    prepared[index] = ENEMY_LIVE;
    const loss = unavoidableForkLoss(prepared, closures.slice(0, 4).map(move => move.index), simulate, deadline);
    prepared[index] = EMPTY;
    if (loss === null || loss < minimumLoss) continue;
    // Override a small capture only if this specific fork still wins material
    // after every available capture, including any revived stones.
    if (!immediate.every(move => {
      const taken = simulate(board, move.index, OUR_LIVE);
      if (taken[index] !== EMPTY || performance.now() >= deadline) return false;
      const setup = simulate(taken, index, ENEMY_LIVE);
      const ends = closures.map(m => m.index).filter(i => setup[i] === EMPTY);
      const damage = unavoidableForkLoss(setup, ends, simulate, deadline);
      return damage !== null && materialScore(setup) - damage <= initial - 2;
    })) continue;
    const blocked = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode).board;
    // A single exposed stone is an acceptable price for preventing a large early fork.
    if (holdsAfterBlock(blocked, width, height, redCode, initial - Number(early && !immediate.length), deadline)) return index;
  }
  for (const { index, color, finish } of forcing.sort((a, b) => b.count - a.count)) {
    if (performance.now() >= deadline) break;
    const setup = simulate(board, index, color);
    const minimumGain = urgentOnly ? LONG_WALL_MIN_LOSS : 4;
    if (!forcesCaptureAfterBlock(setup, finish, color, width, height, redCode, simulate, deadline, minimumGain)) continue;
    if (color === OUR_LIVE) return index;
    for (const defense of [index, finish]) {
      if (performance.now() >= deadline) break;
      const blocked = simulate(board, defense, OUR_LIVE);
      if (holdsAfterBlock(blocked, width, height, redCode, initial - 1, deadline)) return defense;
    }
  }
  // A large group can be trapped behind successive single gaps without an
  // immediate fork. Close one of the two remaining gaps while both are open.
  const minimumTwoGapLoss = 16;
  for (const { index, color, finish, count } of forcing) {
    if (performance.now() >= deadline) break;
    if (color !== ENEMY_LIVE || count < minimumTwoGapLoss) continue;
    const setup = simulate(board, index, ENEMY_LIVE);
    if (materialScore(simulate(setup, finish, ENEMY_LIVE)) > initial - minimumTwoGapLoss) continue;
    for (const defense of [index, finish]) {
      if (performance.now() >= deadline) break;
      const blocked = simulate(board, defense, OUR_LIVE);
      if (holdsAgainstCaptures(blocked, width, height, redCode, initial, deadline)
        && holdsAfterBlock(blocked, width, height, redCode, initial, deadline)) return defense;
    }
  }
  return -1;
}

const LONG_WALL_MIN_LOSS = 8;

// A direct block can add another stone to a ladder. Compare both lines over
// the same horizon: their setup, our answer and their final closure.
function limitLadderLoss(board, width, height, redCode, zones, deadline) {
  const danger = zones.dangers[0];
  const simulate = (position, index, color) =>
    applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board;
  const blocked = simulate(board, danger.index, OUR_LIVE);
  const ours = enclosed(blocked, width, height, OUR_LIVE);
  if (captureMoves(blocked, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode).length) return -1;
  const initial = materialScore(board);
  const bx = danger.index % width;
  const by = Math.floor(danger.index / width);
  // A one-stone threat can distract from a different group in the endgame.
  const radius = danger.count === 1 ? Math.max(width, height) : 2;
  // The tighter ladder check is validated on the standard 20×20 board.
  const extraLoss = width === 20 && height === 20 ? 1 : 2;
  const minimumFork = danger.count === 1 ? LONG_WALL_MIN_LOSS : danger.count + extraLoss;
  for (let y = Math.max(0, by - radius); y <= Math.min(height - 1, by + radius); y++) {
    for (let x = Math.max(0, bx - radius); x <= Math.min(width - 1, bx + radius); x++) {
      if (performance.now() >= deadline) return -1;
      const setup = coordIndex(x, y, width);
      if (blocked[setup] !== EMPTY || ours[setup] || !adjacentTo(blocked, setup, width, ENEMY_LIVE)) continue;
      const prepared = simulate(blocked, setup, ENEMY_LIVE);
      const closures = captureMoves(prepared, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode);
      if ((closures[1]?.count ?? 0) < minimumFork) continue;
      const ends = closures.slice(0, 4).map(move => move.index);
      const damage = unavoidableForkLoss(prepared, ends, simulate, deadline);
      if (damage === null) return -1;
      const ceiling = materialScore(prepared) - damage;
      if (ceiling > initial - minimumFork) continue;
      const defenses = new Set([setup, ...ends]);
      // A neighbouring move can cut the fork's support while preserving the
      // original block. Give lines with no material loss the first check.
      for (const [dx, dy] of NEIGHBORS_8) {
        const x = bx + dx;
        const y = by + dy;
        if (x >= 0 && x < width && y >= 0 && y < height) defenses.add(coordIndex(x, y, width));
      }
      for (const index of defenses) {
        if (performance.now() >= deadline) return -1;
        if (index === danger.index || board[index] !== EMPTY || zones.enemy[index]) continue;
        const defended = simulate(board, index, OUR_LIVE);
        if (!holdsAgainstCaptures(defended, width, height, redCode, initial, deadline)) continue;
        if (holdsAfterBlock(defended, width, height, redCode, initial - 1, deadline)) return index;
      }
      for (const index of [setup, ...ends]) {
        if (performance.now() >= deadline) return -1;
        if (board[index] !== EMPTY) continue;
        const defended = simulate(board, index, OUR_LIVE);
        // Keep a large group alive when the only proven advantage is a
        // marginal improvement one turn later. The opponent gets to take
        // the immediate sacrifice before having to complete their ladder.
        const marginal = initial - ceiling < danger.count + Math.ceil(danger.count / 4);
        if (danger.count >= LONG_WALL_MIN_LOSS && marginal
          && !holdsAgainstCaptures(defended, width, height, redCode, initial - LONG_WALL_MIN_LOSS + 1, deadline)) continue;
        if (holdsAfterBlock(defended, width, height, redCode, initial - danger.count, deadline)) return index;
      }
    }
  }
  return -1;
}

// Check what a small direct block leaves exposed elsewhere on the board.
function defendAfterSmallThreat(board, width, height, redCode, zones, deadline) {
  const { index: direct, count } = zones.dangers[0];
  const simulate = (position, index, color) =>
    applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board;
  const blocked = simulate(board, direct, OUR_LIVE);
  const ours = enclosed(blocked, width, height, OUR_LIVE);
  if (captureMoves(blocked, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode).length) return -1;

  const minimumGain = 6;
  const preparations = [];
  for (let index = 0; index < board.length; index++) {
    if (performance.now() >= deadline) return -1;
    if (blocked[index] !== EMPTY || ours[index] || !adjacentTo(blocked, index, width, ENEMY_LIVE)) continue;
    blocked[index] = ENEMY_LIVE;
    const closures = captureMoves(blocked, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode);
    blocked[index] = EMPTY;
    if ((closures[0]?.count ?? 0) >= minimumGain && (closures[1]?.count ?? 0) < minimumGain) {
      preparations.push({ index, finish: closures[0] });
    }
  }
  for (const { index, finish } of preparations.sort((a, b) => b.finish.count - a.finish.count)) {
    if (performance.now() >= deadline) break;
    const prepared = simulate(blocked, index, ENEMY_LIVE);
    if (!forcesCaptureAfterBlock(prepared, finish.index, ENEMY_LIVE, width, height, redCode,
      simulate, deadline, minimumGain)) continue;
    const candidates = new Set([index, finish.index]);
    for (const gap of [index, finish.index]) {
      for (const [dx, dy] of NEIGHBORS_8) {
        const x = gap % width + dx;
        const y = Math.floor(gap / width) + dy;
        if (x >= 0 && x < width && y >= 0 && y < height) candidates.add(coordIndex(x, y, width));
      }
    }
    // Prefer a move close to all threatened gaps to blocking just one line.
    const gaps = [...new Set(preparations.flatMap(p => [p.index, p.finish.index]))];
    const distance = (i, j) => Math.abs(i % width - j % width)
      + Math.abs(Math.floor(i / width) - Math.floor(j / width));
    const cost = i => gaps.reduce((sum, gap) => sum + distance(i, gap), 0);
    const floor = materialScore(board) - count;
    for (const defense of [...candidates].sort((a, b) => cost(a) - cost(b))) {
      if (performance.now() >= deadline) break;
      if (board[defense] !== EMPTY || zones.enemy[defense]) continue;
      const alternative = simulate(board, defense, OUR_LIVE);
      if (!holdsAgainstCaptures(alternative, width, height, redCode, floor, deadline)) continue;
      const repeats = preparations.some(({ index: setup, finish: closure }) => {
        if (performance.now() >= deadline) return true;
        if (alternative[setup] !== EMPTY || alternative[closure.index] !== EMPTY) return false;
        const next = simulate(alternative, setup, ENEMY_LIVE);
        const closed = simulate(next, closure.index, ENEMY_LIVE);
        return materialScore(alternative) - materialScore(closed) >= minimumGain
          && forcesCaptureAfterBlock(next, closure.index, ENEMY_LIVE, width, height, redCode,
            simulate, deadline, minimumGain);
      });
      if (!repeats && holdsAfterBlock(alternative, width, height, redCode, floor, deadline)) return defense;
    }
  }
  return -1;
}

// Check that all four ways of finishing the wall actually kill the same stones.
function sharedWallLoss(prepared, nearEnds, farEnds, width, height, ours, redCode) {
  const victims = prepared.map(cell => Number(cell === OUR_LIVE));
  for (const near of nearEnds) {
    const extended = applyMove(prepared, near, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode).board;
    for (const far of farEnds) {
      const leaf = applyMove(extended, far, width, height, ENEMY_LIVE, OUR_LIVE, undefined, redCode).board;
      for (let i = 0; i < victims.length; i++) {
        if (leaf[i] !== OUR_DEAD) victims[i] = 0;
      }
    }
  }
  return countLive(victims, 1);
}

// A long wall can still have two gaps. At the active end the opponent extends
// the wall, then either of two local stones makes either distant closure work.
function* longWallClosures(board, width, height, redCode, { ours, enemy }, lastIndex, deadline) {
  const distance = (i, j) => Math.max(Math.abs(i % width - j % width),
    Math.abs(Math.floor(i / width) - Math.floor(j / width)));
  const prepared = board.slice();
  for (let start = 0; start < board.length; start++) {
    if (performance.now() >= deadline) return;
    if (board[start] || ours[start] || enemy[start] || distance(start, lastIndex) > 2
      || !adjacentTo(board, start, width, ENEMY_LIVE)) continue;
    prepared[start] = ENEMY_LIVE;
    // The caller already ruled out immediate captures. Restrict the second
    // extension to quiet moves as well, so the original territory mask is valid.
    if (!captureMoves(prepared, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode).length) {
      const alternatives = [];
      for (const [dx, dy] of NEIGHBORS_8) {
        if (performance.now() >= deadline) return;
        const x = start % width + dx;
        const near = start + dy * width + dx;
        if (x < 0 || x >= width || prepared[near] !== EMPTY || ours[near] || enemy[near]) continue;
        prepared[near] = ENEMY_LIVE;
        const farEnds = captureMoves(prepared, width, height, ENEMY_LIVE, OUR_LIVE, ours, redCode)
          .filter(m => m.count >= LONG_WALL_MIN_LOSS && distance(start, m.index) > 2).map(m => m.index);
        prepared[near] = EMPTY;
        if (farEnds.length < 2) continue;
        for (const previous of alternatives) {
          const shared = farEnds.filter(i => previous.farEnds.includes(i));
          if (shared.length !== 2) continue;
          const nearEnds = [previous.near, near];
          if (sharedWallLoss(prepared, nearEnds, shared, width, height, ours, redCode) >= LONG_WALL_MIN_LOSS) {
            yield { nearEnds, farEnds: shared };
          }
        }
        alternatives.push({ near, farEnds });
      }
    }
    prepared[start] = EMPTY;
  }
}

function preventLongWall(board, width, height, redCode, zones, last, deadline) {
  if (!last || performance.now() >= deadline) return -1;
  if (!buildGroups(board, width, height, OUR_LIVE).sizes.some(size => size >= LONG_WALL_MIN_LOSS)) return -1;
  const lastIndex = coordIndex(last[0], last[1], width);
  let blocks;
  for (const { farEnds } of longWallClosures(board, width, height, redCode, zones, lastIndex, deadline)) {
    blocks = blocks ? blocks.filter(i => farEnds.includes(i)) : farEnds;
    if (!blocks.length) return -1;
  }
  if (!blocks) {
    blocks = [];
    // Interrupt the extension that would give all three gaps interchangeable
    // closures. Keep time for checking the block and the ordinary search.
    const scanDeadline = Math.min(deadline, performance.now() + 40);
    const next = board.slice();
    for (let index = 0; index < board.length && performance.now() < scanDeadline; index++) {
      if (board[index] || zones.ours[index] || zones.enemy[index]
        || Math.abs(index % width - last[0]) > 4 || Math.abs(Math.floor(index / width) - last[1]) > 4
        || !adjacentTo(board, index, width, ENEMY_LIVE)) continue;
      next[index] = ENEMY_LIVE;
      if (!captureMoves(next, width, height, ENEMY_LIVE, OUR_LIVE, zones.ours, redCode).length) {
        const pairs = new Set();
        for (const { nearEnds, farEnds } of longWallClosures(next, width, height, redCode, zones, index, scanDeadline)) {
          // Each start yields each pair of local ends only once. A repeated
          // pair of gaps therefore has two interchangeable starts as well.
          const key = [...nearEnds.sort((a, b) => a - b), ...farEnds.sort((a, b) => a - b)].join(',');
          if (pairs.has(key)) {
            blocks.push(index);
            break;
          }
          pairs.add(key);
        }
      }
      next[index] = EMPTY;
    }
  }
  const initial = materialScore(board);
  for (const index of blocks) {
    if (performance.now() >= deadline) break;
    const blocked = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, zones.enemy, redCode).board;
    if (holdsAgainstCaptures(blocked, width, height, redCode, initial, deadline)
      && holdsAfterBlock(blocked, width, height, redCode, initial - 1, deadline)) return index;
  }
  return -1;
}

// Достаточно одного ответа соперника, удерживающего потолок размена.
function keepsTradeAtFloor(board, width, height, redCode, floor, deadline) {
  const enemyZone = enclosed(board, width, height, ENEMY_LIVE);
  for (let index = 0; index < board.length; index++) {
    if (board[index] !== EMPTY) continue;
    if (performance.now() >= deadline) return false;
    const after = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, enemyZone, redCode).board;
    if (materialScore(after) > floor) return false;
    if (!after.includes(EMPTY)) continue;
    const ownZone = enclosed(after, width, height, OUR_LIVE);
    const reply = after.findIndex((cell, at) => cell === EMPTY && !ownZone[at]);
    if (reply < 0) return false;
    const leaf = applyMove(after, reply, width, height, ENEMY_LIVE, OUR_LIVE, ownZone, redCode).board;
    if (materialScore(leaf) > floor) return false;
  }
  return performance.now() < deadline;
}

// Проверяем блок перед разменом: после любого ответа должен остаться
// захват, чей результат выдерживает ещё один ответ соперника.
function provesBetterDelayedCapture(board, width, height, redCode, floor, deadline) {
  const enemyZone = enclosed(board, width, height, ENEMY_LIVE);
  const closures = captureMoves(board, width, height, OUR_LIVE, ENEMY_LIVE, enemyZone, redCode).slice(0, 4);
  if (closures.length < 2) return false;

  const ownZone = enclosed(board, width, height, OUR_LIVE);
  for (let index = 0; index < board.length; index++) {
    if (board[index] !== EMPTY) continue;
    if (performance.now() >= deadline) return false;
    const reply = applyMove(board, index, width, height, ENEMY_LIVE, OUR_LIVE, ownZone, redCode).board;
    const replyZone = enclosed(reply, width, height, ENEMY_LIVE);
    const survives = closures.some(({ index: closure }) => {
      if (reply[closure] !== EMPTY || performance.now() >= deadline) return false;
      const after = applyMove(reply, closure, width, height, OUR_LIVE, ENEMY_LIVE, replyZone, redCode).board;
      return holdsAgainstCaptures(after, width, height, redCode, floor + 1, deadline);
    });
    if (!survives) return false;
  }
  return performance.now() < deadline;
}

// На третьем полуходе пробуем захваты и прямые блоки, на четвёртом —
// сильнейший оставшийся захват соперника. Это выборочная, не полная глубина.
function tacticalLeaf(board, width, height, deadline, staticScore, redCode, valueReserves) {
  if (performance.now() >= deadline) return null;
  const { enemy, attacks, dangers } = threats(board, width, height, redCode);
  if (attacks.length === 0 && dangers.length === 0) return staticScore;

  const indices = new Set([...attacks, ...dangers].map(({ index }) => index));
  const fallback = findFreeIndex(board, width, height, undefined, enemy);
  if (fallback >= 0) indices.add(fallback);
  let best = -Infinity;
  for (const index of indices) {
    if (performance.now() >= deadline) return null;
    const next = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode).board;
    const ownTerritory = enclosed(next, width, height, OUR_LIVE);
    const counters = captureMoves(next, width, height, ENEMY_LIVE, OUR_LIVE, ownTerritory, redCode);
    let floor = evaluatePosition(next, width, height, valueReserves);
    for (const { index: counter } of counters.slice(0, 3)) {
      if (performance.now() >= deadline) return null;
      const { board: leaf } = applyMove(next, counter, width, height, ENEMY_LIVE, OUR_LIVE, ownTerritory, redCode);
      floor = Math.min(floor, evaluatePosition(leaf, width, height, valueReserves));
    }
    best = Math.max(best, floor);
  }
  return performance.now() >= deadline ? null : best;
}

// Use only empty, exclusive space retained after an actual opposing reply.
function reserveMargin(board, width, height) {
  const ours = enclosed(board, width, height, OUR_LIVE);
  const theirs = enclosed(board, width, height, ENEMY_LIVE);
  let balance = 0;
  for (let i = 0; i < board.length; i++) {
    if (board[i] === EMPTY) balance += ours[i] - theirs[i];
  }
  return balance;
}

function stableReserveMove(board, width, height, redCode, zones, current, deadline, minimumReserveGain = 2) {
  const { ours, enemy } = zones;
  const plans = [
    ...captureMoves(board, width, height, OUR_LIVE, EMPTY, enemy, redCode).slice(0, 3),
    ...captureMoves(board, width, height, ENEMY_LIVE, EMPTY, ours, redCode).slice(0, 3),
  ];
  if (!plans.some(({ index }) => index !== current)) return current;

  function floor(index) {
    const next = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode);
    if (!next || next.selfCaptured) return null;
    const ourZone = enclosed(next.board, width, height, OUR_LIVE);
    let material = materialScore(next.board);
    let reserve = reserveMargin(next.board, width, height);
    const replies = new Array(board.length);
    for (let reply = 0; reply < board.length; reply++) {
      if (next.board[reply] !== EMPTY) continue;
      if (performance.now() >= deadline) return null;
      const { board: leaf } = applyMove(next.board, reply, width, height, ENEMY_LIVE, OUR_LIVE, ourZone, redCode);
      replies[reply] = leaf;
      material = Math.min(material, materialScore(leaf));
      reserve = Math.min(reserve, reserveMargin(leaf, width, height));
    }
    return { material, reserve, board: next.board, replies };
  }

  const baseline = floor(current);
  if (!baseline) return current;
  let best = current;
  let held = baseline.reserve;
  for (const index of new Set(plans.map(plan => plan.index))) {
    if (index === current || ours[index] || enemy[index]) continue;
    if (performance.now() >= deadline) break;
    const candidate = floor(index);
    if (candidate && candidate.material >= baseline.material && candidate.reserve > held
      && candidate.reserve >= baseline.reserve + minimumReserveGain) {
      if (!holdsAfterBlock(candidate.board, width, height, redCode, baseline.material, deadline, candidate.replies)) continue;
      best = index;
      held = candidate.reserve;
    }
  }
  return best;
}

function chooseInfiniteMove(request, deadline) {
  const occupied = new Map();
  const key = (x, y) => `${x},${y}`;
  const makeTerritory = () => ({ rows: new Map(), columns: new Map(), known: new Map() });
  const territories = { red: makeTerritory(), blue: makeTerritory() };
  function extend(bounds, line, coordinate) {
    const range = bounds.get(line);
    if (range) {
      range[0] = Math.min(range[0], coordinate);
      range[1] = Math.max(range[1], coordinate);
    } else bounds.set(line, [coordinate, coordinate]);
  }
  let top = Infinity;
  let left = Infinity;
  for (const color of ['red', 'blue']) {
    const dead = new Set((request.dead?.[color] ?? []).map(([x, y]) => key(x, y)));
    const { rows, columns } = territories[color];
    for (const [x, y] of request.points[color]) {
      const k = key(x, y);
      occupied.set(k, dead.has(k) ? null : color);
      if (!dead.has(k)) {
        extend(rows, y, x);
        extend(columns, x, y);
      }
      if (y < top || (y === top && x < left)) {
        top = y;
        left = x;
      }
    }
  }
  if (occupied.size === 0) return { x: 0, y: 0 };

  function isEnclosed(x, y, color) {
    const { rows, columns, known } = territories[color];
    // Если в каком-либо из четырёх направлений нет стены, есть прямой
    // выход наружу. Не строим прямоугольник между удалёнными группами точек.
    const hasExit = (px, py) => {
      const row = rows.get(py);
      const col = columns.get(px);
      return !row || px < row[0] || px > row[1] || !col || py < col[0] || py > col[1];
    };
    if (hasExit(x, y)) return false;
    const start = key(x, y);
    if (known.has(start)) return known.get(start);
    const visited = new Set([start]);
    const queue = [[x, y]];
    let enclosed = true;
    for (let head = 0; head < queue.length; head++) {
      if (performance.now() >= deadline) return null;
      const [px, py] = queue[head];
      for (const [nx, ny] of [[px - 1, py], [px + 1, py], [px, py - 1], [px, py + 1]]) {
        const k = key(nx, ny);
        if (visited.has(k) || occupied.get(k) === color) continue;
        if (known.get(k) === false || hasExit(nx, ny)) {
          enclosed = false;
          break;
        }
        // Закрытая область из кеша не может дать выхода.
        if (known.get(k) === true) continue;
        visited.add(k);
        queue.push([nx, ny]);
      }
      if (!enclosed) break;
    }
    for (const k of visited) known.set(k, enclosed);
    return enclosed;
  }

  // Из любой свободной клетки верхней занятой строки можно уйти вверх.
  // Этот ход безопасен, даже когда бюджет поиска уже исчерпан.
  let fallbackX = left - 1;
  if (!Number.isSafeInteger(fallbackX)) {
    fallbackX = left + 1;
    while (occupied.has(key(fallbackX, top))) fallbackX++;
  }
  const seen = new Set();
  const opponent = request.you === 'red' ? 'blue' : 'red';
  let best = { x: fallbackX, y: top };
  let bestScore = -Infinity;
  for (const point of occupied.keys()) {
    if (performance.now() >= deadline) return best;
    const [x, y] = point.split(',').map(Number);
    for (const [dx, dy] of NEIGHBORS_8) {
      const nx = x + dx;
      const ny = y + dy;
      const candidate = key(nx, ny);
      if (!Number.isSafeInteger(nx) || !Number.isSafeInteger(ny)
          || occupied.has(candidate) || seen.has(candidate)) continue;
      if (performance.now() >= deadline) return best;
      seen.add(candidate);
      const inEnemy = isEnclosed(nx, ny, opponent);
      if (inEnemy === null) return best;
      if (inEnemy) continue;
      const inOwn = isEnclosed(nx, ny, request.you);
      if (inOwn === null) return best;
      if (inOwn) continue;
      let score = 0;
      for (const [ax, ay] of NEIGHBORS_8) {
        const color = occupied.get(key(nx + ax, ny + ay));
        if (color) score += color === request.you ? WEIGHTS.ownAdjacent : WEIGHTS.enemyAdjacent;
      }
      if (score > bestScore) {
        best = { x: nx, y: ny };
        bestScore = score;
      }
    }
  }
  return best;
}

export function chooseHeuristicMove(request, { advice, checkpoint, verified } = {}) {
  const started = performance.now();
  const limit = responseLimit();
  const requestedTimeout = requestBudget(request, limit);
  const remainingCells = request.field.infinite ? 0 : request.field.width * request.field.height
    - request.points.red.length - request.points.blue.length;
  const expectedTurns = Math.ceil(remainingCells / 2);
  const clockBudget = Number.isFinite(request.timeLeftMs)
    ? Math.max(0, request.timeLeftMs / Math.max(CONFIG.gameClockDivisor, expectedTurns)
      - (expectedTurns > CONFIG.gameClockDivisor ? 50 : 0))
    : Infinity;
  const thinkBudget = Math.max(0, Math.min(
    limit * CONFIG.maxThinkFraction,
    requestedTimeout * CONFIG.thinkFraction,
    clockBudget,
  ));
  const deadline = started + thinkBudget;
  if (fieldProfile(request.field) === 'infinite') return chooseInfiniteMove(request, deadline);

  const { board, width, height } = buildBoard(request);
  const freeCount = board.length - request.points.red.length - request.points.blue.length;
  const profile = fieldProfile(request.field, freeCount, TACTICS.profile);
  const redCode = request.you === 'red' ? OUR_LIVE : ENEMY_LIVE;
  const moveAt = (index) => index < 0 ? null : { x: index % width, y: Math.floor(index / width) };
  const verifiedMove = index => {
    const move = moveAt(index);
    verified?.(move);
    return move;
  };
  const legal = findFreeIndex(board, width, height);
  if (legal < 0 || request.points.red.length + request.points.blue.length === 0
      || (freeCount <= 1 && board.indexOf(EMPTY) === board.lastIndexOf(EMPTY))) {
    return moveAt(legal);
  }

  if (performance.now() >= deadline) {
    const ours = enclosed(board, width, height, OUR_LIVE);
    const enemy = enclosed(board, width, height, ENEMY_LIVE);
    return moveAt(findFreeIndex(board, width, height, ours, enemy));
  }

  if (TACTICS.exactEndgame && freeCount <= 7 && board.length <= 400) {
    try {
      const endgameDeadline = Math.min(deadline, performance.now() + thinkBudget * 0.5);
      const endgame = solveEndgame(board, (position, index, color) =>
        applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board,
      endgameDeadline);
      if (endgame?.solved) return verifiedMove(endgame.move);
    } catch {
      // При недоказанном результате остаётся обычный поиск.
    }
  }

  const rootThreats = threats(board, width, height, redCode);
  const { ours, enemy, attacks, dangers } = rootThreats;
  const safe = findFreeIndex(board, width, height, ours, enemy);
  const blocks = dangers.filter(({ index }) => !enemy[index]);
  if (!attacks.length && dangers.length === 1 && blocks.length && (blocks[0].count >= 2 || freeCount <= 100) && board.length >= 100
    && board.length <= 400 && freeCount > 7 && thinkBudget >= 150) {
    const ladderDeadline = Math.min(deadline, performance.now() + Math.min(140, thinkBudget * 0.3));
    const defense = limitLadderLoss(board, width, height, redCode, rootThreats, ladderDeadline);
    if (defense >= 0) return verifiedMove(defense);
  }
  if (!attacks.length && dangers.length === 1 && blocks[0]?.count === 1
    && board.length >= 100 && board.length <= 400 && freeCount > 7 && thinkBudget >= 150) {
    const defenseDeadline = Math.min(deadline, performance.now() + Math.min(200, thinkBudget * 0.42));
    const defense = defendAfterSmallThreat(board, width, height, redCode, rootThreats, defenseDeadline);
    if (defense >= 0) return verifiedMove(defense);
  }
  // A long wall can capture an entire group at once. Test the actual swing
  // after the opponent's largest closures before spending time on quiet moves.
  if ((dangers[0]?.count ?? 0) >= 3 && blocks.length && performance.now() < deadline) {
    const directBlocks = blocks.slice(0, 4).map(m => m.index);
    const urgent = new Set([...directBlocks, ...attacks.slice(0, 4).map(m => m.index)]);
    const safeBlocks = [];
    let best = -1;
    let bestFloor = -Infinity;
    let bestCounter;
    const initial = materialScore(board);
    for (const index of urgent) {
      if (performance.now() >= deadline) break;
      const next = applyMove(board, index, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode).board;
      const ownZone = enclosed(next, width, height, OUR_LIVE);
      const replies = captureMoves(next, width, height, ENEMY_LIVE, OUR_LIVE, ownZone, redCode);
      const immediate = materialScore(next);
      let floor = immediate;
      let worstReply;
      for (const reply of replies.slice(0, 3)) {
        const after = applyMove(next, reply.index, width, height, ENEMY_LIVE, OUR_LIVE, ownZone, redCode);
        const material = materialScore(after.board);
        if (material < floor) {
          floor = material;
          worstReply = after.board;
        }
      }
      if (directBlocks.includes(index) && replies.length === 0 && immediate >= initial) safeBlocks.push({ index, next });
      if (floor > bestFloor) {
        bestFloor = floor;
        bestCounter = worstReply;
        best = index;
      }
    }
    if (best >= 0 && bestFloor >= initial) {
      if (board.length <= 400 && attacks.length >= 2 && bestCounter && safeBlocks.length) {
        checkpoint?.(moveAt(best));
        const proofDeadline = Math.min(deadline, performance.now() + Math.min(120, thinkBudget * 0.3));
        if (keepsTradeAtFloor(bestCounter, width, height, redCode, bestFloor, proofDeadline)) {
          for (const { index, next } of safeBlocks) {
            if (performance.now() >= proofDeadline) break;
            if (provesBetterDelayedCapture(next, width, height, redCode, bestFloor, proofDeadline)) return verifiedMove(index);
          }
        }
      }
      return verifiedMove(best);
    }
  }
  const quickAttack = dangers.length === 0 && attacks.length === 1 ? attacks[0].index : undefined;
  if (!dangers.length && attacks.length > 0 && attacks.length <= 2 && attacks[0].count === 1
    && board.length >= 100 && board.length <= 400 && freeCount > 7 && thinkBudget >= 150) {
    const forkDeadline = Math.min(deadline, performance.now() + Math.min(180, thinkBudget * 0.4));
    const block = findQuietFork(board, width, height, redCode, rootThreats, forkDeadline, freeCount > 100);
    if (block >= 0) return verifiedMove(block);
  }
  if (!dangers.length && attacks.length && attacks.length <= 2 && attacks[0].count <= 2 && thinkBudget >= 160) {
    const now = performance.now();
    const attack = doubleFrontAttack(board, width, height, redCode, {
      masks: [null, ours, enemy], captures: [null, attacks, dangers],
      free: Array.from(board.keys()).filter(index => board[index] === EMPTY),
    }, Math.min(deadline, now + Math.min(20, thinkBudget * 0.1)),
       Math.min(deadline, now + Math.min(80, thinkBudget * 0.28)));
    if (attack >= 0) return verifiedMove(attack);
  }
  const quickBlock = dangers.length === 1 && attacks.length === 0 ? blocks[0]?.index : undefined;
  const quick = quickAttack ?? quickBlock;
  if (quick !== undefined && performance.now() < deadline) {
    // Само замыкание может поставить новую точку под контрзахват.
    const next = applyMove(board, quick, width, height, OUR_LIVE, ENEMY_LIVE, enemy, redCode);
    const nextOurs = enclosed(next.board, width, height, OUR_LIVE);
    if (!next.selfCaptured
      && (quickBlock !== undefined || next.captured > 0)
      && captureMoves(next.board, width, height, ENEMY_LIVE, OUR_LIVE, nextOurs, redCode).length === 0) {
      return quickAttack !== undefined ? verifiedMove(quick) : moveAt(quick);
    }
  }
  // При встречных угрозах запасной ход блокирует одиночное замыкание,
  // если таймер не позволил проверить последствия размена.
  const directBlock = dangers.length === 1 ? blocks[0]?.index : undefined;
  const fallback = directBlock ?? attacks[0]?.index ?? blocks[0]?.index ?? safe;
  checkpoint?.(moveAt(fallback));
  if (performance.now() >= deadline) {
    return moveAt(fallback);
  }

  const forced = [...attacks, ...blocks].map(({ index }) => index);
  const ordinaryDeadline = started + thinkBudget * 0.8;
  const earlyFork = freeCount > 100 && board.length - freeCount >= 10;
  if (attacks.length === 0 && dangers.length === 0 && board.length >= 100 && board.length <= 400
    && freeCount > 7 && (freeCount <= 100 || earlyFork) && thinkBudget >= 75) {
    // Keep a narrow, verified search for major losses even on a short clock.
    const urgentOnly = thinkBudget < 150;
    const forkBudget = urgentOnly ? Math.min(90, thinkBudget * 0.75)
      : earlyFork ? Math.min(180, thinkBudget * 0.4) : Math.min(90, thinkBudget * 0.2);
    const forkDeadline = Math.min(ordinaryDeadline, performance.now() + forkBudget);
    const forkMove = findQuietFork(board, width, height, redCode, rootThreats, forkDeadline, earlyFork, urgentOnly);
    if (forkMove >= 0) return verifiedMove(forkMove);
    if (!urgentOnly) {
      const wallBlock = preventLongWall(board, width, height, redCode, rootThreats, request.last, forkDeadline);
      if (wallBlock >= 0) return verifiedMove(wallBlock);
    }
  }
  let analysis;
  if (TACTICS.frontierAnalysis) {
    try {
      analysis = analyzePosition({
        board, width, height, threats: rootThreats,
        groupsOwn: buildGroups(board, width, height, OUR_LIVE),
        groupsEnemy: buildGroups(board, width, height, ENEMY_LIVE),
        deadline: Math.min(ordinaryDeadline, performance.now() + thinkBudget * 0.03),
      });
    } catch {
      // Обычный поиск остаётся доступен при сбое экспериментального анализа.
    }
  }
  // Open formations can collect empty territory far from the contested groups.
  let detached = 0;
  let enemies = 0;
  if (board.length >= 100 && board.length <= 400) {
    for (let i = 0; i < board.length; i++) {
      if (board[i] !== ENEMY_LIVE) continue;
      enemies++;
      if (!adjacentTo(board, i, width, OUR_LIVE)) detached++;
    }
  }
  const valueReserves = detached >= 6 && detached * 4 >= enemies;
  const rootMoves = rankMoves(
    board, width, height, OUR_LIVE, ENEMY_LIVE,
    CONFIG.rootMoves, ordinaryDeadline, ours, enemy, forced, redCode, valueReserves, analysis, advice,
  );
  if (!rootMoves?.length) return moveAt(fallback);
  if (directBlock !== undefined) {
    const blockPosition = rootMoves.findIndex(({ index }) => index === directBlock);
    if (blockPosition > 0) rootMoves.unshift(rootMoves.splice(blockPosition, 1)[0]);
  }
  if (TACTICS.forcingAttack && profile === 'tiny' && forced.length === 0 && board.length <= 100) {
    try {
      const attackDeadline = Math.min(ordinaryDeadline, performance.now() + Math.min(18, thinkBudget * 0.15));
      const startingScore = countLive(board, ENEMY_DEAD) - countLive(board, OUR_DEAD);
      const simulate = (position, index, color) =>
        applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board;
      let bestAttack = null;
      let bestGain = 0;
      for (const candidate of rootMoves.slice(0, 12)) {
        if (performance.now() >= attackDeadline) break;
        if (candidate.selfCaptured) continue;
        const defendingTerritory = enclosed(candidate.board, width, height, ENEMY_LIVE);
        const closures = captureMoves(candidate.board, width, height, OUR_LIVE, ENEMY_LIVE, defendingTerritory, redCode);
        if (closures.length < 2) continue;
        const gain = proveForkGain(
          candidate.board, OUR_LIVE, closures.slice(0, 4).map(({ index }) => index),
          simulate, attackDeadline,
        );
        if (!gain) continue;
        const openingSwing = countLive(candidate.board, ENEMY_DEAD) -
          countLive(candidate.board, OUR_DEAD) - startingScore;
        if (openingSwing + gain > bestGain) {
          bestGain = openingSwing + gain;
          bestAttack = candidate.index;
        }
      }
      if (bestAttack !== null) return verifiedMove(bestAttack);
    } catch {
      // Обычный поиск остаётся доступен при сбое доказательного поиска.
    }
  }
  const forkBudget = TACTICS.forkDefense && profile === 'tiny' && board.length <= 81 ? Math.min(12, thinkBudget * 0.12) : 0;
  let forkTimeRemaining = forkBudget;
  let lossFreeIndex = -1;
  const completed = [];

  for (const rootMove of rootMoves) {
    if (performance.now() >= ordinaryDeadline) break;
    const next = threats(rootMove.board, width, height, redCode);
    const lossFree = !rootMove.selfCaptured && next.dangers.length === 0;
    if (lossFree && lossFreeIndex < 0) lossFreeIndex = rootMove.index;
    // Размен не вытесняет ход без немедленной потери, даже если на третьем
    // полуходе получается отыграть очко. Если защиты нет, сравниваем размены.
    if (!lossFree && lossFreeIndex >= 0) continue;
    const required = [...next.dangers, ...next.attacks.filter(({ index }) => !next.ours[index])];

    const replies = rankMoves(
      rootMove.board, width, height, ENEMY_LIVE, OUR_LIVE,
      CONFIG.replyMoves, ordinaryDeadline, next.enemy, next.ours, required.map(({ index }) => index), redCode, valueReserves,
    );
    if (!replies) break;

    let worstReplyScore = Infinity;
    let fullyEvaluated = true;

    if (replies.length === 0) {
      worstReplyScore = evaluatePosition(rootMove.board, width, height, valueReserves);
    } else {
      for (const reply of replies) {
        if (performance.now() >= ordinaryDeadline) {
          fullyEvaluated = false;
          break;
        }
        const staticScore = evaluatePosition(reply.board, width, height, valueReserves);
        let score = staticScore;
        if (forkTimeRemaining > 0) {
          const start = performance.now();
          const forkDeadline = Math.min(ordinaryDeadline, start + forkTimeRemaining);
          try {
            const territory = enclosed(reply.board, width, height, OUR_LIVE);
            const closures = captureMoves(reply.board, width, height, ENEMY_LIVE, OUR_LIVE, territory, redCode);
            if (closures.length >= 2 && performance.now() < forkDeadline) {
              const damage = unavoidableForkLoss(
                reply.board, closures.slice(0, 4).map(({ index }) => index),
                (position, index, color) => applyMove(position, index, width, height, color, 3 - color, undefined, redCode).board,
                forkDeadline,
              );
              score -= (damage ?? 0) * WEIGHTS.lost;
            }
          } catch {
            // Без доказательства сохраняем прежнюю оценку ответа.
          }
          forkTimeRemaining -= performance.now() - start;
        }
        reply.staticScore = staticScore;
        if (score < worstReplyScore) worstReplyScore = score;
      }
    }

    // Неполную ветку не сравниваем с полностью просмотренными: это не даёт
    // случайно предпочесть ход, для которого мы успели проверить лишь один ответ.
    if (!fullyEvaluated || performance.now() >= ordinaryDeadline) break;

    const bonus = rootMove.captured * WEIGHTS.rootCapture
      - (rootMove.selfCaptured ? WEIGHTS.rootSelfCapture : 0);
    completed.push({ rootMove, replies, bonus, finalScore: worstReplyScore + bonus, lossFree });
  }

  const eligible = lossFreeIndex < 0 ? completed : completed.filter(({ lossFree }) => lossFree);
  const shortlist = eligible.sort((a, b) => b.finalScore - a.finalScore).slice(0, CONFIG.tacticalRoots);
  if (!shortlist.length) {
    return moveAt(lossFreeIndex >= 0 ? lossFreeIndex : forced.length ? fallback : rootMoves[0].index);
  }
  const bestIndex = shortlist[0].rootMove.index;
  checkpoint?.(moveAt(bestIndex));
  let deeperIndex = bestIndex;
  let deeperScore = -Infinity;
  let tactical = false;
  searchTactics: for (const { rootMove, replies, bonus } of shortlist) {
    let worst = replies.length ? Infinity : evaluatePosition(rootMove.board, width, height, valueReserves);
    for (const reply of replies) {
      const score = tacticalLeaf(reply.board, width, height, deadline, reply.staticScore, redCode, valueReserves);
      if (score === null) {
        tactical = false;
        break searchTactics;
      }
      if (score !== reply.staticScore) tactical = true;
      worst = Math.min(worst, score);
    }
    if (worst + bonus > deeperScore) {
      deeperScore = worst + bonus;
      deeperIndex = rootMove.index;
    }
  }
  const selected = tactical ? deeperIndex : bestIndex;
  if (!forced.length && thinkBudget >= 150 && board.length >= 100 && board.length <= 400
    && freeCount * 4 <= board.length * 3) {
    const score = materialScore(board);
    const reserve = reserveMargin(board, width, height);
    // Once neutral moves run out, two moves of reserve imbalance correspond
    // to roughly one forced entry. Focus on positions where that can matter.
    const establishedReserve = freeCount * 3 <= board.length * 2 && Math.abs(score) >= 3;
    const earlyReserveDeficit = valueReserves && reserve <= -3 && Math.abs(score) <= 2;
    if ((establishedReserve || earlyReserveDeficit) && Math.abs(2 * score + reserve) <= 16
      && (valueReserves || Math.abs(reserve) >= 5)) {
      const reserveDeadline = Math.min(deadline, performance.now() + 28);
      const improved = stableReserveMove(board, width, height, redCode, rootThreats, selected, reserveDeadline,
        earlyReserveDeficit ? 1 : 2);
      return improved === selected ? moveAt(selected) : verifiedMove(improved);
    }
  }
  return moveAt(selected);
}

export const BOT_VERSION = '0.6.0';

export { chooseMove } from './search-v6.js';

// Shared primitives for the experimental search. The 0.5.0 policy is unchanged.
export { buildBoard, enclosed, captureMoves, rankMoves, evaluatePosition, materialScore, findFreeIndex, reserveMargin, forcesCaptureAfterBlock, holdsAfterBlock };

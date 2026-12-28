import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_VERSION, buildBoard, applyMove, chooseMove } from '../bot/index.js';
import { scanField, analyzeReserve, waitingBalance } from './support/v6/reserve-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

function request(game, color = game.turn) {
  return { ...game.snapshot(), you: color === 1 ? 'red' : 'blue', timeLeftMs: 900000, moveTimeoutMs: 2000 };
}

function profile(game, exhaustive = false) {
  const { board, width, height } = buildBoard(request(game, 1));
  return analyzeReserve(board, width, height, 1, scanField(board, width, height, 1), () => {}, exhaustive);
}

test('0.6.0: прочная сота даёт один выжидательный ход, вторжение даёт очко', () => {
  const arena = new DotsGame(7, 5);
  const ring = [[2, 1], [1, 2], [3, 2], [2, 3]];
  for (const point of ring) arena.play(...point, 1);
  for (const exhaustive of [false, true]) {
    const reserve = profile(arena, exhaustive);
    assert.deepEqual(reserve.sides[1].safe, [arena.idx(2, 2)]);
    assert.equal(reserve.sides[1].retained, 1);
    assert.deepEqual(reserve.sides[2].safe, []);
  }
  const wait = arena.clone();
  wait.play(2, 2, 1);
  assert.equal(profile(wait).sides[1].safe.length, 0);
  assert.equal(wait.score.red, 0);
  const invasion = arena.clone();
  invasion.play(2, 2, 2);
  assert.equal(invasion.score.red, 1);
  assert.equal(profile(invasion).sides[1].safe.length, 0);
});

test('0.6.0: одна клетка может вторгнуться безопасно и разрезать контур', () => {
  const arena = DotsGame.fromMoves(6, 6, [
    [5,5],[5,0],[5,3],[3,1],[4,4],[1,3],[0,5],[1,2],[4,2],[2,0],[4,5],[1,0],[5,4],[2,5],
    [1,5],[4,3],[0,1],[3,2],[4,0],[3,4],[0,2],[1,4],[2,3],[0,0],[5,2],[0,4],[3,0],[2,2],
  ]);
  for (const exhaustive of [false, true]) {
    const blue = profile(arena, exhaustive).sides[2];
    assert.deepEqual(blue.safe, [26]);
    assert.deepEqual(blue.invasions, [21]);
    assert.equal(blue.retained, 0);
    assert.ok(blue.cuts.some(cut => cut.index === 21 && cut.lost === 1));
  }
  const after = arena.clone();
  after.play(3, 3, 1);
  assert.equal(after.dead[21], 0);
  assert.equal(profile(after).sides[2].safe.length, 0);
});

test('0.6.0: две соты с общей уязвимостью не дают двух устойчивых ходов', () => {
  const arena = DotsGame.fromMoves(7, 7, [
    [3,6],[2,6],[1,6],[3,0],[4,2],[5,4],[6,6],[6,3],[2,2],[2,5],[6,2],[0,3],[4,4],[2,4],
    [1,3],[2,3],[2,0],[1,1],[4,6],[2,1],[3,1],[5,2],[1,4],[0,0],[5,3],[6,4],[3,3],[1,2],
    [0,2],[0,4],[5,6],[0,6],[5,5],[6,1],[6,5],[4,1],[6,0],[3,5],
  ]);
  for (const exhaustive of [false, true]) {
    const red = profile(arena, exhaustive).sides[1];
    assert.deepEqual(red.safe, [17, 25]);
    assert.equal(red.retained, 0);
    assert.ok(red.cuts.some(cut => cut.index === 39 && cut.lost === 2));
  }
  const after = arena.clone();
  after.play(4, 5, 2);
  assert.equal(profile(after).sides[1].safe.length, 0);
});

test('0.6.0: в тесной концовке точный поиск сохраняет клетку для более позднего хода', () => {
  const arena = DotsGame.fromMoves(6, 6, [
    [3,1],[5,5],[3,0],[2,4],[4,0],[5,1],[0,4],[2,5],[1,2],[5,0],[2,0],[3,3],[1,1],[0,5],
    [5,2],[5,3],[3,4],[1,5],[0,3],[0,2],[1,0],[4,4],[2,2],[0,1],[5,4],[4,5],[4,1],[1,4],[0,0],[3,5],
  ]);
  assert.deepEqual(profile(arena).sides[1].safe, [8]);
  function value(position) {
    if (position.full) return position.score.red - position.score.blue;
    const scores = position.freeCells().map(point => {
      const after = position.clone();
      after.play(...point);
      return value(after);
    });
    return position.turn === 1 ? Math.max(...scores) : Math.min(...scores);
  }
  const waited = arena.clone();
  waited.play(2, 1);
  assert.equal(value(waited), -1);
  const move = chooseMove(request(arena));
  const after = arena.clone();
  assert.ok(after.play(move.x, move.y).ok);
  assert.equal(value(after), 0);
  assert.equal(waitingBalance({ neutral: 0, sides: [null, { retained: 2 }, { retained: 1 }] }, 1), 0);
  assert.equal(waitingBalance({ neutral: 0, sides: [null, { retained: 2 }, { retained: 1 }] }, 2), 1);
});

test('0.6.0: дальнее замыкание и зеркальные прямоугольные поля, оба цвета', () => {
  assert.equal(BOT_VERSION, '0.7.0');
  for (const [width, height] of [[7, 31], [31, 7], [45, 93], [93, 45]]) {
    for (const color of [1, 2]) {
      const arena = new DotsGame(width, height);
      const cx = width - 3;
      const cy = height - 3;
      for (const [x, y] of [[cx - 1, cy], [cx, cy + 1], [cx + 1, cy]]) arena.play(x, y, color);
      arena.play(cx, cy, 3 - color);
      arena.play(1, 1, 3 - color); // The last move is distant from the threatened point.
      const { board } = buildBoard(request(arena, color));
      const scan = scanField(board, width, height, color === 1 ? 1 : 2);
      assert.ok(scan.captures[1].some(move => move.index === arena.idx(cx, cy - 1)));
      const move = chooseMove(request(arena, color));
      const original = arena.scoreOf(color);
      assert.ok(arena.play(move.x, move.y, color).ok);
      assert.ok(arena.scoreOf(color) > original);
    }
  }
});

test('0.6.0: прямоугольники, узкие поля и исчерпание бюджета сохраняют легальный ответ', () => {
  for (const [width, height] of [[1, 8], [8, 1], [3, 9], [9, 3], [8, 8], [20, 20], [100, 100]]) {
    const arena = new DotsGame(width, height);
    arena.play(0, 0, 1);
    const before = request(arena, 2);
    const original = structuredClone(before);
    const checkpoints = [];
    for (const moveTimeoutMs of [0, 120]) {
      const move = chooseMove({ ...before, moveTimeoutMs }, { checkpoint: move => checkpoints.push(move) });
      assert.ok(arena.isFree(move.x, move.y), `${width}×${height}`);
    }
    assert.ok(checkpoints.length && checkpoints.every(move => arena.isFree(move.x, move.y)));
    assert.deepEqual(before, original);
  }
});

test('0.6.0: общий движок и эталон совпадают при пробном ходе с оживлением', () => {
  const arena = new DotsGame(9, 9);
  for (const point of [[4,3],[3,4],[5,4],[4,5]]) arena.play(...point, 2);
  arena.play(4, 4, 1);
  for (const point of [[3,2],[5,2],[2,3],[6,3],[1,4],[7,4],[2,5],[6,5],[3,6],[5,6],[4,7]]) arena.play(...point, 1);
  const { board } = buildBoard(request(arena, 1));
  const index = arena.idx(4, 1);
  const next = applyMove(board, index, 9, 9, 1, 2, undefined, 1).board;
  arena.play(4, 1, 1);
  assert.deepEqual(next, buildBoard(request(arena, 1)).board);
  assert.equal(arena.score.red, 4);
  assert.equal(arena.score.blue, 0);
});

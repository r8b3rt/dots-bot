import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, chooseMove } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

function request(width, height, points, you = 'red') {
  return { gameId: 'regression', moveNo: points.red.length + points.blue.length + 1,
    you, field: { width, height }, points, dead: { red: [], blue: [] },
    score: { red: 0, blue: 0 }, last: null, moveTimeoutMs: 50, timeLeftMs: 900000 };
}

test('прямоугольные поля, оба цвета и плотности: допустимость и неизменность входа', () => {
  for (const [width, height] of [[1, 1], [1, 9], [9, 1], [3, 7], [11, 4]]) {
    for (const density of [0, 0.4, 0.9]) {
      const points = { red: [], blue: [] };
      const count = Math.min(width * height - 1, Math.floor(width * height * density));
      for (let i = 0; i < count; i++) points[i % 2 ? 'blue' : 'red'].push([i % width, Math.floor(i / width)]);
      for (const color of ['red', 'blue']) {
        const input = request(width, height, points, color);
        const original = structuredClone(input);
        const move = chooseMove(input);
        assert.ok(Number.isInteger(move?.x) && Number.isInteger(move?.y));
        assert.ok(move.x >= 0 && move.x < width && move.y >= 0 && move.y < height);
        assert.ok(![...points.red, ...points.blue].some(([x, y]) => x === move.x && y === move.y));
        assert.deepEqual(input, original);
      }
    }
  }
});

test('полностью заполненное поле возвращает null', () => {
  assert.equal(chooseMove(request(2, 1, { red: [[0, 0]], blue: [[1, 0]] })), null);
});

test('безграничный режим избегает центра собственного и чужого ромба', () => {
  for (const you of ['red', 'blue']) {
    const input = request(5, 5, { red: [], blue: [[0, -1], [-1, 0], [1, 0], [0, 1]] }, you);
    input.field = { infinite: true };
    for (const timeLeftMs of [0, 900000]) {
      const move = chooseMove({ ...input, timeLeftMs });
      assert.ok(Number.isSafeInteger(move?.x) && Number.isSafeInteger(move?.y));
      assert.notDeepEqual(move, { x: 0, y: 0 });
      assert.ok(!input.points.blue.some(([x, y]) => x === move.x && y === move.y));
    }
  }
});

test('мёртвая точка не закрывает ромб на безграничном поле', () => {
  const input = request(5, 5, { red: [], blue: [[0, -1], [-1, 0], [1, 0], [0, 1]] });
  input.field = { infinite: true };
  input.dead.blue = [[0, 1]];
  assert.deepEqual(chooseMove(input), { x: 0, y: 0 });
});

test('запасной ход при исчерпанном таймере не попадает в чужой контур', () => {
  const input = request(5, 5, { red: [], blue: [[2, 1], [1, 2], [3, 2], [2, 3]] });
  assert.deepEqual(chooseMove({ ...input, timeLeftMs: 0 }), { x: 2, y: 0 });
});

test('синие блокируют красных вместо захвата, на который возможен контрзахват изнутри', () => {
  const red = [[3, 0], [4, 0], [1, 1], [4, 1], [3, 2], [0, 3], [1, 3], [2, 3], [3, 4], [4, 4]];
  const blue = [[0, 0], [1, 0], [2, 0], [0, 1], [3, 1], [2, 2], [4, 3], [0, 4], [2, 4]];
  const input = request(5, 5, { red, blue }, 'blue');
  // Ход синих (1, 2) замыкает контур вокруг (1, 1) и (2, 1).
  // Красные могут сыграть в (2, 1) и разрушить этот контур первыми.
  assert.deepEqual(chooseMove({ ...input, moveTimeoutMs: 5000 }), { x: 2, y: 1 });
});

test('вложенный захват ломает синий контур и оживляет центральную красную точку', () => {
  const blue = [[4, 3], [3, 4], [5, 4], [4, 5]];
  const red = [[3, 2], [5, 2], [2, 3], [6, 3], [1, 4], [7, 4],
    [2, 5], [6, 5], [3, 6], [5, 6], [4, 7]];
  const index = (x, y) => y * 9 + x;
  for (const redCode of [1, 2]) {
    const blueCode = 3 - redCode;
    const board = new Uint8Array(81);
    for (const point of red) board[index(...point)] = redCode;
    for (const point of blue) board[index(...point)] = blueCode;
    board[index(4, 4)] = redCode + 2;
    const result = applyMove(board, index(4, 1), 9, 9, redCode, blueCode, undefined, redCode);
    assert.equal(result.captured, 4);
    assert.equal(result.board[index(4, 4)], redCode);
    for (const point of blue) assert.equal(result.board[index(...point)], blueCode + 2);
  }
});

test('sandbox#4, ход 35: красные предупреждают раннюю вилку на пять точек', (t) => {
  const arena = DotsGame.fromMoves(20, 20, [
    [10,10], [10,9], [9,9], [10,8], [11,9], [9,8], [8,8], [11,8], [12,8],
    [10,11], [9,7], [11,7], [10,6], [12,7], [13,7], [12,6], [14,6], [8,7],
    [7,7], [8,6], [13,5], [11,5], [9,5], [12,5], [12,4], [10,4], [10,5],
    [11,4], [11,3], [10,3], [8,5], [7,6], [6,6], [7,5],
  ]);
  // После сыгранного хода синие могли выбрать подготовку (8,4).
  const fork = arena.clone();
  fork.play(7, 4);
  fork.play(8, 4);
  for (const [block, closure] of [[[9, 3], [9, 4]], [[9, 4], [9, 3]]]) {
    const line = fork.clone();
    line.play(...block);
    line.play(...closure);
    assert.ok(line.score.blue >= 5);
  }
  t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900000 });
  assert.deepEqual(move, { x: 8, y: 4 });
});

test('sandbox#7: защита малых групп до появления двух замыканий', (t) => {
  const { width, height, placements } = JSON.parse(readFileSync(new URL('./fixtures/sandbox-7-209.json', import.meta.url)));
  const moves = placements.map(i => [i % width, Math.floor(i / width)]);
  t.mock.method(performance, 'now', () => 0);
  for (const { ply, played, setup, closures, loss } of [
    { ply: 35, played: [3, 4], setup: [7, 7], closures: [[8, 7], [6, 8], [7, 8], [8, 8]], loss: 2 },
    { ply: 209, played: [12, 13], setup: [7, 19], closures: [[8, 18], [8, 19]], loss: 4 },
  ]) {
    const arena = DotsGame.fromMoves(width, height, moves.slice(0, ply - 1));
    const margin = game => game.scoreOf(2) - game.scoreOf(1);
    const initial = margin(arena);
    const fork = arena.clone();
    assert.ok(fork.play(...played).ok);
    assert.ok(fork.play(...setup).ok);
    for (const answer of fork.freeCells()) {
      const after = fork.clone();
      after.play(...answer);
      assert.ok(closures.some(closure => {
        const leaf = after.clone();
        return leaf.play(...closure).ok && margin(leaf) >= initial + loss;
      }), `Ход ${ply}, ответ ${answer}`);
    }
    const move = chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900000 });
    assert.deepEqual([move.x, move.y], setup);
  }
});

test('sandbox#7, ход 113: вилка выигрывает четыре очка при любом ответе', (t) => {
  const { width, height, placements } = JSON.parse(readFileSync(new URL('./fixtures/sandbox-7-209.json', import.meta.url)));
  const arena = DotsGame.fromMoves(width, height, placements.slice(0, 112).map(i => [i % width, Math.floor(i / width)]));
  t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900000 });
  assert.deepEqual(move, { x: 0, y: 15 });
  assert.deepEqual(arena.score, { red: 3, blue: 5 });
  arena.play(move.x, move.y);
  for (const answer of arena.freeCells()) {
    const after = arena.clone();
    after.play(...answer);
    assert.ok([[0, 16], [1, 16]].some(closure => {
      const leaf = after.clone();
      return leaf.play(...closure).ok && leaf.scoreOf(1) - leaf.scoreOf(2) >= 2;
    }), `Ответ синих: ${answer}`);
  }
});

test('доигрывание sandbox#10: защита длинного контура до потери 17 точек', (t) => {
  const { width, height, placements } = JSON.parse(readFileSync(new URL('./fixtures/long-wall-continuation.json', import.meta.url)));
  const xy = i => [i % width, Math.floor(i / width)];
  const moves = placements.map(xy);
  const position = ply => DotsGame.fromMoves(width, height, moves.slice(0, ply));
  assert.equal(position(176).score.blue - position(175).score.blue, 17);
  const early = position(162);
  // Пока красные играют вдали от стены, любая из восьми комбинаций
  // замыкает контур. Проверяем каждую на независимом движке правил.
  for (const first of [124, 125]) {
    for (const second of [144, 145]) {
      for (const far of [193, 194]) {
        const line = early.clone();
        for (const i of [placements[162], 164, 0, first, 1, second, 2, far]) assert.ok(line.play(...xy(i)).ok);
        assert.equal(line.score.blue - early.score.blue, 16);
      }
    }
  }
  t.mock.method(performance, 'now', () => 0);
  const defend = arena => chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900000 });
  assert.deepEqual(defend(early), { x: 4, y: 8 });
  const swapped = early.snapshot();
  for (const key of ['points', 'dead', 'score']) {
    [swapped[key].red, swapped[key].blue] = [swapped[key].blue, swapped[key].red];
  }
  assert.deepEqual(chooseMove({ ...swapped, you: 'blue', moveTimeoutMs: 5000, timeLeftMs: 900000 }), { x: 4, y: 8 });
  early.play(4, 8);
  early.play(5, 8);
  assert.deepEqual(defend(early), { x: 5, y: 7 });

  const later = defend(position(166));
  assert.equal(later.y, 9);
  assert.ok([13, 14].includes(later.x));
});

test('sandbox#40, ход 55: красные закрывают угрозу и сохраняют вилку', (t) => {
  const prefix = [
    [10, 10], [10, 9], [9, 9], [9, 10], [10, 8], [11, 9], [9, 11], [8, 10], [11, 7],
    [11, 8], [8, 9], [9, 8], [10, 7], [11, 10], [10, 11], [8, 11], [8, 12], [9, 12],
    [9, 13], [10, 12], [11, 11], [10, 13], [10, 14], [8, 13], [9, 14], [7, 12], [8, 15],
    [8, 14], [7, 14], [7, 13], [6, 13], [11, 12], [12, 11], [11, 13], [11, 15], [11, 14],
    [12, 14], [12, 13], [6, 12], [12, 12], [13, 10], [12, 10], [13, 11], [12, 9], [13, 9],
    [12, 8], [6, 11], [7, 11], [14, 12], [13, 12], [13, 7], [7, 10], [14, 8], [9, 15],
  ];
  const arena = DotsGame.fromMoves(20, 20, prefix);
  // Очередь процессов в параллельном прогоне не должна менять тактический результат.
  const clock = t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900_000 });
  clock.mock.restore();
  assert.deepEqual(move, { x: 10, y: 15 });

  const trade = arena.clone();
  trade.play(12, 6);
  trade.play(10, 15);
  assert.deepEqual(trade.score, { red: 7, blue: 4 });

  arena.play(move.x, move.y);
  for (const reply of arena.freeCells()) {
    const after = arena.clone();
    after.play(...reply);
    assert.equal(after.score.blue, 1);
    const preservesCapture = [[12, 6], [12, 7]].some(closure => {
      if (!after.isFree(...closure)) return false;
      const captured = after.clone();
      captured.play(...closure);
      return captured.score.red >= 7;
    });
    assert.ok(preservesCapture, `Ответ синих: ${reply}`);
  }
});

test('sandbox#44, ход 323: бот занимает клетку подготовки захвата 12 точек', (t) => {
  const { width, height, placements } = JSON.parse(readFileSync(new URL('./fixtures/sandbox-44-323.json', import.meta.url)));
  const arena = DotsGame.fromMoves(width, height, placements.map(at => [at % width, Math.floor(at / width)]));
  const difference = board => board.scoreOf(1) - board.scoreOf(2);
  assert.equal(difference(arena), 8);

  const fork = arena.clone();
  fork.play(13, 19);
  fork.play(11, 0);
  for (const answer of fork.freeCells()) {
    const after = fork.clone();
    after.play(...answer);
    assert.ok([[10, 0], [10, 1]].some(closure => {
      if (!after.isFree(...closure)) return false;
      const leaf = after.clone();
      leaf.play(...closure);
      return difference(leaf) <= -4;
    }));
  }

  const clock = t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'red', moveTimeoutMs: 5000, timeLeftMs: 900_000 });
  clock.mock.restore();
  assert.deepEqual(move, { x: 11, y: 0 });

  arena.play(move.x, move.y);
  for (const reply of arena.freeCells()) {
    const after = arena.clone();
    after.play(...reply);
    assert.ok(after.freeCells().some(answer => {
      const defended = after.clone();
      defended.play(...answer);
      return defended.freeCells().every(counter => {
        const leaf = defended.clone();
        leaf.play(...counter);
        return difference(leaf) >= 8;
      });
    }), `Ответ синих: ${reply}`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec16-sandbox.json', import.meta.url)));

test('sandbox_2: при коротком бюджете синие перекрывают подготовку захвата 26 точек', t => {
  const history = JSON.parse(readFileSync(new URL('./fixtures/dec16-sandbox-2-187.json', import.meta.url)));
  const arena = new DotsGame(20, 20);
  const play = (game, cell) => {
    const index = Math.abs(cell) - 1;
    assert.ok(game.play(index % 20, Math.floor(index / 20), cell > 0 ? 1 : 2).ok);
  };
  for (const cell of history.slice(0, 181)) play(arena, cell);
  assert.deepEqual(arena.score, { red: 6, blue: 11 });

  const fork = arena.clone();
  for (const cell of history.slice(181, 185)) play(fork, cell);
  assert.ok(fork.freeCells().every(reply => {
    const after = fork.clone();
    after.play(...reply);
    return [[12, 11], [13, 11], [13, 12], [13, 13]].some(closure => {
      const leaf = after.clone();
      return leaf.play(...closure).ok && leaf.score.red >= 32;
    });
  }));
  for (const cell of history.slice(185)) play(fork, cell);
  assert.deepEqual(fork.score, { red: 32, blue: 11 });

  t.mock.method(performance, 'now', () => 0);
  const request = { ...arena.snapshot(), you: 'blue', timeLeftMs: 900000 };
  for (const moveTimeoutMs of [240, 2000]) {
    assert.deepEqual(chooseMove({ ...request, moveTimeoutMs }), { x: 14, y: 15 });
  }
  arena.play(14, 15);
  for (const reply of arena.freeCells()) {
    const after = arena.clone();
    after.play(...reply);
    assert.ok(after.score.blue - after.score.red >= 5);
  }
});

function setup(game, ply) {
  const { history } = fixtures.find(fixture => fixture.game === game && fixture.ply === ply);
  const arena = DotsGame.fromMoves(20, 20, history.map(index => [index % 20, Math.floor(index / 20)]));
  const move = chooseMove({ ...arena.snapshot(), you: arena.turn === 1 ? 'red' : 'blue',
    timeLeftMs: 900000, moveTimeoutMs: 2000 });
  return { arena, move };
}

test('sandbox_5: синие закрывают один из двух разрывов до серии вынужденных блоков', t => {
  const history = JSON.parse(readFileSync(new URL('./fixtures/dec16-sandbox-5-282.json', import.meta.url)));
  const arena = new DotsGame(20, 20);
  t.mock.method(performance, 'now', () => 0);
  for (const [offset, cell] of history.entries()) {
    const ply = offset + 1;
    if (ply === 263 || ply === 273) {
      const gaps = ply === 263 ? [[5, 6], [4, 7]] : [[2, 6], [2, 7]];
      assert.deepEqual(arena.score, { red: 6, blue: 11 });
      for (const gap of gaps) {
        const open = arena.clone();
        assert.ok(open.play(...gap, 1).ok);
        assert.deepEqual(open.score, arena.score);
      }
      const closed = arena.clone();
      for (const point of gaps) assert.ok(closed.play(...point, 1).ok);
      assert.deepEqual(closed.score, { red: ply === 263 ? 79 : 83, blue: 0 });

      const move = chooseMove({ ...arena.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 2000 });
      assert.ok(gaps.some(([x, y]) => x === move.x && y === move.y));
      const defended = arena.clone();
      assert.ok(defended.play(move.x, move.y, 2).ok);
      for (const reply of defended.freeCells()) {
        const after = defended.clone();
        assert.ok(after.play(...reply, 1).ok);
        assert.ok(after.score.blue - after.score.red >= 5);
      }
    }
    const index = Math.abs(cell) - 1;
    assert.ok(arena.play(index % 20, Math.floor(index / 20), cell > 0 ? 1 : 2).ok);
  }
  assert.deepEqual(arena.score, { red: 86, blue: 0 });
});

test('боковой блок сохраняет группу до следующей вилки', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [ply, losingMove, defense, losses] of [
    [57, [6, 2], [7, 2], 8],
    [87, [13, 4], [13, 3], 5],
  ]) {
    const { arena, move } = setup('sandbox', ply);
    const initial = arena.score.red - arena.score.blue;
    const floor = point => {
      const after = arena.clone();
      assert.ok(after.play(...point).ok);
      return Math.min(...after.freeCells().map(reply => {
        const leaf = after.clone();
        assert.ok(leaf.play(...reply).ok);
        return leaf.score.red - leaf.score.blue;
      }));
    };
    assert.deepEqual([move.x, move.y], defense);
    assert.equal(floor(losingMove), initial - losses);
    assert.equal(floor(defense), initial);
  }
});

test('сохраняются результативные замыкания за оба цвета', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [game, ply, expected, gain] of [
    ['sandbox', 339, [4, 14], 4],
    ['sandbox_2', 58, [9, 6], 10],
  ]) {
    const { arena, move } = setup(game, ply);
    const color = arena.turn;
    const before = arena.scoreOf(color);
    assert.deepEqual([move.x, move.y], expected);
    assert.ok(arena.play(move.x, move.y).ok);
    assert.equal(arena.scoreOf(color) - before, gain);
  }
});

test('ранняя сота против Hardware удерживает дополнительную клетку запаса', t => {
  const replays = JSON.parse(readFileSync(new URL('./fixtures/dec14-replays.json', import.meta.url)));
  const arena = DotsGame.fromMoves(17, 17, replays.ba.moves.slice(0, 133)
    .map(index => [index % 17, Math.floor(index / 17)]));
  t.mock.method(performance, 'now', () => 0);
  const move = chooseMove({ ...arena.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 2000 });
  assert.deepEqual(move, { x: 5, y: 9 });
  function floor(x, y) {
    const after = arena.clone();
    assert.ok(after.play(x, y).ok);
    let score = Infinity;
    let reserve = Infinity;
    for (const reply of after.freeCells()) {
      const leaf = after.clone();
      assert.ok(leaf.play(...reply).ok);
      const blue = leaf.enclosed(2);
      const red = leaf.enclosed(1);
      const balance = leaf.freeCells().reduce((sum, point) => {
        const i = leaf.idx(...point);
        return sum + blue[i] - red[i];
      }, 0);
      score = Math.min(score, leaf.score.blue - leaf.score.red);
      reserve = Math.min(reserve, balance);
    }
    return { score, reserve };
  }
  assert.deepEqual(floor(7, 5), { score: 0, reserve: -11 });
  assert.deepEqual(floor(move.x, move.y), { score: 0, reserve: -10 });
});

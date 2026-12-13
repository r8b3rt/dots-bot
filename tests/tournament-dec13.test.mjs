import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

const prefixes = JSON.parse(readFileSync(new URL('./fixtures/tournament-dec13-prefixes.json', import.meta.url)));

function position(suffix, ply) {
  const moves = prefixes['6b1d0f23a4fb717db6ee05' + suffix].slice(0, ply - 1);
  return DotsGame.fromMoves(17, 17, moves.map(i => [i % 17, Math.floor(i / 17)]));
}

function choose(game) {
  const move = chooseMove({ ...game.snapshot(), you: game.turn === 1 ? 'red' : 'blue',
    timeLeftMs: 900000, moveTimeoutMs: 2000 });
  return [move.x, move.y];
}

function reserveBalance(game, color) {
  const own = game.enclosed(color);
  const enemy = game.enclosed(3 - color);
  return game.freeCells().reduce((sum, [x, y]) => sum + own[game.idx(x, y)] - enemy[game.idx(x, y)], 0);
}

test('Hardware: запас безопасных ходов после худшего ответа, оба цвета', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [suffix, ply, played, improvement] of [['ba', 88, [10, 13], 5], ['bb', 137, [9, 10], 4]]) {
    const game = position(suffix, ply);
    const color = game.turn;
    function floor(move) {
      const after = game.clone();
      assert.ok(after.play(...move).ok);
      return Math.min(...after.freeCells().map(reply => {
        const leaf = after.clone();
        leaf.play(...reply);
        return reserveBalance(leaf, color);
      }));
    }
    assert.ok(floor(choose(game)) >= floor(played) + improvement);
  }
});

test('третье место: бот распознаёт вилку до захвата и до удлинения группы', t => {
  t.mock.method(performance, 'now', () => 0);
  for (const [suffix, ply, recorded, setup, ends, loss] of [
    ['d0', 157, [11, 10], [14, 12], [[14, 11], [15, 11]], 8],
    ['d1', 122, [3, 12], [4, 13], [[3, 13], [3, 14]], 8],
    ['d1', 158, [10, 12], [10, 14], [[9, 13], [9, 14], [9, 15]], 4],
  ]) {
    const game = position(suffix, ply);
    assert.deepEqual(choose(game), setup);
    const attacker = 3 - game.turn;
    game.play(...recorded);
    game.play(...setup);
    const before = game.scoreOf(attacker);
    for (const answer of game.freeCells()) {
      const after = game.clone();
      after.play(...answer);
      assert.ok(ends.some(end => {
        const leaf = after.clone();
        return leaf.play(...end).ok && leaf.scoreOf(attacker) >= before + loss;
      }), `Позиция ${suffix}/${ply}, ответ ${answer}`);
    }
  }
});

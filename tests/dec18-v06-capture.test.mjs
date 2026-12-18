import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseMove, buildBoard, reserveMargin } from '../bot/index.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/dec18-rottenfish-blue-prefix.json', import.meta.url), 'utf8'));
const request = game => ({ ...game.snapshot(), you: 'blue', timeLeftMs: 900000, moveTimeoutMs: 5000 });
const margin = game => game.score.blue - game.score.red;

function lowestAfterRed(game) {
  return Math.min(margin(game), ...game.freeCells().map(([x, y]) => {
    const next = game.clone();
    assert.ok(next.play(x, y).ok);
    return margin(next);
  }));
}

for (const ply of [200, 202]) {
  test(`Rottenfish · синие · ход ${ply}: забирает шесть до встречной угрозы, не тратя запас`, () => {
    const game = DotsGame.fromMoves(fixture.width, fixture.height, fixture.moves.slice(0, ply - 1));
    assert.deepEqual(game.score, { red: 10, blue: 12 });
    const before = buildBoard(request(game));
    const reserve = reserveMargin(before.board, before.width, before.height);
    const move = chooseMove(request(game));
    assert.ok(game.play(move.x, move.y).ok);
    assert.equal(lowestAfterRed(game), 8);
    const after = buildBoard(request(game));
    assert.ok(reserveMargin(after.board, after.width, after.height) >= reserve);
  });
}

test('Rottenfish · ход 198: не отдаёт 13 точек ради захвата шести', () => {
  const game = DotsGame.fromMoves(fixture.width, fixture.height, fixture.moves.slice(0, 197));
  const tooEarly = game.clone();
  assert.ok(tooEarly.play(8, 7).ok);
  assert.equal(lowestAfterRed(tooEarly), -5);
  const move = chooseMove(request(game));
  assert.ok(game.play(move.x, move.y).ok);
  assert.equal(lowestAfterRed(game), 2);
});

for (const mirror of [false, true]) {
  const prefix = fixture.moves.map(([x, y]) => [mirror ? fixture.width - 1 - x : x, y]);
  for (const [ply, minimum] of [[96, -8], [204, 8]]) {
    test(`Rottenfish · ход ${ply} · ${mirror ? 'зеркальное поле' : 'обычное поле'}: не раздаёт выигрыш и запас`, () => {
      const game = DotsGame.fromMoves(fixture.width, fixture.height, prefix.slice(0, ply - 1));
      const move = chooseMove(request(game));
      assert.ok(game.play(move.x, move.y).ok);
      assert.ok(lowestAfterRed(game) >= minimum);
    });
  }
}

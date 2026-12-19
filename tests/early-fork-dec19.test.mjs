import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBoard, chooseMove } from '../bot/index.js';
import { frontierDefense } from '../bot/frontier-defense-v6.js';
import { scanField } from '../bot/reserve-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

const cases = JSON.parse(readFileSync(new URL('./fixtures/dec19-early-forks.json', import.meta.url)));
for (const { id, you, moves, pivot, ends } of cases) {
  test(`replay ${id}: prevents a proven opening fork as ${you}`, t => {
    const arena = DotsGame.fromMoves(20, 20, moves.slice(0, -1));
    const input = { ...arena.snapshot(), you, moveTimeoutMs: 2000, timeLeftMs: 900_000 };
    const { board, width, height } = buildBoard(input);
    const red = you === 'red' ? 1 : 2;
    const root = scanField(board, width, height, red);
    const [x,y] = moves.at(-1);
    const saved = pivot[0] + pivot[1] * width;
    const openingGuard = deadline => frontierDefense(board,width,height,red,input.last,x+y*width,root,deadline,{ early: true });
    assert.equal(openingGuard(-1), -1, 'a timed-out proof must leave the baseline intact');
    t.mock.method(performance, 'now', () => 0);
    assert.equal(openingGuard(100), saved);
    assert.deepEqual(chooseMove(input), { x: pivot[0], y: pivot[1] });

    const trap = arena.clone();
    const enemy = 3-arena.turn;
    const before = arena.scoreOf(enemy);
    assert.ok(trap.play(x,y).ok);
    assert.ok(trap.play(...pivot).ok);
    for (const defense of trap.freeCells()) {
      const after = trap.clone();
      after.play(...defense);
      assert.ok(ends.some(end => {
        const closed = after.clone();
        return closed.play(...end).ok && closed.scoreOf(enemy) >= before + 4;
      }), `an unproven fork may be blocked by ${defense}`);
    }

    assert.ok(arena.play(...pivot).ok);
    for (const reply of arena.freeCells()) {
      const after = arena.clone();
      after.play(...reply);
      assert.ok(after.scoreOf(enemy) <= before);
    }
    assert.equal(frontierDefense(board,width,height,red,input.last,saved,root,100,{ early: true }),-1);
  });
}

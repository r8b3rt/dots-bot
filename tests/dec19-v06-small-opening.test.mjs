import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, chooseMove, materialScore } from '../bot/index.js';
import { proveForkGain } from '../bot/fork-defense.js';
import { scanField } from '../bot/reserve-v6.js';
import { defendSmallFork } from '../bot/small-fork-v6.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/dec19-small-opening-fork.json', import.meta.url), 'utf8'));

function clock(fn) {
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  let ticks = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => (++ticks) / 4 });
  try {
    return fn();
  } finally {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else delete performance.now;
  }
}

for (const mirror of [false, true]) {
  test(`малое поле: защита от доказанной ранней вилки, зеркало=${mirror}`, () => {
    const {w,h,moves} = fixture;
    const x = n => mirror ? w - 1 - n : n;
    const g = new DotsGame(w,h);
    for (const [a,b,c] of moves) assert.ok(g.play(x(a),b,c).ok);
    const req = { ...g.snapshot(), you: 'blue', moveTimeoutMs: 480, timeLeftMs: 900000 };
    const { board } = buildBoard(req);
    const root = scanField(board,w,h,2);
    const old = 6 * w + x(4);
    const sim = (p,i,c) => applyMove(p,i,w,h,c,3-c,undefined,2).board;
    const quiet = sim(board,old,1);
    const fork = sim(quiet,3 * w + x(6),2);
    const finish = scanField(fork,w,h,2).captures[2].map(m => m.index);
    assert.equal(proveForkGain(fork,2,finish,sim,Infinity,3),3);
    const block = defendSmallFork(board,w,h,2,root,old,Infinity);
    assert.ok(block >= 0);
    const after = sim(board,block,1);
    assert.equal(materialScore(after), 0);
    const remaining = scanField(after,w,h,2);
    assert.equal(remaining.captures[2].length,0);
    for (const i of remaining.free) {
      const prep = sim(after,i,2);
      const threat = scanField(prep,w,h,2).captures[2].map(m => m.index);
      assert.equal(proveForkGain(prep,2,threat,sim,Infinity,3),0);
    }
    assert.equal(defendSmallFork(board,w,h,2,root,old,-Infinity),-1);
    if (!mirror) assert.deepEqual(clock(() => chooseMove(req)),{x:6,y:3});
  });
}

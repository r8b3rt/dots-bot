import test from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, captureMoves } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';

test('shared topology preserves both colors, dead stones and rectangular borders', () => {
  let rng = 45022301;
  const rand = n => {
    rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5;
    return (rng >>> 0) % n;
  };
  let captures = 0;
  let dead = 0;
  for (const [w,h] of [[1,9],[9,1],[6,17],[17,6],[12,12],[20,20],[23,21]]) {
    for (let trial = 0; trial < 18; trial++) {
      const game = new DotsGame(w,h);
      const n = Math.floor(w*h*(0.15+rand(77)/100));
      for (let i = 0; i < n; i++) {
        const free=game.freeCells(), [x,y]=free[rand(free.length)];
        assert.ok(game.play(x,y).ok);
      }
      dead += game.score.red + game.score.blue;
      for (const red of [1,2]) {
        const {board}=buildBoard({...game.snapshot(),you:red===1?'red':'blue'});
        const actual=scanField(board,w,h,red);
        const ours=game.enclosed(red), theirs=game.enclosed(3-red);
        assert.deepEqual(actual.masks,[null,ours,theirs]);
        assert.deepEqual(actual.captures,[null,
          captureMoves(board,w,h,1,2,theirs,red),
          captureMoves(board,w,h,2,1,ours,red)]);
        assert.deepEqual(actual.free,game.freeCells().map(([x,y])=>y*w+x));
        captures += actual.captures[1].length + actual.captures[2].length;
      }
    }
  }
  assert.ok(captures > 50);
  assert.ok(dead > 40);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, reserveMargin, chooseMove } from '../bot/index.js';
import { shoulderDefense } from './support/v6/shoulder-defense-v6.js';

const f = JSON.parse(readFileSync(new URL('./fixtures/dec19-shoulder-defense.json', import.meta.url), 'utf8'));
const w = f.width, h = f.height;

for (const mirror of [false,true]) test(`early bend: stops the verified ladder before the first block (${mirror})`, () => {
  const x = n => mirror ? w - 1 - n : n;
  const g = new DotsGame(w,h);
  for (const [col,row,c] of f.moves) assert.ok(g.play(x(col),row,c).ok);
  const req = { ...g.snapshot(), you:'blue', timeLeftMs:900000, moveTimeoutMs:950 };
  const {board} = buildBoard(req);
  const idx = (col,row) => x(col)+row*w;
  const proposed = idx(12,15);
  const preferred = idx(10,14);
  assert.equal(shoulderDefense(board, w, h, 2, g.last, proposed, Infinity), preferred);
  assert.equal(shoulderDefense(board, w, h, 2, g.last, proposed, -Infinity), -1);
  assert.equal(shoulderDefense(board, w, h, 2, g.last, preferred, Infinity), -1);
  const old = applyMove(board,proposed,w,h,1,2,undefined,2).board;
  const saved = applyMove(board,preferred,w,h,1,2,undefined,2).board;
  assert.ok(reserveMargin(saved,w,h) >= reserveMargin(old,w,h));
  assert.equal(materialScore(saved), materialScore(old));
  const lane = g.clone();
  for (const [i,j,c] of [[12,15,2],[11,15,1],[10,14,2],[9,15,1],[10,16,2],[10,15,1]])
    assert.ok(lane.play(x(i),j,c).ok);
  assert.deepEqual(lane.score,{red:7,blue:2});
  const move=chooseMove({...req,moveTimeoutMs:0});
  assert.ok(g.isFree(move.x,move.y));
});

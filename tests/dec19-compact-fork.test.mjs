import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, reserveMargin } from '../bot/index.js';
import { scanField } from '../bot/reserve-v6.js';
import { avoidCompactFork } from '../bot/compact-fork-v6.js';

const f = JSON.parse(readFileSync(new URL('./fixtures/dec19-compact-fork.json', import.meta.url), 'utf8'));
const w=f.width,h=f.height;

for (const mirror of [false,true]) test(`avoid a compact quiet fork even with a lead (${mirror})`,()=>{
  const col=x=>mirror?w-1-x:x;
  const g=new DotsGame(w,h);
  for(const [x,y,c] of f.moves) assert.ok(g.play(col(x),y,c).ok);
  const old=col(14)+18*w,wanted=col(14)+17*w;
  const {board}=buildBoard({...g.snapshot(),you:'blue'});
  const root=scanField(board,w,h,2);
  assert.equal(avoidCompactFork(board,w,h,2,g.last,old,root,Infinity),wanted);
  assert.equal(avoidCompactFork(board,w,h,2,g.last,old,root,-Infinity),-1);
  const previous=applyMove(board,old,w,h,1,2,root.masks[2],2).board;
  const next=applyMove(board,wanted,w,h,1,2,root.masks[2],2).board;
  assert.equal(materialScore(previous),materialScore(next));
  assert.equal(reserveMargin(previous,w,h),reserveMargin(next,w,h));
  const trap=g.clone();
  assert.ok(trap.play(col(14),18,2).ok);
  assert.ok(trap.play(col(14),17,1).ok);
  for (const [x,y] of trap.freeCells()) {
    const response=trap.clone();
    assert.ok(response.play(x,y,2).ok);
    assert.ok([13,14,15].some(col0=>{
      const capture=response.clone();
      return capture.play(col(col0),16,1).ok && capture.score.blue-capture.score.red<=12;
    }));
  }
});

test('the compact defense also preserves the red side after reversing colors',()=>{
 const g=new DotsGame(w,h);
 for(const [x,y,c] of f.moves) assert.ok(g.play(x,y,3-c).ok);
 const {board}=buildBoard({...g.snapshot(),you:'red'});
 const root=scanField(board,w,h,1);
 assert.equal(avoidCompactFork(board,w,h,1,g.last,14+18*w,root,Infinity),14+17*w);
});

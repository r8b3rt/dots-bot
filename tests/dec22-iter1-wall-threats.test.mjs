import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, reserveMargin, enclosed, captureMoves } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { preemptTwoGapWall, twoGapRisk } from './support/v6/two-gap-defense-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-iter1-wall-threats.json',import.meta.url)));
for (const fixture of fixtures) for(const mirror of [false,true]) test(`preempt developing wall, ${fixture.game} ply ${fixture.ply}, mirror ${mirror}`,()=> {
  const game=new DotsGame(20,20), red=fixture.side==='red'?1:2;
  const xform=x=>mirror?19-x:x;
  // The actual arena can skip a turn; retain each logged stone's colour.
  for(const [x,y,color] of fixture.moves) assert.ok(game.play(xform(x),y,color).ok);
  const {board}=buildBoard({...game.snapshot(),you:fixture.side});
  const root=scanField(board,20,20,red); const choice=xform(fixture.choice[0])+20*fixture.choice[1];
  const play=i=>applyMove(board,i,20,20,1,2,root.masks[2],red).board;
  const cut=preemptTwoGapWall(board,20,20,red,choice,root,Infinity);
  assert.ok(cut>=0); assert.equal(board[cut],0);
  const old=play(choice),next=play(cut),own=enclosed(next,20,20,1),foe=enclosed(next,20,20,2);
  const before=twoGapRisk(old,20,20,red,Infinity,3),after=twoGapRisk(next,20,20,red,Infinity,3);
  assert.equal(before.peak,fixture.oldPeak); assert.ok(after.peak<=fixture.newPeak);
  assert.ok(after.burden<=before.burden); assert.ok(materialScore(next)>=materialScore(old));
  assert.ok(reserveMargin(next,20,20)>=reserveMargin(old,20,20)-1);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
  assert.equal(captureMoves(next,20,20,2,1,own,red).length,0);
});

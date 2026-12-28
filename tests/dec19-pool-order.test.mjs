import test from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, chooseMove } from '../bot/index.js';
import { scanField, analyzeReserve } from './support/v6/reserve-v6.js';

const invading=[[3,3],[4,3],[5,4],[3,5],[4,5]];
const walls=[[2,3],[1,4],[3,4],[2,5],[0,0]];
for(const [width,height,transform] of [
  [7,7,(x,y)=>[x,y]],
  [14,10,(x,y)=>[10-x,2+y]],
  [10,14,(x,y)=>[1+y,8-x]],
]) {
  test(`pool invasion observes Arena color order on ${width}×${height}`,()=>{
    for(const c of [1,2]) {
      const expected=c===1, game=new DotsGame(width,height);
      for(let i=0;i<5;i++){
        assert.ok(game.play(...transform(...(expected?invading:walls)[i])).ok);
        assert.ok(game.play(...transform(...(expected?walls:invading)[i])).ok);
      }
      if(!expected)assert.ok(game.play(...transform(6,0)).ok);
      const you=expected?'red':'blue', req={...game.snapshot(),you,moveTimeoutMs:800,timeLeftMs:90000};
      assert.equal(game.turn,c);
      assert.deepEqual(game.score,{red:0,blue:0});
      const {board}=buildBoard(req), root=scanField(board,width,height,c);
      const [x,y]=transform(2,4),i=x+y*width;
      const profile=analyzeReserve(board,width,height,c,root);
      assert.equal(root.masks[2][i],1);
      assert.equal(profile.sides[2].invasions.includes(i),expected);
      assert.equal(profile.sides[2].safe.includes(i),!expected);
      const change=applyMove(board,i,width,height,1,2,root.masks[2],c);
      assert.equal(change.selfCaptured,!expected);
      assert.equal(change.captured,Number(expected));
      const reference=game.clone();
      assert.ok(reference.play(x,y).ok);
      assert.equal(Boolean(reference.dead[i]),!expected);
      assert.equal(reference.scoreOf(c),Number(expected));
      const actual=chooseMove(req);
      assert.ok(game.isFree(actual.x,actual.y));
      if(expected)assert.deepEqual(actual,{x,y});
    }
  });
}

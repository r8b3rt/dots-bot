import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, buildBoard, captureMoves, chooseMove, enclosed, materialScore, reserveMargin } from '../bot/index.js';
import { doubleFrontAttack } from '../bot/double-front-v6.js';
import { scanField } from '../bot/reserve-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

const f=JSON.parse(readFileSync(new URL('./fixtures/dec19-double-front.json',import.meta.url)));
for(const [w,h,at] of [[20,20,(x,y)=>[x,y]],[20,20,(x,y)=>[19-x,y]],[24,20,(x,y)=>[x,y]]]){
  test('a proven preparation beats taking one point immediately',t=>{
    const game=new DotsGame(w,h);
    for(const [x,y,c] of f.moves) assert.ok(game.play(...at(x,y),c).ok);
    const req={...game.snapshot(),you:'red',timeLeftMs:900000,moveTimeoutMs:1600};
    const {board}=buildBoard(req), root=scanField(board,w,h,1);
    const i=([x,y])=>{const [a,b]=at(x,y);return b*w+a;};
    const play=(p,j,c)=>applyMove(p,j,w,h,c,3-c,undefined,1).board;
    assert.equal(root.captures[1][0].count,1);
    assert.equal(root.captures[2].length,0);
    assert.equal(doubleFrontAttack(board,w,h,1,root,-Infinity),-1);
    const choice=doubleFrontAttack(board,w,h,1,root,Infinity);
    assert.equal(choice,i(f.prepare));
    const after=play(board,choice,1), take=play(board,i(f.take),1);
    assert.ok(reserveMargin(after,w,h)>=reserveMargin(take,w,h));
    const floor=p=>{
      let value=Infinity;
      for(let j=0;j<p.length;j++){
        if(p[j])continue;
        const reply=play(p,j,2), mask=enclosed(reply,w,h,2);
        let best=materialScore(reply);
        for(const {index} of captureMoves(reply,w,h,1,2,mask,1)){
          best=Math.max(best,materialScore(play(reply,index,1)));
        }
        value=Math.min(value,best);
      }
      return value;
    };
    assert.ok(floor(after)>=floor(take)+6);
    t.mock.method(performance,'now',()=>0);
    const [x,y]=at(...f.prepare);
    assert.deepEqual(chooseMove(req),{x,y});
  });
}

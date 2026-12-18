import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, buildBoard, captureMoves, chooseMove, enclosed, materialScore, reserveMargin } from '../bot/index.js';
import { forcesLadderLoss, makeLadderReplies } from '../bot/ladder-certificate-v6.js';
import { proveForkGain } from '../bot/fork-defense.js';
import { DotsGame } from './support/arena-reference.mjs';

const f=JSON.parse(readFileSync(new URL('./fixtures/dec19-ladder-certificate.json',import.meta.url)));
for(const at of [(x,y)=>[x,y],(x,y)=>[19-x,y],(x,y)=>[y,x]]){
  test('the apparent direct block opens a certified losing ladder', t=>{
    const game=DotsGame.fromMoves(20,20,f.moves.map(m=>at(...m)));
    const req={...game.snapshot(),you:'red',timeLeftMs:900000,moveTimeoutMs:1600};
    const {board,width:w,height:h}=buildBoard(req);
    const i=([x,y])=>{const [a,b]=at(x,y);return b*w+a;};
    const play=(p,j,c)=>applyMove(p,j,w,h,c,3-c,undefined,1).board;
    const direct=play(board,i(f.direct),1), prepared=play(direct,i(f.setup),2);
    const own=enclosed(prepared,w,h,1);
    const ends=captureMoves(prepared,w,h,2,1,own,1).map(m=>m.index);
    const target=materialScore(board)-4;
    assert.equal(forcesLadderLoss(prepared,w,h,1,ends,target,Infinity),true);
    assert.ok(proveForkGain(prepared,2,ends,play,Infinity,4)>=4);
    assert.equal(forcesLadderLoss(prepared,w,h,1,ends,target,-Infinity),false);
    const alternative=play(board,i(f.safe),1), probe=makeLadderReplies(alternative,w,h,1);
    assert.ok(reserveMargin(alternative,w,h)>=reserveMargin(direct,w,h));
    for(let j=0;j<board.length;j++){
      if(alternative[j])continue;
      const actual=play(alternative,j,2), observed=probe(j);
      assert.deepEqual(observed.board,actual);
      assert.equal(observed.score,materialScore(actual));
      assert.deepEqual(observed.ours,enclosed(actual,w,h,1));
    }
    t.mock.method(performance,'now',()=>0);
    const choice=chooseMove(req);
    const valid=[f.safe,[4,5]].map(m=>at(...m));
    assert.ok(valid.some(([x,y])=>x===choice.x&&y===choice.y),JSON.stringify(choice));
  });
}

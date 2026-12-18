import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, buildBoard, captureMoves, enclosed, materialScore, reserveMargin } from '../bot/index.js';
import { earlyGapBlock } from '../bot/early-gap-v6.js';
import { scanField } from '../bot/reserve-v6.js';
import { proveForkGain } from '../bot/fork-defense.js';
import { DotsGame } from './support/arena-reference.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/dec19-early-gap.json',import.meta.url)));
for (const [width,height,at] of [
  [20,20,(x,y)=>[x,y]], [20,20,(x,y)=>[19-x,y]], [23,20,(x,y)=>[y+2,x]],
]) {
  test('interrupts the early split without sacrificing material or reserve', () => {
    const game = DotsGame.fromMoves(width,height,fixture.moves.map(m=>at(...m)));
    const req = {...game.snapshot(),you:'blue'};
    const {board}=buildBoard(req);
    const [x,y]=at(...fixture.block), index=y*width+x;
    const red=2, scan=scanField(board,width,height,red);
    assert.deepEqual(scan.captures.slice(1).map(x=>x.length),[0,0]);
    assert.equal(earlyGapBlock(board,width,height,red,scan,req.last,-Infinity),-1);
    assert.equal(earlyGapBlock(board,width,height,red,scan,req.last,Infinity),index);
    const next=applyMove(board,index,width,height,1,2,scan.masks[2],red).board;
    assert.equal(materialScore(next),materialScore(board));
    assert.ok(reserveMargin(next,width,height)>=reserveMargin(board,width,height));
    const historical=game.clone();
    assert.ok(historical.play(...at(...fixture.previous)).ok);
    assert.ok(historical.play(x,y).ok);
    const prepared=buildBoard({...historical.snapshot(),you:'blue'}).board;
    const ends=captureMoves(prepared,width,height,2,1,enclosed(prepared,width,height,1),red).map(m=>m.index);
    const play=(b,i,c)=>applyMove(b,i,width,height,c,3-c,undefined,red).board;
    assert.equal(proveForkGain(prepared,2,ends,play,Infinity,6),6);
  });
}

test('the proof can finish within its own slice without extending a missed scout', () => {
  const request = {...DotsGame.fromMoves(20,20,fixture.moves).snapshot(),you:'blue'};
  const {board}=buildBoard(request),scan=scanField(board,20,20,2);
  const old=Object.getOwnPropertyDescriptor(performance,'now');
  let tick=0;
  Object.defineProperty(performance,'now',{configurable:true,value:()=>++tick});
  try {
    assert.equal(earlyGapBlock(board,20,20,2,scan,request.last,2,5000),-1);
    tick=0;
    assert.equal(earlyGapBlock(board,20,20,2,scan,request.last,200,210),-1);
    tick=0;
    assert.equal(earlyGapBlock(board,20,20,2,scan,request.last,200,1200),12*20+16);
  } finally {
    if(old)Object.defineProperty(performance,'now',old);
    else delete performance.now;
  }
});

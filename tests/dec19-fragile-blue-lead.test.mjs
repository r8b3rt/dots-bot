import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, reserveMargin } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { frontierDefense } from './support/v6/frontier-defense-v6.js';
import { proveForkGain } from './support/v6/fork-defense.js';

const {moves} = JSON.parse(readFileSync(new URL('./fixtures/dec19-fragile-blue-lead.json', import.meta.url)));

for (const [w,h,at] of [[20,20,(x,y)=>[x,y]],[20,20,(x,y)=>[19-x,y]],[23,21,(x,y)=>[y+2,x+1]]]) {
  test(`a proved two-point fork matters when blue leads by one (${w}×${h})`, () => {
    const g = new DotsGame(w,h);
    for (const [x,y,c] of moves) assert.ok(g.play(...at(x,y),c).ok);
    const idx = (x,y) => {const [a,b]=at(x,y); return a+b*w;};
    const {board}=buildBoard({...g.snapshot(),you:'blue'});
    const root=scanField(board,w,h,2);
    const play=(p,i,c)=>applyMove(p,i,w,h,c,3-c,undefined,2).board;
    const distant=idx(15,8), cut=idx(6,15);
    const pending=play(play(board,distant,1),cut,2);
    const endings=scanField(pending,w,h,2).captures[2].map(x=>x.index);
    assert.ok(endings.length>=2);
    assert.equal(materialScore(board),1);
    assert.equal(proveForkGain(pending,2,endings,play,Infinity,2),2);
    assert.equal(frontierDefense(board,w,h,2,g.last,distant,root,-Infinity),-1);
    assert.equal(frontierDefense(board,w,h,2,g.last,distant,root,Infinity),cut);
    const saved=play(board,cut,1);
    assert.equal(saved[cut],1);
    assert.ok(reserveMargin(saved,w,h)>=reserveMargin(board,w,h));
    assert.deepEqual(scanField(saved,w,h,2).captures[2],[]);
  });
}

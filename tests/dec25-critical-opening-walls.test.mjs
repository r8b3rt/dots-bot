import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk,guardCriticalOpeningWall} from './support/v6/two-gap-defense-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec25-critical-opening-walls.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('critical opening wall '+f.game+'/'+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const request={...g.snapshot(),you:f.side,moveNo:f.ply,moveTimeoutMs:2000,timeLeftMs:900000};
  const {board}=buildBoard(request),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  assert.ok(twoGapRisk(board,20,20,red,Infinity,6).peak>=6);
  assert.equal(guardCriticalOpeningWall(board,20,20,red,root,0),-1);
  const check=i=>{
    assert.ok(i>=0&&board[i]===0);
    const save=applyMove(board,i,20,20,1,2,root.masks[2],red).board;
    assert.ok(materialScore(save)>=materialScore(board));
    assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
    assert.equal(captureMoves(save,20,20,2,1,enclosed(save,20,20,1),red).length,0);
    assert.equal(twoGapRisk(save,20,20,red,Infinity,4).peak,0);
  };
  check(guardCriticalOpeningWall(board,20,20,red,root,Infinity));
  t.mock.method(performance,'now',()=>0);
  const m=chooseMove(request);
  check(m.x+20*m.y);
});

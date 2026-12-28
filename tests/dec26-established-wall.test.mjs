import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed,chooseMove} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardEarlyReserveGap,guardDevelopingThreeGapWall} from './support/v6/zero-concession-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-established-wall.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('established reserve wall '+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const last=[xf(f.last[0]),f.last[1]],req={...g.snapshot(),you:f.side,moveNo:f.ply,last,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=2,root=scanField(board,20,20,red);
  const fn=f.ply<100?guardEarlyReserveGap:guardDevelopingThreeGapWall;
  assert.equal(fn(board,20,20,red,root,0,last),-1);
  const i=fn(board,20,20,red,root,Infinity,last);
  if(f.ply===84||f.ply===150){assert.equal(i,-1);return;}
  assert.ok(i>=0&&!board[i]);
  const play=(b,j,c)=>applyMove(b,j,20,20,c,3-c,undefined,red).board;
  const save=play(board,i,1),old=xf(f.old[0])+20*f.old[1],risk=(b,n)=>twoGapRisk(b,20,20,red,Infinity,n,true),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  assert.equal(save[i],1);assert.equal(loss(save),loss(board));assert.ok(materialScore(save)>=materialScore(board));assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(captureMoves(save,20,20,2,1,own,red).length,0);
  if(f.ply===86){assert.equal(i,xf(7)+15*20);assert.equal(risk(save,1).peak,0);assert.equal(risk(board,1).peak,1);}
  else{let danger=false;const prior=play(board,old,1);for(const j of root.free){if(!prior[j]){const prep=play(prior,j,2);if(prep[j]===2&&risk(prep,4).peak>=4)danger=true;}if(!save[j]){const prep=play(save,j,2);if(prep[j]===2){assert.equal(loss(prep),loss(save));assert.equal(risk(prep,4).peak,0);}}}assert.ok(danger);}
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

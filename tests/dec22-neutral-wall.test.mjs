import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {guardNeutralWall} from './support/v6/zero-concession-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-neutral-wall.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('neutral wall '+f.ply+' mirrored '+mirror,()=>{
  const game=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(game.play(xf(x),y,c).ok);
  const last=[xf(f.last[0]),f.last[1]],req={...game.snapshot(),you:'red',last,timeLeftMs:900000,moveTimeoutMs:5000};
  const {board}=buildBoard(req),root=scanField(board,20,20,1),cut=guardNeutralWall(board,20,20,1,last,root,Infinity);
  assert.equal(guardNeutralWall(board,20,20,1,last,root,0),-1);
  if(f.cut<0){assert.equal(cut,-1);return;}
  assert.equal(cut,xf(f.cut%20)+20*Math.floor(f.cut/20));
  const next=applyMove(board,cut,20,20,1,2,undefined,1).board;
  assert.equal(materialScore(next),0);assert.ok(reserveMargin(next,20,20)>=reserveMargin(board,20,20));
  const ours=enclosed(next,20,20,1),theirs=enclosed(next,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!ours[j]||theirs[j])));
  assert.equal(captureMoves(next,20,20,2,1,ours,1).length,0);
  assert.equal(twoGapRisk(next,20,20,1,Infinity,1).peak,2);
  assert.deepEqual(chooseMove(req),{x:cut%20,y:Math.floor(cut/20)});
});

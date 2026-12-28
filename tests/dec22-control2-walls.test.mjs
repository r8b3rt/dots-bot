import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {guardEstablishedReserve,preemptThreeGapWall} from './support/v6/zero-concession-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-control2-walls.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('control2 wall '+f.game+'/'+f.ply+' mirrored '+mirror,()=>{
  const game=new DotsGame(20,20),red=f.side==='red'?1:2,xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(game.play(xf(x),y,c).ok);
  const {board}=buildBoard({...game.snapshot(),you:f.side}),root=scanField(board,20,20,red),choice=xf(f.choice[0])+20*f.choice[1];
  const fn=end=>f.kind==='reserve'?guardEstablishedReserve(board,20,20,red,choice,root,end):preemptThreeGapWall(board,20,20,red,[xf(f.last[0]),f.last[1]],choice,root,end);
  const cut=fn(Infinity);
  if(f.cut<0){assert.equal(cut,-1);return;}
  assert.ok(cut>=0&&cut!==choice);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const old=play(board,choice,1), next=play(board,cut,1);
  assert.equal(next[cut],1);
  assert.ok(materialScore(next)>=materialScore(old));
  assert.ok(reserveMargin(next,20,20)>=reserveMargin(board,20,20));
  assert.ok(reserveMargin(next,20,20)>=reserveMargin(old,20,20)-(f.game===43?1:0));
  const own=enclosed(next,20,20,1),foe=enclosed(next,20,20,2);
  assert.equal(captureMoves(next,20,20,2,1,own,red).length,0);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
  assert.equal(twoGapRisk(next,20,20,red,Infinity,1).peak,0);
  if(f.kind==='wall'){const enemy=f.game===43?57:21,i=xf(enemy%20)+20*Math.floor(enemy/20);
    assert.ok(twoGapRisk(play(old,i,2),20,20,red,Infinity,1).peak>=4);
    if(!next[i])assert.ok(twoGapRisk(play(next,i,2),20,20,red,Infinity,1).peak<4);}
  else assert.equal(twoGapRisk(old,20,20,red,Infinity,1).peak,1);
  assert.equal(fn(0),-1);
});
for(const f of fixtures.filter(f=>f.cut>=0))test('integrated control2 wall '+f.game+'/'+f.ply,t=>{
  t.mock.method(performance,'now',()=>0);
  const game=new DotsGame(20,20);for(const m of f.moves)assert.ok(game.play(...m).ok);
  assert.deepEqual(chooseMove({...game.snapshot(),you:f.side,last:f.last,timeLeftMs:900000,moveTimeoutMs:5000}),{x:f.cut%20,y:Math.floor(f.cut/20)});
});

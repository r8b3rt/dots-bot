import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardOpeningDoubleFork,guardDevelopingThreeGapWall,guardSettledIsolatedFork,provesConcessionFork} from './support/v6/zero-concession-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-developing-wall-defense.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('developing wall '+f.game+'/'+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,moveNo:f.ply,last:[xf(f.last[0]),f.last[1]],moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,20,20,c,3-c,enclosed(b,20,20,3-c),red);
  const risk=(b,n)=>twoGapRisk(b,20,20,red,Infinity,n,true),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  const fn=f.ply===111?guardDevelopingThreeGapWall:f.ply===78?guardOpeningDoubleFork:guardSettledIsolatedFork;
  assert.equal(fn(board,20,20,red,root,0),-1);
  const i=fn(board,20,20,red,root,Infinity);assert.ok(i>=0&&!board[i]);
  const save=play(board,i,1),old=xf(f.old[0])+20*f.old[1];
  assert.equal(save[i],1);assert.ok(materialScore(save)>=materialScore(board));assert.equal(loss(save),loss(board));assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(caps(save,2).length,0);
  if(f.ply===111){
    const prior=play(board,old,1);let danger=false;
    for(const j of root.free){if(!prior[j]){const prep=play(prior,j,2);if(prep[j]===2&&risk(prep,8).peak>=8)danger=true;}
      if(!save[j]){const prep=play(save,j,2);if(prep[j]===2){assert.equal(loss(prep),loss(save));assert.equal(risk(prep,8).peak,0);}}
    }
    assert.ok(danger);
  }else{
    const before=risk(board,1),after=risk(save,1);assert.ok(after.peak<before.peak);assert.ok(after.burden<before.burden);
    const prep=play(board,i,2);assert.equal(provesConcessionFork(prep,caps(prep,2),20,20,red,loss(board),Infinity),true);
  }
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

// A deterministic simulated deadline, not a machine-speed assertion. The
// older ordering spends the same clock on generic walls and picks 95; the
// priority proof must finish in time and preserve every existing reserve.
test('quiet developing wall completes under a constrained simulated clock',t=>{
  const f=fixtures.find(f=>f.ply===111),g=new DotsGame(20,20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(x,y,c).ok);
  const req={...g.snapshot(),you:f.side,moveNo:f.ply,last:f.last,moveTimeoutMs:5000,timeLeftMs:900000};
  const previous=process.env.MAX_RESPONSE_TIME_MS;
  process.env.MAX_RESPONSE_TIME_MS='500';
  let tick=0;
  t.mock.method(performance,'now',()=>tick+=0.005);
  try{
    const m=chooseMove(req);
    assert.equal(m.x+20*m.y,92);
    assert.ok(tick<500);
  }finally{
    if(previous===undefined)delete process.env.MAX_RESPONSE_TIME_MS;
    else process.env.MAX_RESPONSE_TIME_MS=previous;
  }
});

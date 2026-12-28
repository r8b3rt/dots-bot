import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardSparseIsolatedFork,guardDeferredForkCapture,provesConcessionFork} from './support/v6/zero-concession-v6.js';
import {proveForkGain} from './support/v6/fork-defense.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-stable-fork-defense.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('stable fork defense '+f.game+'/'+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,moveNo:f.ply,last:[xf(f.last[0]),f.last[1]],moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,20,20,c,3-c,enclosed(b,20,20,3-c),red);
  const risk=(b,n)=>twoGapRisk(b,20,20,red,Infinity,n),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  const old=xf(f.old[0])+20*f.old[1];
  if(f.ply<=30){assert.ok(caps(play(board,old,1),1)[0].count>=2);assert.equal(guardSparseIsolatedFork(board,20,20,red,old,root,Infinity),-1);return;}
  const sparse=f.ply<40,baseline=sparse?xf(11)+20*14:old;
  const guard=d=>sparse?guardSparseIsolatedFork(board,20,20,red,baseline,root,d):guardDeferredForkCapture(board,20,20,red,root,d);
  assert.equal(guard(0),-1);const i=guard(Infinity);assert.ok(i>=0&&!board[i]);
  const save=play(board,i,1),prior=play(board,baseline,1),before=risk(board,sparse?1:3),after=risk(save,sparse?1:3);
  assert.equal(save[i],1);assert.ok(materialScore(save)>=materialScore(board));assert.equal(loss(save),loss(board));
  assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(caps(save,2).length,0);assert.ok(after.peak<=before.peak);assert.ok(after.burden*2<=before.burden);
  const prep=play(board,i,2);assert.equal(provesConcessionFork(prep,caps(prep,2),20,20,red,loss(board),Infinity),true);
  if(sparse){assert.equal(before.burden,2);assert.equal(after.peak,0);assert.ok(risk(prior,1).peak>0);assert.equal(caps(prior,1).length,0);}
  else{const gain=root.captures[1][0].count;assert.ok(gain>=4);const attacks=caps(save,1).filter(x=>x.count>=gain);assert.ok(attacks.length>=2);assert.equal(proveForkGain(save,1,attacks.map(x=>x.index),play,Infinity,gain),gain);assert.ok(!after.alarms.some(x=>x.endings.length>=2));}
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

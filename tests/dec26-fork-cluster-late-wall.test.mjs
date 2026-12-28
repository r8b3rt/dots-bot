import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardEarlyForkCluster,guardLateThreeGapWall,provesConcessionFork} from './support/v6/zero-concession-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-fork-cluster-late-wall.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('reserve-preserving defense '+f.game+'/'+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,moveNo:f.ply,last:[xf(f.last[0]),f.last[1]],moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const caps=(b,c)=>captureMoves(b,20,20,c,3-c,enclosed(b,20,20,3-c),red);
  const risk=(b,n)=>twoGapRisk(b,20,20,red,Infinity,n);
  const conceded=b=>b.reduce((n,x)=>n+Number(x===3),0);
  const late=f.ply>100,guard=late?d=>guardLateThreeGapWall(board,20,20,red,root,req.last,d):d=>guardEarlyForkCluster(board,20,20,red,root,d);
  assert.equal(guard(0),-1);
  const i=guard(Infinity);assert.ok(i>=0&&!board[i]);
  const save=play(board,i,1),old=play(board,xf(f.old[0])+20*f.old[1],1);
  assert.equal(save[i],1);assert.ok(materialScore(save)>=materialScore(board));
  assert.equal(conceded(save),conceded(board));assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(caps(save,2).length,0);
  const before=risk(board,1),after=risk(save,1);
  assert.ok(after.peak<=before.peak);assert.ok(after.burden<=before.burden);
  if(late){
    let threat=false;for(const j of root.free){if(!old[j]){const p=play(old,j,2);if(p[j]===2&&risk(p,5).peak>=5)threat=true;}if(!save[j]){const p=play(save,j,2);if(p[j]===2){assert.equal(conceded(p),conceded(board));assert.equal(risk(p,5).peak,0);}}}assert.ok(threat);
  }else{
    const count=r=>r.alarms.filter(x=>x.endings.length>=2).length;
    assert.ok(count(before)>=3);assert.ok(count(after)<=count(before)-2);assert.ok(after.burden<=before.burden-2);
    const bad=play(old,i,2);assert.equal(provesConcessionFork(bad,caps(bad,2),20,20,red,conceded(board),Infinity),true);
  }
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

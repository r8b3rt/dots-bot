import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed,chooseMove} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardOpeningPressure} from './support/v6/zero-concession-v6.js';
import {proveForkGain} from './support/v6/fork-defense.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-stable-pressure.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test('stable opening pressure '+f.game+'/'+f.ply+' mirrored '+mirror,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,moveNo:f.ply,last:[xf(f.last[0]),f.last[1]],moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const d=()=>guardOpeningPressure(board,20,20,red,root,Infinity);
  assert.equal(guardOpeningPressure(board,20,20,red,root,0),-1);
  if(f.ply<65){assert.equal(d(),-1);return;}
  const i=d();assert.equal(i,xf(8)+15*20);
  const play=(b,j,c)=>applyMove(b,j,20,20,c,3-c,undefined,red).board,swap=b=>b.map(x=>[0,2,1,4,3][x]);
  const save=play(board,i,1),risk=(b)=>twoGapRisk(b,20,20,red,Infinity,1,true),atk=b=>twoGapRisk(swap(b),20,20,3-red,Infinity,5,true);
  assert.equal(save[i],1);assert.equal(materialScore(save),materialScore(board));assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  assert.ok(risk(save).peak<=risk(board).peak);assert.ok(risk(save).burden<=risk(board).burden);
  assert.equal(captureMoves(save,20,20,2,1,enclosed(save,20,20,1),red).length,0);
  const before=atk(board),after=atk(save);assert.ok(before.alarms.every(a=>a.endings.every(e=>after.alarms.some(x=>x.index===a.index&&x.endings.some(y=>y.index===e.index&&y.count>=e.count)))));assert.ok(after.burden>=before.burden+20);
  let proved=0;for(const a of after.alarms.filter(x=>x.endings.length>=2)){const prep=play(save,a.index,1);if(proveForkGain(prep,1,a.endings.map(e=>e.index),play,Infinity,5)===5)proved++;}assert.ok(proved>=2);
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

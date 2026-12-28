import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,enclosed,materialScore,reserveMargin} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {enclosureCuts} from './support/v6/frontier-cut-v6.js';
import {guardContourTempo} from './support/v6/contour-tempo-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-contour-tempo.json',import.meta.url)));
const danger=plans=>Math.max(0,...plans.map(p=>p.count/(p.cut.length-.5)));
for(const f of fixtures)for(const mirrored of [false,true])test(`contour tempo ${f.game}/${f.ply} mirror=${mirrored}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirrored?19-x:x,idx=i=>xf(i%20)+20*Math.floor(i/20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=i=>applyMove(board,i,20,20,1,2,undefined,red).board;
  const choice=idx(f.old),old=play(choice);
  assert.equal(guardContourTempo(board,20,20,red,choice,root,req.last,0),-1);
  const cut=guardContourTempo(board,20,20,red,choice,root,req.last,Infinity);
  if(f.ply===77&&f.side==="red"){assert.equal(cut,-1);return;} // keep the existing forcing attack
  assert.ok(cut>=0);
  if(!mirrored)assert.equal(cut,f.expected);
  const save=play(cut);
  assert.equal(save[cut],1);assert.ok(materialScore(save)>=materialScore(old));
  assert.ok(reserveMargin(save,20,20)>=reserveMargin(old,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
  assert.equal(scanField(save,20,20,red).captures[2].length,0);
  const a=twoGapRisk(old,20,20,red,Infinity,3,true),b=twoGapRisk(save,20,20,red,Infinity,3,true);
  assert.ok(b.peak<=a.peak&&b.burden<=a.burden);
  assert.ok(danger(enclosureCuts(save,20,20,red,Infinity,5,3))<=danger(enclosureCuts(old,20,20,red,Infinity,5,3))+.001);
  if(f.side==='blue'&&f.ply===18)assert.ok(scanField(save,20,20,red).captures[1][0].count>=2);
});
test('entry point actively counters the four-dot opening ring',t=>{
  for(const f of fixtures.filter(f=>f.side==='blue')){
    const g=new DotsGame(20,20);for(const [x,y,c] of f.moves)g.play(x,y,c);
    const req={...g.snapshot(),you:f.side,last:f.last,moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
    const m=chooseMove(req);assert.equal(m.x+20*m.y,f.expected);
  }
});

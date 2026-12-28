import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardDevelopingThreeGapWall,guardQuietPairedGap} from './support/v6/zero-concession-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-sequential-round1.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test(`sequential replay ${f.game}/${f.ply} mirrored ${mirror}`,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x,idx=i=>xf(i%20)+20*Math.floor(i/20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const risk=b=>twoGapRisk(b,20,20,red,Infinity,1,true),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  const old=xf(f.old[0])+20*f.old[1];
  const expected=f.ply===113?[72]:f.ply===142?[274,293]:f.ply===152?[91]:[30,51];
  let i;
  if(f.ply===113){assert.equal(guardDevelopingThreeGapWall(board,20,20,red,root,0,req.last),-1);i=guardDevelopingThreeGapWall(board,20,20,red,root,Infinity,req.last);}
  else if(f.ply!==152){assert.equal(guardQuietPairedGap(board,20,20,red,old,root,0),-1);i=guardQuietPairedGap(board,20,20,red,old,root,Infinity);}
  else i=idx(91);
  assert.ok(expected.map(idx).includes(i));
  const save=play(board,i,1),prior=play(board,old,1);
  assert.equal(save[i],1);assert.equal(loss(save),loss(board));assert.ok(materialScore(save)>=materialScore(board));assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(scanField(save,20,20,red).captures[2].length,0);
  if(f.ply===113){
    let dangerous=false;
    for(const j of root.free){if(!prior[j]){const prep=play(prior,j,2);if(prep[j]===2&&twoGapRisk(prep,20,20,red,Infinity,8,true).peak>=8)dangerous=true;}
      if(save[j])continue;const prep=play(save,j,2);if(prep[j]!==2)continue;
      assert.equal(loss(prep),loss(save));const r=twoGapRisk(prep,20,20,red,Infinity,8,true);if(!r.peak)continue;
      const opts=new Set(r.alarms.flatMap(a=>[a.index,...a.endings.map(e=>e.index)]));
      assert.ok([...opts].some(k=>{if(prep[k])return false;const b=play(prep,k,1);return b[k]===1&&loss(b)===loss(save)&&reserveMargin(b,20,20)>=reserveMargin(board,20,20)&&!scanField(b,20,20,red).captures[2].length&&!twoGapRisk(b,20,20,red,Infinity,8,true).peak;}));
    }
    assert.ok(dangerous);
  }else if(f.ply!==152){assert.ok(risk(save).peak<risk(prior).peak);assert.ok(risk(save).burden<risk(prior).burden);}
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.ok(expected.map(idx).includes(m.x+20*m.y));
});

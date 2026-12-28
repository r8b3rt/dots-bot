import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {guardTiedFrontier} from './support/v6/zero-concession-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-sequential-d06.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test(`prevent long early enclosure ${f.game}/${f.ply} mirrored ${mirror}`,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x,idx=i=>xf(i%20)+20*Math.floor(i/20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const risk=b=>twoGapRisk(b,20,20,red,Infinity,1,true),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  assert.equal(guardTiedFrontier(board,20,20,red,root,req.last,0),-1);
  const i=guardTiedFrontier(board,20,20,red,root,req.last,Infinity);
  if(!f.expected.length){assert.equal(i,-1);return;} // a single blockable line must not derail the existing opening
  assert.ok(f.expected.map(idx).includes(i));
  const save=play(board,i,1);assert.equal(save[i],1);assert.equal(loss(save),loss(board));assert.ok(materialScore(save)>=materialScore(board));
  assert.ok(reserveMargin(save,20,20)>=reserveMargin(board,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(scanField(save,20,20,red).captures[2].length,0);
  const a=risk(board),b=risk(save);assert.ok(b.peak<=a.peak);assert.ok(b.burden<=a.burden);
  // Exhaustively check every legal enemy preparation, not just the local
  // candidates used to recognize the initial threat.
  for(const j of root.free){if(save[j])continue;const p=play(save,j,2);if(p[j]!==2)continue;
    assert.equal(twoGapRisk(p,20,20,red,Infinity,5,true).peak,0);}
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+20*m.y,i);
});

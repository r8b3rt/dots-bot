import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, enclosed, materialScore, reserveMargin, captureMoves } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { anchorDistances, strategicContours, flip } from './support/v6/strategic-contours-v6.js';
import { contourHorizonValue } from './support/v6/contour-horizon-v6.js';
import { develop } from './support/v6/development-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-development.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test(`development ${f.id}/${f.ply} mirrored ${mirror}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const old=xf(f.old%20)+20*Math.floor(f.old/20),red=f.you==='red'?1:2;
  const {board:b}=buildBoard({...g.snapshot(),you:f.you}),root=scanField(b,20,20,red);
  assert.equal(develop(b,20,20,red,old,root,0),-1);
  const i=develop(b,20,20,red,old,root,Infinity);
  assert.equal(i>=0,f.expect);
  if(i<0)return;
  const play=k=>applyMove(b,k,20,20,1,2,undefined,red).board;
  const baseline=play(old),a=play(i),o=enclosed(a,20,20,1),e=enclosed(a,20,20,2);
  assert.notEqual(i,old); assert.equal(b[i],0); assert.equal(a[i],1);
  assert.ok(materialScore(a)>=materialScore(baseline));
  assert.ok(reserveMargin(a,20,20)>=reserveMargin(baseline,20,20));
  assert.equal(captureMoves(a,20,20,2,1,o,red).length,0);
  for(const before of [b,baseline]){
    const own=enclosed(before,20,20,1),foe=enclosed(before,20,20,2);
    assert.ok(!own.some((v,j)=>v&&!foe[j]&&!before[j]&&j!==i&&(!o[j]||e[j])));
  }
  const debt=p=>{const d=anchorDistances(p,20,20,1);return d.reduce((s,v,j)=>s+(p[j]===1?Math.min(16,v):0),0);};
  const profile=p=>({d:contourHorizonValue(strategicContours(p,20,20,red,Infinity,9,2),p,20,20,1).value,a:contourHorizonValue(strategicContours(flip(p),20,20,3-red,Infinity,9,2),p,20,20,2).value});
  const before=profile(baseline),after=profile(a);
  assert.ok(after.d<=before.d+.4);assert.ok(after.a>=before.a-.8);
  assert.ok(after.d-.8*after.a+.07*debt(a)<before.d-.8*before.a+.07*debt(baseline)-.5);
});

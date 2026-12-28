import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,enclosed,materialScore,reserveMargin,captureMoves} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {anchorDistances,strategicContours} from './support/v6/strategic-contours-v6.js';
import {contourHorizonValue,inspectHorizon,chooseHorizon,guardGroundedLead} from './support/v6/contour-horizon-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-contour-horizon.json',import.meta.url)));
const rebuild=(f,mirror)=>{const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);return{g,old:xf(f.old%20)+20*Math.floor(f.old/20)};};
test('Distinct completion routes increase urgency without counting the same victim twice',()=>{
  const b=new Uint8Array(100);b[44]=1;b[45]=1;
  const a={count:2,cut:[34,35],victims:[44,45]},z={...a,cut:[54,55]};
  const only=contourHorizonValue([a],b,10,10,1),same=contourHorizonValue([a,a],b,10,10,1),both=contourHorizonValue([a,z],b,10,10,1);
  assert.equal(only.value,same.value);assert.equal(only.burden,both.burden);assert.ok(both.fork>0&&both.value>only.value);
});
for(const f of fixtures)for(const mirror of [false,true])test(`contour horizon ${f.id}/${f.ply} mirrored ${mirror}`,()=>{
  const {g,old}=rebuild(f,mirror),{board:b}=buildBoard({...g.snapshot(),you:f.you}),red=f.you==='red'?1:2,root=scanField(b,20,20,red);
  const p=inspectHorizon(b,20,20,red,root,Infinity),i=chooseHorizon(b,20,20,red,old,root,p,Infinity),j=guardGroundedLead(b,20,20,red,old,root,Infinity);
  assert.equal(chooseHorizon(b,20,20,red,old,root,p,0),-1);assert.equal(guardGroundedLead(b,20,20,red,old,root,0),-1);
  assert.equal(i>=0,f.expectHorizon);assert.equal(j>=0,f.expectGrounded);
  const move=i>=0?i:j;if(move<0)return;
  const play=k=>applyMove(b,k,20,20,1,2,undefined,red).board;
  const prev=play(old),a=play(move),o=enclosed(a,20,20,1),e=enclosed(a,20,20,2);
  assert.ok(!b[move]);assert.equal(a[move],1);
  assert.ok(materialScore(a)>=materialScore(prev));assert.ok(reserveMargin(a,20,20)>=reserveMargin(prev,20,20));
  assert.equal(captureMoves(a,20,20,2,1,o,red).length,0);
  assert.ok(!root.masks[1].some((v,k)=>v&&!root.masks[2][k]&&!b[k]&&k!==move&&(!o[k]||e[k])));
  if(j>=0){assert.equal(anchorDistances(a,20,20,1)[move],0);const ap=strategicContours(a,20,20,red,Infinity,3,2);assert.ok(!ap.some(q=>q.victims.includes(move)));}
});

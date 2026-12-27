import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, chooseMove, applyMove, materialScore, reserveMargin, enclosed, captureMoves } from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-proof-preservation.json',import.meta.url)));
for(const f of fixtures) for(const mirror of [false,true]) test(`preserve protected decision ${f.id}/${f.ply} mirrored ${mirror}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves) assert.ok(g.play(xf(x),y,c).ok);
  const r={...g.snapshot(),you:f.you,moveNo:f.ply,timeLeftMs:900000,moveTimeoutMs:1950};
  const {board:b}=buildBoard(r),red=f.you==='red'?1:2;
  let checkpoint,proof,stage;
  const selected=chooseMove(r,{checkpoint:m=>{checkpoint=m;},onProof:()=>{proof=checkpoint;},onDecision:s=>{stage=s;}});
  const i=selected.x+selected.y*20;assert.equal(b[i],0);assert.ok(g.play(selected.x,selected.y,red).ok);
  if(stage==='proof-retained'){
    assert.ok(proof);assert.deepEqual(selected,proof);
    const a=applyMove(b,i,20,20,1,2,undefined,red).board;
    assert.ok(materialScore(a)>=materialScore(b));assert.ok(reserveMargin(a,20,20)>=reserveMargin(b,20,20));
    assert.equal(captureMoves(a,20,20,2,1,enclosed(a,20,20,1),red).length,0);
  }
  if(f.id===934&&!mirror){assert.equal(stage,'proof-retained');assert.equal(i,190);assert.notEqual(i,f.old);}
  if(f.id===937&&!mirror){assert.equal(i,f.old);}
});

test('worker returns protected strategy separately from public coordinates',async()=>{
  const {computeMove}=await import('../server/compute-move.js');
  const f=fixtures.find(x=>x.id===934&&x.ply===18),g=new DotsGame(20,20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(x,y,c).ok);
  const request={...g.snapshot(),you:f.you,moveNo:f.ply,timeLeftMs:900000,moveTimeoutMs:2000};
  let tag;const move=await computeMove(request,new AbortController().signal,performance.now(),s=>{tag=s;});
  assert.deepEqual(move,{x:10,y:9});assert.equal(tag,'proof-retained');
});

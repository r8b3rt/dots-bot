import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { applyMove, buildBoard, enclosed, materialScore, reserveMargin, captureMoves } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { anchorDistances } from './support/v6/strategic-contours-v6.js';
import { emptyCuts } from './support/v6/empty-contours-v6.js';
import { inspectPoolRace, choosePoolRace } from './support/v6/pool-race-v6.js';

for (const color of [1, 2]) for (const [w,h] of [[20,20],[23,17]]) test(`exact prospective empty contours ${color} ${w}x${h}`, () => {
  const b = new Uint8Array(w*h), holes = [5*w+8,12*w+10,9*w+5];
  for(let y=5;y<=12;y++) for(let x=5;x<=12;x++) if(x===5||x===12||y===5||y===12) b[x+y*w]=color;
  for(const i of holes) b[i]=0;
  assert.equal(emptyCuts(b,w,h,color,1,0),null);
  const plans=emptyCuts(b,w,h,color,1,Infinity,9,48);
  assert.ok(plans.some(p=>p.free>=36&&p.enemy===0&&p.cut.length<=3));
  assert.ok(new Set(plans.filter(p=>p.free>=25&&p.cut.length<=4).map(p=>p.cut.join(','))).size>=2);
  const old=enclosed(b,w,h,color), opposing=enclosed(b,w,h,3-color);
  for(const p of plans){
    let board=b;
    for(const i of p.cut){assert.equal(board[i],0);board=applyMove(board,i,w,h,color,3-color,undefined,1).board;}
    assert.ok(p.cut.every(i=>board[i]===color));
    const o=enclosed(board,w,h,color),e=enclosed(board,w,h,3-color);
    const inside=Array.from(board,(_,i)=>i).filter(i=>!board[i]&&o[i]&&!e[i]&&(!old[i]||opposing[i]));
    assert.deepEqual(p.inside,inside);assert.equal(p.free,inside.length);assert.equal(p.enemy,0);
  }
});
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-empty-pool.json',import.meta.url)));
for(const f of fixtures) for(const mirror of [false,true]) test(`reserve race ${f.id}/${f.ply} mirrored ${mirror}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves) assert.ok(g.play(xf(x),y,c).ok);
  const red=f.you==='red'?1:2,old=xf(f.old%20)+20*Math.floor(f.old/20);
  const {board:b}=buildBoard({...g.snapshot(),you:f.you}),root=scanField(b,20,20,red);
  assert.equal(inspectPoolRace(b,20,20,red,root,0),null);
  const info=inspectPoolRace(b,20,20,red,root,Infinity);
  if(!mirror||!f.gate) assert.equal(Boolean(info),f.gate);
  assert.equal(choosePoolRace(b,20,20,red,old,root,0,info),-1);
  const i=choosePoolRace(b,20,20,red,old,root,Infinity,info);
  if(!mirror) assert.equal(i>=0,f.positive);
  if(i<0)return;
  assert.notEqual(i,old);assert.equal(b[i],0);
  const play=k=>applyMove(b,k,20,20,1,2,undefined,red).board;
  const a=play(i),base=play(old),o=enclosed(a,20,20,1),e=enclosed(a,20,20,2);
  assert.equal(a[i],1);assert.ok(materialScore(a)>=materialScore(base));assert.ok(reserveMargin(a,20,20)>=reserveMargin(base,20,20));
  const lost=p=>p.reduce((n,x)=>n+Number(x===3),0);assert.ok(lost(a)<=lost(base));
  const capture=p=>captureMoves(p,20,20,2,1,enclosed(p,20,20,1),red)[0]?.count??0;assert.ok(capture(a)<=capture(base));
  for(const before of [b,base]){const own=enclosed(before,20,20,1),foe=enclosed(before,20,20,2);assert.ok(!own.some((v,j)=>v&&!foe[j]&&!before[j]&&j!==i&&(!o[j]||e[j])));}
  const grounded=p=>{const d=anchorDistances(p,20,20,1);return p.reduce((n,v,j)=>n+Number(v===1&&d[j]===0),0);};
  if(grounded(base)>=grounded(b)+3)assert.ok(grounded(a)>=grounded(base)-2);
});

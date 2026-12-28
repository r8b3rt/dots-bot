import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, reserveMargin, captureMoves, enclosed } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { anchorDistances } from './support/v6/strategic-contours-v6.js';
import { inspectRace, race } from './support/v6/anchor-route-v6.js';
const seq=[[4,4,1],[10,10,2],[11,10,1],[11,11,2],[10,12,1],[12,10,2],[11,9,1],[10,11,2],[13,9,1],[11,12,2],[12,11,1],[11,13,2],[11,15,1],[10,19,2],[10,14,1],[12,19,2],[12,14,1],[19,12,2],[12,12,1],[13,12,2],[12,13,1],[13,10,2],[10,13,1],[9,11,2],[9,13,1],[8,11,2],[9,10,1],[7,11,2],[8,12,1],[6,11,2],[4,11,1],[0,10,2],[5,10,1],[5,12,2],[7,10,1],[10,9,2],[8,10,1],[12,9,2],[11,8,1]];
const transform=(x,y,n)=>n===0?[x,y]:n===1?[19-x,y]:n===2?[y,x]:[19-y,19-x];
const ix=(i,n)=>{const [x,y]=transform(i%20,Math.floor(i/20),n);return x+y*20};
function position(n){const g=new DotsGame(20,20);for(const [x,y,c] of seq){const [u,v]=transform(x,y,n);assert.ok(g.play(u,v,c).ok);}const {board:b}=buildBoard({...g.snapshot(),you:'blue'});return b;}
for(const n of [0,1,2,3])test('route race preserves the contested group in rotation '+n,()=>{const b=position(n),root=scanField(b,20,20,2),info=inspectRace(b,20,20,2,root,Infinity);assert.ok(info);assert.ok(info.t.length>=10);const i=race(b,20,20,2,root,ix(170,n),info,Infinity);assert.ok(i>=0);assert.equal(b[i],0);const a=applyMove(b,i,20,20,1,2,undefined,2).board,base=applyMove(b,ix(170,n),20,20,1,2,undefined,2).board;assert.equal(a[i],1);assert.ok(materialScore(a)>=materialScore(base));assert.ok(reserveMargin(a,20,20)>=reserveMargin(base,20,20));assert.equal(captureMoves(a,20,20,2,1,enclosed(a,20,20,1),2).length,0);const ds=anchorDistances(a,20,20,1),db=anchorDistances(base,20,20,1);assert.ok(info.t.reduce((s,j)=>s+Math.min(16,db[j])-Math.min(16,ds[j]),0)>=info.t.length*.45);});
test('expired deadline and compact empty position leave prior search intact',()=>{const b=position(0),root=scanField(b,20,20,2);assert.equal(inspectRace(b,20,20,2,root,0),null);const empty=new Uint8Array(400);assert.equal(inspectRace(empty,20,20,2,scanField(empty,20,20,2),Infinity),null);const info=inspectRace(b,20,20,2,root,Infinity);assert.equal(race(b,20,20,2,root,170,info,0),-1);});

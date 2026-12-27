import assert from 'node:assert/strict';import {test} from 'node:test';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, chooseMove, applyMove, materialScore, reserveMargin, scanTopologies } from '../bot/index.js';
import { nearbyPincer } from '../bot/development-v6.js';
const pincer=[[9,9,1],[10,10,2],[6,12,1],[8,10,2],[9,10,1],[8,11,2],[11,12,1]];
const compact=[[4,4,1],[10,10,2],[11,10,1],[11,11,2],[10,12,1],[12,10,2],[11,9,1]];
const transform=(x,y,n)=>n===0?[x,y]:n===1?[19-x,y]:n===2?[y,x]:[19-y,19-x];
const targs=b=>Array.from(b.keys()).filter(i=>b[i]===1);
function req(seq,n=0){const g=new DotsGame(20,20);for(const [x,y,c] of seq){const [u,v]=transform(x,y,n);assert.ok(g.play(u,v,c).ok);}return {...g.snapshot(),you:'blue',moveNo:8,moveTimeoutMs:1950,timeLeftMs:900000};}
for(const n of [0,1,2,3])test('recognizes nearby separated formations in orientation '+n,()=>{
 const {board:b}=buildBoard(req(pincer,n));assert.equal(nearbyPincer(b,20,20,targs(b)),true);
 const {board:c}=buildBoard(req(compact,n));assert.equal(nearbyPincer(c,20,20,targs(c)),false);
});
test('early development stays near contested group rather than remote edge',()=>{
 const r=req(pincer),{board:b}=buildBoard(r),target=targs(b);let tag;const m=chooseMove(r,{onDecision:t=>tag=t});const i=m.x+m.y*20;
 assert.equal(b[i],0);assert.ok(target.some(j=>Math.abs(j%20-m.x)+Math.abs(Math.floor(j/20)-m.y)<=3));assert.notEqual(m.x,0);assert.notEqual(m.x,19);assert.equal(tag,'development-pincer');
 const a=applyMove(b,i,20,20,1,2,undefined,2).board;assert.equal(a[i],1);assert.ok(materialScore(a)>=materialScore(b));assert.ok(reserveMargin(a,20,20)>=reserveMargin(b,20,20));assert.equal(scanTopologies(a,20,20,2).captures[2].length,0);
});
test('ordinary compact opening keeps established development',()=>{const r=req(compact),m=chooseMove(r);assert.deepEqual(m,{x:19,y:10});});

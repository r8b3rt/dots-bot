import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fastApplyMove,fastEnclosed} from './support/v6/fast-board.js';
import {applyMove,enclosed,buildBoard} from '../bot/index.js';
import {closeFlank} from './support/v6/trajectory-hybrid.js';
import {DotsGame} from './support/arena-reference.mjs';
let seed=0x9e3779b9;const random=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%n;};
test('row flood and captures exactly match original rules including revival',()=>{
 for(const [w,h] of [[1,1],[1,8],[8,1],[3,7],[7,3],[10,10],[20,20],[30,12],[12,30]])for(let k=0;k<36;k++){
  const b=Uint8Array.from({length:w*h},()=>random(5));
  for(const c of [1,2])assert.deepEqual(fastEnclosed(b,w,h,c),enclosed(b,w,h,c));
  const free=[];for(let i=0;i<b.length;i++)if(!b[i])free.push(i);if(!free.length)continue;
  const i=free[random(free.length)],red=1+random(2),c=1+random(2),mask=k%2?enclosed(b,w,h,3-c):undefined;
  assert.deepEqual(fastApplyMove(b,i,w,h,c,3-c,mask,red),applyMove(b,i,w,h,c,3-c,mask,red));
 }
});
const seq=[[9,9,1],[10,10,2],[6,12,1],[8,10,2],[9,10,1],[8,11,2],[11,12,1],[5,11,2],[9,11,1]];
const transform=(x,y,n)=>n===0?[x,y]:n===1?[19-x,y]:n===2?[y,x]:[19-y,19-x],ix=(x,y,n)=>{const [u,v]=transform(x,y,n);return u+v*20};
for(const n of [0,1,2,3])test('close flank identifies a remote development but not a nearby placement, orientation '+n,()=>{
 const g=new DotsGame(20,20);for(const [x,y,c] of seq){const [u,v]=transform(x,y,n);assert.ok(g.play(u,v,c).ok);}
 const b=buildBoard({...g.snapshot(),you:'blue'}).board;
 assert.ok(closeFlank(b,20,20,ix(0,11,n)));
 assert.equal(closeFlank(b,20,20,ix(7,11,n)),false);
 const far=b.slice();far[ix(19,19,n)]=2;assert.equal(closeFlank(far,20,20,ix(0,11,n)),false);
});

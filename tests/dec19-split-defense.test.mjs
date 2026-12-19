import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard} from '../bot/index.js';
import {scanField} from '../bot/reserve-v6.js';
import {splitCaptureDefense} from '../bot/frontier-defense-v6.js';

const replay=[[10,10],[10,9],[11,9],[11,10],[12,10],[11,11],[10,8],[9,9],[12,11],[12,9],[11,8],[13,10],[13,9],[12,8],[14,10],[13,11],[12,12],[14,9],[13,8],[12,7],[15,9],[14,8],[13,7],[13,6],[14,7],[15,8],[15,10],[9,10],[10,11],[11,12],[14,11],[13,12],[12,13],[15,7],[14,6],[14,5],[15,6],[16,6],[15,5],[15,4],[16,5],[17,5],[16,4],[16,3],[17,4],[18,4],[17,3],[17,2],[18,3]];
for (const rotate of [false,true]) test('blocks the proven split-capture setup, not one end ('+rotate+')',()=>{
  const w=rotate?22:20,h=20;
  const xy=(x,y)=>rotate?[19-y,x]:[x,y], id=(x,y)=>{const [a,b]=xy(x,y);return a+b*w;};
  const g=new DotsGame(w,h);
  for (const p of replay) assert.ok(g.play(...xy(...p)).ok);
  const position={...g.snapshot(),you:'blue'};
  const {board}=buildBoard(position), root=scanField(board,w,h,2);
  assert.equal(splitCaptureDefense(board,w,h,2,g.last,id(11,6),root,-Infinity),-1);
  assert.equal(splitCaptureDefense(board,w,h,2,g.last,id(11,6),root,Infinity),id(16,7));
  for (const [bx,by,rx,ry,cost] of [[16,8,17,6,1],[17,6,16,8,4]]) {
    const line=g.clone();
    for(const p of [[11,6],[16,7],[bx,by],[rx,ry]]) assert.ok(line.play(...xy(...p)).ok);
    assert.deepEqual(line.score,{red:cost,blue:0});
  }
});

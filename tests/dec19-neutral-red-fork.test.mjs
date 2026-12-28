import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {frontierDefense} from './support/v6/frontier-defense-v6.js';
const replay=[[10,10],[0,0],[9,9],[1,0],[8,8],[1,1],[11,11],[2,1],[7,7],[2,2],[12,12],[3,2],[10,8],[3,3],[9,7],[4,3],[11,9],[4,4],[12,10],[5,4],[8,6],[5,5],[13,11],[6,5],[7,5],[6,6],[6,7],[7,4],[6,3],[8,5],[7,6],[5,7],[4,6],[6,8],[4,5],[3,5],[2,4],[5,6],[5,2],[3,6],[4,7],[3,7],[4,8],[3,4],[1,3],[2,5],[1,5],[2,3],[0,4],[3,8]];
for(const tr of [(x,y)=>[x,y],(x,y)=>[19-x,y],(x,y)=>[y,x]]) test('red prevents a proven opening fork without yielding material',()=>{
  const game=new DotsGame(20,20);
  for(const p of replay) assert.ok(game.play(...tr(...p)).ok);
  const position={...game.snapshot(),you:'red'};
  const {board}=buildBoard(position), root=scanField(board,20,20,1), id=(x,y)=>{const a=tr(x,y);return a[0]+a[1]*20};
  assert.equal(frontierDefense(board,20,20,1,game.last,id(4,1),root,-Infinity,true),-1);
  assert.equal(frontierDefense(board,20,20,1,game.last,id(4,1),root,Infinity,true),id(4,9));
});

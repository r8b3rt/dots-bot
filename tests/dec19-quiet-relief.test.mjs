import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {quietRelief} from './support/v6/quiet-relief-v6.js';
const replay=[[10,10],[10,9],[11,9],[11,10],[12,10],[11,11],[10,8],[9,9],[12,11],[12,9],[11,8],[13,10],[13,9],[12,8],[14,10],[13,11],[12,12],[14,9],[13,8],[12,7],[15,9],[14,8],[13,7],[13,6],[14,7],[15,8],[15,10],[9,10],[10,11],[11,12],[14,11],[13,12],[12,13],[15,7],[14,6],[14,5],[15,6],[16,6],[15,5],[15,4],[16,5],[17,5],[16,4],[16,3],[17,4],[18,4],[17,3],[17,2],[18,3],[11,6],[16,7],[16,8],[17,6],[18,5],[15,3],[14,4],[16,2],[16,1],[18,2],[17,1],[19,2],[15,1],[17,8],[16,9],[19,4],[18,6],[17,9],[16,10],[14,12],[13,13],[19,5],[18,7],[19,6],[9,8],[10,7],[11,13],[12,14],[18,1],[11,14],[10,13],[19,7],[18,8],[13,5],[12,6],[19,8],[18,9],[17,10],[16,11],[14,13],[13,14],[19,9],[18,10],[17,11],[16,12],[19,10],[18,11],[17,12],[16,13],[17,13],[14,14],[18,12],[19,11],[16,14],[15,13],[17,7],[9,11],[15,14],[9,12],[19,12],[13,15],[19,1],[18,0],[12,15],[14,15],[13,16],[15,15],[16,15],[15,16],[17,14],[19,0],[14,3],[13,4],[12,5],[15,2],[14,2],[12,4],[11,5],[10,6],[9,7],[14,1],[8,8]];
test('cuts a pair of developing seven-point threats and keeps counterattack',()=>{
  const game=new DotsGame(20,20);
  for(const p of replay) assert.ok(game.play(...p).ok);
  const {board}=buildBoard({...game.snapshot(),you:'blue'}), root=scanField(board,20,20,2);
  assert.equal(quietRelief(board,20,20,2,game.last,13+20,root,-Infinity),-1);
  assert.equal(quietRelief(board,20,20,2,game.last,13+20,root,Infinity),10+5*20);
});

for(const [name,tr] of [
  ['identity',(x,y)=>[x,y]], ['mirror X',(x,y)=>[19-x,y]],
  ['mirror Y',(x,y)=>[x,19-y]], ['transpose',(x,y)=>[y,x]],
]) test('relieves the developing attack at the first opportunity: '+name,()=>{
  const game=new DotsGame(20,20);
  for(const p of replay.slice(0,123)) assert.ok(game.play(...tr(...p)).ok);
  const id=(x,y)=>{const [a,b]=tr(x,y);return a+b*20;};
  const {board}=buildBoard({...game.snapshot(),you:'blue'}), root=scanField(board,20,20,2);
  assert.equal(quietRelief(board,20,20,2,game.last,id(15,2),root,Infinity),id(11,5));
});

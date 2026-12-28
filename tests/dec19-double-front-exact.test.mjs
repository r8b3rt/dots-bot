import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, chooseMove } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { doubleFrontAttack } from './support/v6/double-front-v6.js';
const f=JSON.parse(fs.readFileSync(new URL('./fixtures/dec19-double-front-exact.json',import.meta.url)));
test('delays a one-point capture only with a fully proved attack',()=>{
  const {width:w,height:h}=f,g=new DotsGame(w,h);
  for(const [x,y,c] of f.moves) assert.ok(g.play(x,y,c).ok);
  const position={...g.snapshot(),you:'red',timeLeftMs:900000,moveTimeoutMs:5000};
  const {board}=buildBoard(position), scan=scanField(board,w,h,1);
  const capture=1+9*w,attack=1+11*w;
  assert.equal(scan.captures[1][0].index,capture);
  assert.equal(doubleFrontAttack(board,w,h,1,scan,-Infinity),-1);
  assert.equal(doubleFrontAttack(board,w,h,1,scan,Infinity),attack);
  let clock=0; const old=Object.getOwnPropertyDescriptor(performance,'now');
  Object.defineProperty(performance,'now',{configurable:true,value:()=>++clock*.005});
  try {assert.deepEqual(chooseMove(position),{x:1,y:11});}
  finally {if(old)Object.defineProperty(performance,'now',old);else delete performance.now;}
  const lead=g.scoreOf(1)-g.scoreOf(2);
  const prepared=g.clone();
  assert.ok(prepared.play(1,11,1).ok);
  for (const [x,y] of prepared.freeCells()){
    const response=prepared.clone();
    assert.ok(response.play(x,y,2).ok);
    assert.ok(response.freeCells().some(([xx,yy])=>{
      const after=response.clone();
      return after.play(xx,yy,1).ok && after.scoreOf(1)-after.scoreOf(2)>=lead+4;
    }),`unanswered test defence ${x},${y}`);
  }
});

test('rotated rectangular attack is available with colors reversed',()=>{
  const w=23,h=21,g=new DotsGame(w,h);
  for(const [x,y,c] of f.moves) assert.ok(g.play(y,x,3-c).ok);
  const {board}=buildBoard({...g.snapshot(),you:'blue'});
  const scan=scanField(board,w,h,2);
  assert.equal(doubleFrontAttack(board,w,h,2,scan,Infinity),11+w);
});

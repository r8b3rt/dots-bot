import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, chooseMove, reserveMargin } from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {frontierDefense} from './support/v6/frontier-defense-v6.js';

const f=JSON.parse(fs.readFileSync(new URL('./fixtures/dec19-frontier-defense.json',import.meta.url)));
for(const mirrored of [false,true]) test(`quiet counter-fork before a distant move (${mirrored})`,()=>{
  const col=x=>mirrored?f.width-1-x:x;
  const g=new DotsGame(f.width,f.height);
  for(const [x,y,c] of f.moves) assert.ok(g.play(col(x),y,c).ok);
  const position={...g.snapshot(),you:'blue',timeLeftMs:900000,moveTimeoutMs:5000};
  const {board}=buildBoard(position), root=scanField(board,f.width,f.height,2);
  const choice=col(9)+11*f.width, replacement=col(16)+12*f.width;
  assert.equal(frontierDefense(board,f.width,f.height,2,g.last,choice,root,-Infinity),-1);
  assert.equal(frontierDefense(board,f.width,f.height,2,g.last,choice,root,Infinity),replacement);
  const displaced=g.clone(), saved=g.clone();
  displaced.play(col(9),11); saved.play(col(16),12);
  for(const [x,y,c] of [[16,12,1],[9,12,2],[15,12,1]]) displaced.play(col(x),y,c);
  assert.deepEqual(displaced.score,{red:10,blue:2});
  assert.equal(saved.isFree(col(16),12),false);
  assert.equal(saved.scoreOf(2)-saved.scoreOf(1),-2);
  assert.ok(reserveMargin(buildBoard({...saved.snapshot(),you:'blue'}).board,f.width,f.height)
    >= reserveMargin(board,f.width,f.height));
  if(!mirrored) {
    let ticks=0;
    const savedClock=Object.getOwnPropertyDescriptor(performance,'now');
    Object.defineProperty(performance,'now',{configurable:true,value:()=>++ticks*.01});
    try { assert.deepEqual(chooseMove(position),{x:16,y:12}); }
    finally {if(savedClock)Object.defineProperty(performance,'now',savedClock);else delete performance.now;}
  }
});

test('frontier defense follows geometry rather than our color on a rectangular board',()=>{
  const width=23,height=21,g=new DotsGame(width,height);
  for(const [x,y,c] of f.moves) assert.ok(g.play(y,x,3-c).ok);
  const position={...g.snapshot(),you:'red',timeLeftMs:900000,moveTimeoutMs:5000};
  const {board}=buildBoard(position), root=scanField(board,width,height,1);
  assert.equal(frontierDefense(board,width,height,1,g.last,11+9*width,root,Infinity),12+16*width);
});

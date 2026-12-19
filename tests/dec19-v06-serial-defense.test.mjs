import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { applyMove, buildBoard, captureMoves, enclosed, chooseMove, materialScore, reserveMargin } from '../bot/index.js';
import { serialDefense } from '../bot/serial-defense-v6.js';
import { forcesLadderLoss } from '../bot/ladder-certificate-v6.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/dec19-serial-defense.json', import.meta.url), 'utf8'));
const w = fixture.width, h = fixture.height, red = 2;

function position(mirror) {
  const x = n => mirror ? w - 1 - n : n;
  const game = new DotsGame(w,h);
  for (const [col,row,c] of fixture.moves) assert.ok(game.play(x(col),row,c).ok);
  const request = { ...game.snapshot(), you:'blue', moveTimeoutMs: 1200, timeLeftMs:900000 };
  return { request, board:buildBoard(request).board, at:(col,row) => x(col)+row*w };
}
const play=(board,index,turn)=>applyMove(board,index,w,h,turn,3-turn,undefined,red).board;

for (const mirror of [false,true]) test(`serial forks: defend the original and the re-posed cut (${mirror})`, () => {
  const {board,at,request} = position(mirror);
  const direct = at(3,5);
  const ends = [at(2,4),at(2,5)];
  const selected = serialDefense(board,w,h,red,direct,ends,Infinity);
  assert.equal(selected, at(2,5));
  assert.equal(serialDefense(board,w,h,red,direct,ends,-Infinity),-1);
  const blocked = play(board,direct,1), substitute = play(board,selected,1);
  assert.equal(materialScore(substitute), materialScore(blocked));
  assert.ok(reserveMargin(substitute,w,h)>=reserveMargin(blocked,w,h));
  const reply=play(substitute,at(3,4),2);
  const replyEnds=selected===ends[0]?ends[1]:ends[0];
  const saved=play(reply,replyEnds,1);
  const immediate=captureMoves(saved,w,h,2,1,enclosed(saved,w,h,1),red);
  assert.equal(immediate.length,0);
  assert.equal(materialScore(saved),2);
  if (!mirror) {
    const descriptor=Object.getOwnPropertyDescriptor(performance,'now');
    let t=0;
    Object.defineProperty(performance,'now',{configurable:true,value:()=>t+=.002});
    try { assert.deepEqual(chooseMove(request), {x:2,y:5}); }
    finally { if(descriptor)Object.defineProperty(performance,'now',descriptor); else delete performance.now; }
  }
});

test('compiled cut proof agrees with replaying every reply under the reference rules', () => {
  const game=new DotsGame(w,h);
  for(const [x,y,c] of fixture.moves)assert.ok(game.play(x,y,c).ok);
  for(const [x,y,c] of [[3,5,2],[3,4,1],[2,4,2],[2,5,1]])assert.ok(game.play(x,y,c).ok);
  const cols=[[4,4],[4,5]];
  const board=buildBoard({...game.snapshot(),you:'blue'}).board;
  const cells=cols.map(([x,y])=>y*w+x);
  for(const floor of [-9,-8,-2,2]){
    const independent=game.freeCells().every(([x,y])=>{
      const defended=game.clone();
      assert.ok(defended.play(x,y,2).ok);
      return cols.some(([fx,fy])=>{
        const finish=defended.clone();
        if(!finish.play(fx,fy,1).ok)return false;
        return finish.score.blue-finish.score.red<=floor;
      });
    });
    assert.equal(forcesLadderLoss(board,w,h,red,cells,floor,Infinity),independent);
  }
});

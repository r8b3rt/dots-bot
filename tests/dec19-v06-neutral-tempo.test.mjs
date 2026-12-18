import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, buildBoard, chooseMove, materialScore } from '../bot/index.js';
import { solveNeutralTempo } from '../bot/neutral-tempo-v6.js';
import { DotsGame } from './support/arena-reference.mjs';

const f=JSON.parse(readFileSync(new URL('./fixtures/dec19-neutral-tempo.json',import.meta.url)));
test('chooses the neutral tempo, not the premature safe move, in a large verified ending', ()=>{
  const game=new DotsGame(20,20);
  for(const [x,y,c] of f.moves.slice(0,331)) game.play(x,y,c);
  const req={...game.snapshot(),you:'blue',moveTimeoutMs:1600,timeLeftMs:900000};
  const {board}=buildBoard(req);
  const ans=solveNeutralTempo(board,20,20,Infinity,2);
  assert.deepEqual([ans.outside,ans.ours,ans.theirs],[7,62,0]);
  assert.equal(ans.values[0],ans.values[1]+1);
  assert.equal(solveNeutralTempo(board,20,20,-Infinity,2),null);
  const move=chooseMove(req);
  assert.equal(ans.category[move.y*20+move.x],0);
});

function exhaustive(board,w,h,red,turn,memo=new Map()){
  const key=turn+':'+board.join('');
  if(memo.has(key))return memo.get(key);
  let result=turn===1?-Infinity:Infinity;
  for(let i=0;i<board.length;i++){
    if(board[i])continue;
    const p=applyMove(board,i,w,h,turn,3-turn,undefined,red).board;
    const next=exhaustive(p,w,h,red,3-turn,memo);
    result=(turn===1?Math.max:Math.min)(result,next);
  }
  if(!Number.isFinite(result))result=materialScore(board);
  memo.set(key,result);
  return result;
}

test('certificate matches exhaustive minimax and rejects interacting cells', ()=>{
  let rng=94721,checked=0,rejected=0;
  const rand=()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng>>>12;};
  for(const [w,h] of [[5,5],[5,7],[7,5]])for(let run=0;run<620;run++){
    const game=new DotsGame(w,h), red=run%2===0?1:2;
    while(game.freeCells().length>6){const moves=game.freeCells(); game.play(...moves[rand()%moves.length]);}
    const {board}=buildBoard({...game.snapshot(),you:red===1?'red':'blue'});
    const found=solveNeutralTempo(board,w,h,Infinity,red);
    if(!found){rejected++; continue;}
    assert.equal(found.value,exhaustive(board,w,h,red,1),
      JSON.stringify({w,h,red,board:[...board],counts:[found.outside,found.ours,found.theirs],values:found.values}));
    const after=applyMove(board,found.move,w,h,1,2,undefined,red).board;
    assert.equal(exhaustive(after,w,h,red,2),found.value);
    checked++;
  }
  assert.ok(checked>=32,checked);
  assert.ok(rejected>=24,rejected);
});

test('a red invasion that can capture before being removed is not inert', ()=>{
  const board=Uint8Array.from([1,2,1,2,1,1,1,0,1,0,0,2,1,0,2,2,2,2,2,0,2,2,2,2,2,1,1,1,2,1,2,1,0,1,1]);
  assert.equal(solveNeutralTempo(board,5,7,Infinity,2),null);
});

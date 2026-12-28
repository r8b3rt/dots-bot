import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {immediateZeroDefense,preemptConcessionFork,provesConcessionFork} from './support/v6/zero-concession-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-control1-concessions.json',import.meta.url)));
const lost=b=>b.reduce((n,x)=>n+Number(x===3),0);
for(const f of fixtures) for(const mirror of [false,true]) test(`zero concession: replay ${f.game} ply ${f.ply} mirror ${mirror}`,()=>{
 const game=new DotsGame(20,20), red=f.side==='red'?1:2, xform=x=>mirror?19-x:x;
 for(const [x,y,c] of f.moves) assert.ok(game.play(xform(x),y,c).ok);
 const {board}=buildBoard({...game.snapshot(),you:f.side});
 const root=scanField(board,20,20,red), choice=xform(f.choice[0])+20*f.choice[1];
 const last=[xform(f.last[0]),f.last[1]];
 const play=i=>applyMove(board,i,20,20,1,2,root.masks[2],red).board;
 const old=play(choice);
 const cut=f.mode==='immediate'?immediateZeroDefense(board,20,20,red,root,Infinity):
   preemptConcessionFork(board,20,20,red,last,choice,root,Infinity);
 // This particular pivot removes a one-point fork but opens a seven-point
 // wall elsewhere. A local improvement is not enough to accept it.
 if(f.game==='13'&&f.ply===155){assert.equal(cut,-1);return;}
 assert.ok(cut>=0);assert.notEqual(cut,choice);assert.equal(board[cut],0);
 const next=play(cut),own=enclosed(next,20,20,1),foe=enclosed(next,20,20,2);
 assert.equal(lost(next),lost(board));
 assert.equal(captureMoves(next,20,20,2,1,own,red).length,0);
 assert.ok(materialScore(next)>=materialScore(board));
 assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
 if(f.mode==='fork') {assert.ok(reserveMargin(next,20,20)>=reserveMargin(old,20,20));assert.equal(preemptConcessionFork(board,20,20,red,last,choice,root,0),-1);}
 else {assert.ok(captureMoves(old,20,20,2,1,enclosed(old,20,20,1),red).length>0);assert.equal(immediateZeroDefense(board,20,20,red,root,0),-1);}
});
test('fork with expired deadline cannot be reported proven',()=>{
 const board=new Uint8Array(100);
 assert.equal(provesConcessionFork(board,[{index:23},{index:24}],10,10,1,0,0),null);
});

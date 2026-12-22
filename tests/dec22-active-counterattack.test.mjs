import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from '../bot/reserve-v6.js';
import {activeForkCounterattack,preemptQuietGap,provesConcessionFork} from '../bot/zero-concession-v6.js';
import {twoGapRisk} from '../bot/two-gap-defense-v6.js';
import {chooseMove} from '../bot/search-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-active-counterattack.json',import.meta.url)));
for(const f of fixtures)test(`integrated active defense: game ${f.game} ply ${f.ply}`,t=>{
 t.mock.method(performance,'now',()=>0);
 const game=new DotsGame(20,20);for(const m of f.moves)assert.ok(game.play(...m).ok);
 assert.deepEqual(chooseMove({...game.snapshot(),you:f.side,timeLeftMs:900000,moveTimeoutMs:1000}),{x:f.newMove[0],y:f.newMove[1]});
});
for(const f of fixtures.filter(f=>f.choice.join()!=f.newMove.join()))for(const mirror of [false,true])test(`active defense: game ${f.game} ply ${f.ply}, mirror ${mirror}`,()=>{
 const game=new DotsGame(20,20),red=f.side==='red'?1:2,xform=x=>mirror?19-x:x;
 for(const [x,y,c] of f.moves)assert.ok(game.play(xform(x),y,c).ok);
 const {board}=buildBoard({...game.snapshot(),you:f.side}),root=scanField(board,20,20,red),i=xform(f.choice[0])+20*f.choice[1];
 const last=[xform(f.last[0]),f.last[1]],cut=f.ply===50?activeForkCounterattack(board,20,20,red,last,i,root,Infinity):preemptQuietGap(board,20,20,red,i,root,Infinity);
 assert.ok(cut>=0&&cut!==i);
 const play=(b,j,c)=>applyMove(b,j,20,20,c,3-c,undefined,red).board;
 const old=play(board,i,1),next=play(board,cut,1),own=enclosed(next,20,20,1),foe=enclosed(next,20,20,2);
 assert.ok(materialScore(next)>=materialScore(old));
 assert.ok(reserveMargin(next,20,20)>=reserveMargin(old,20,20));
 assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
 assert.equal(captureMoves(next,20,20,2,1,own,red).length,0);
 const r=twoGapRisk(next,20,20,red,Infinity,1);
 if(f.ply===50){
   const attack=captureMoves(next,20,20,1,2,foe,red);assert.equal(attack[0].count,12);
   for(const a of r.alarms.filter(x=>x.endings.length>=2)){
      const b=play(next,a.index,2);const ends=captureMoves(b,20,20,2,1,enclosed(b,20,20,1),red);
      assert.equal(provesConcessionFork(b,ends,20,20,red,board.filter(x=>x===3).length,Infinity),false);
   }
 }else if(f.ply===201){assert.equal(r.peak,7);assert.equal(r.burden,7);assert.ok(r.alarms.every(x=>x.endings.length===1));}
 else assert.equal(r.peak,0);
});

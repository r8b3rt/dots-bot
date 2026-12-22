import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,captureMoves,enclosed} from '../bot/index.js';
import {scanField} from '../bot/reserve-v6.js';
import {preemptQuietGap} from '../bot/zero-concession-v6.js';
import {twoGapRisk} from '../bot/two-gap-defense-v6.js';
import {chooseMove} from '../bot/search-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec22-iter3-quiet-gaps.json',import.meta.url)));
for(const f of fixtures) for(const mirror of [false,true]) test(`early wall: replay ${f.game} ply ${f.ply} mirror ${mirror}`,()=>{
 const game=new DotsGame(20,20), red=f.side==='red'?1:2, xform=x=>mirror?19-x:x;
 for(const [x,y,c] of f.moves) assert.ok(game.play(xform(x),y,c).ok);
 const {board}=buildBoard({...game.snapshot(),you:f.side});
 const root=scanField(board,20,20,red), choice=xform(f.choice[0])+20*f.choice[1];
 const play=i=>applyMove(board,i,20,20,1,2,root.masks[2],red).board;
 const old=play(choice),prior=twoGapRisk(old,20,20,red,Infinity,1);
 const cut=preemptQuietGap(board,20,20,red,choice,root,Infinity);
 if(f.newPeak===null){assert.equal(cut,-1);return;}
 assert.ok(cut>=0);assert.notEqual(cut,choice);assert.equal(board[cut],0);
 const next=play(cut),own=enclosed(next,20,20,1),foe=enclosed(next,20,20,2),risk=twoGapRisk(next,20,20,red,Infinity,1);
 assert.equal(prior.peak,f.oldPeak);assert.ok(risk.peak<=f.newPeak);assert.ok(risk.peak<prior.peak);assert.ok(risk.burden<prior.burden);
 assert.ok(materialScore(next)>=materialScore(old));
 assert.ok(reserveMargin(next,20,20)>=reserveMargin(old,20,20)-1);
 assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
 assert.equal(captureMoves(next,20,20,2,1,own,red).length,0);
 assert.equal(preemptQuietGap(board,20,20,red,choice,root,0),-1);
});

// End-to-end checks at the first divergence from the stronger version.
// Retain the three established developments and the one successful sparse
// opening, without storing any opponent identifier in the decision path.
for(const f of fixtures.filter(f=>Number(f.game)>=26))test(`full search avoids regressive opening: replay ${f.game}`,t=>{
 t.mock.method(performance,'now',()=>0);
 const game=new DotsGame(20,20);
 for(const m of f.moves)assert.ok(game.play(...m).ok);
 const result=chooseMove({...game.snapshot(),you:f.side,timeLeftMs:900000,moveTimeoutMs:1000});
 // Replay 27 is now protected by an active 12-point counterattack,
 // rather than the rejected passive 156 cut. Its all-reply fork safety
 // is checked in dec22-active-counterattack.test.mjs.
 const [x,y]=Number(f.game)===27?[18,2]:f.newPeak===null?f.choice:[10,5];
 assert.deepEqual(result,{x,y});
});

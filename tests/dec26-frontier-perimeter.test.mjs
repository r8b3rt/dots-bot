import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {enclosureCuts,guardOuterPerimeter,guardCompactTiedGap} from './support/v6/frontier-cut-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-frontier-perimeter.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test(`perimeter protection ${f.game}/${f.ply} ${f.w}x${f.h} mirrored ${mirror}`,t=>{
  const {w,h}=f,g=new DotsGame(w,h),xf=x=>mirror?w-1-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,w,h,red),large=w>=24;
  const guard=large?guardOuterPerimeter:guardCompactTiedGap;
  assert.equal(guard(board,w,h,red,root,req.last,0),-1);
  const i=guard(board,w,h,red,root,req.last,Infinity);assert.ok(i>=0);
  if(!mirror)assert.equal(i,f.expected);
  const save=applyMove(board,i,w,h,1,2,undefined,red).board;
  assert.equal(save[i],1);assert.ok(!save.some((v,j)=>v===3&&board[j]!==3));assert.ok(materialScore(save)>=materialScore(board));
  assert.ok(reserveMargin(save,w,h)>=reserveMargin(board,w,h));
  const own=enclosed(save,w,h,1),foe=enclosed(save,w,h,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(scanField(save,w,h,red).captures[2].length,0);
  const a=twoGapRisk(board,w,h,red,Infinity,1,true),b=twoGapRisk(save,w,h,red,Infinity,1,true);
  if(large){
    const scale=Math.sqrt(board.length),threshold=Math.max(12,Math.ceil(scale/2));
    assert.equal(enclosureCuts(board,w,h,red,0,4,threshold),null);
    const cuts=enclosureCuts(board,w,h,red,Infinity,Math.ceil(scale/3),threshold);assert.ok(cuts.length);
    assert.ok(cuts.some(c=>c.cut.includes(i)));
    const residual=enclosureCuts(save,w,h,red,Infinity,cuts[0].cut.length,threshold);
    assert.ok((residual[0]?.count??0)<=cuts[0].count-threshold);
    assert.ok(b.peak<=a.peak&&b.burden<=a.burden);
  }else{assert.ok(a.peak>=3);assert.ok(b.peak<=1);assert.ok(b.burden<a.burden);}
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(m.x+w*m.y,i);
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,enclosed,materialScore,reserveMargin} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {enclosureCuts} from './support/v6/frontier-cut-v6.js';
import {strategicContours,anchorDistances,flip} from './support/v6/strategic-contours-v6.js';
import {guardStrategicPerimeter} from './support/v6/strategic-perimeter-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-strategic-perimeter.json',import.meta.url)));
const peak=ps=>Math.max(0,...ps.map(p=>(p.count+.12*p.pool)/(p.cut.length+.5)));
const lost=b=>b.reduce((n,x)=>n+Number(x===3),0);
for(const f of fixtures)for(const mirrored of [false,true])test(`strategic perimeter ${f.game}/${f.ply} mirror=${mirrored}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirrored?19-x:x,idx=i=>xf(i%20)+20*Math.floor(i/20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=i=>applyMove(board,i,20,20,1,2,undefined,red).board,old=play(idx(f.old));
  const d=b=>strategicContours(b,20,20,red,Infinity,10,3);
  assert.equal(guardStrategicPerimeter(board,20,20,red,idx(f.old),root,0),-1);
  const cut=guardStrategicPerimeter(board,20,20,red,idx(f.old),root,Infinity);
  if(f.side==="red"&&f.ply===69){assert.equal(cut,-1);return;} // a new single-point threat is not worth the speculative plan
  assert.ok(cut>=0);
  if(!mirrored)assert.equal(cut,f.expected);
  const save=play(cut);
  assert.equal(save[cut],1);assert.ok(materialScore(save)>=materialScore(old));assert.ok(lost(save)<=lost(board));
  assert.ok(reserveMargin(save,20,20)>=reserveMargin(old,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==cut&&(!own[j]||foe[j])));
  assert.equal(scanField(save,20,20,red).captures[2].length,0);
  const a=twoGapRisk(old,20,20,red,Infinity,3,true),b=twoGapRisk(save,20,20,red,Infinity,3,true);
  assert.ok(b.peak<=a.peak&&b.burden<=a.burden);
  assert.ok(peak(d(save))<=peak(d(old))+.001);
  if(f.side==='red'&&f.ply===145){
    const attack=b=>strategicContours(flip(b),20,20,3-red,Infinity,10,3);
    const before=attack(old),after=attack(save);
    assert.ok(peak(after)>peak(before));
    assert.ok(after.some(p=>p.count>=24&&p.pool>=13));
  }
  if(f.side==='blue'&&f.ply===58){
    assert.equal(enclosureCuts(board,20,20,red,Infinity,10,3)[0].count,9);
    assert.equal(d(board)[0].count,13);
    assert.equal(d(old)[0].count,14);assert.equal(d(save)[0].count,10);
    assert.ok(d(save)[0].cut.length>=4);
    // Verify every wide cut by executing all missing opponent placements.
    for(const plan of d(board)){let final=board;for(const i of plan.cut)final=applyMove(final,i,20,20,2,1,undefined,red).board;
      assert.equal(plan.count,final.reduce((n,x,i)=>n+Number(x===3&&board[i]===1),0));}
  }
});
test('orthogonal anchor is permanent; diagonals are not an anchor',()=>{
  const w=12,h=10,board=new Uint8Array(w*h);
  for(let y=0;y<=5;y++)board[y*w+4]=1;
  board[5*w+5]=1;board[6*w+6]=1;
  const d=anchorDistances(board,w,h,1);assert.equal(d[5*w+5],0);assert.ok(d[6*w+6]>0);
  let final=board;for(let i=0;i<board.length;i++)if(!final[i])final=applyMove(final,i,w,h,2,1,undefined,1).board;
  for(let y=0;y<=5;y++)assert.equal(final[y*w+4],1);
  assert.equal(final[5*w+5],1);assert.equal(final[6*w+6],3);
});
test('maximal cut captures wide pool as well as a target group',()=>{
  const w=12,h=12,board=new Uint8Array(w*h);
  for(let y=2;y<=9;y++)for(let x=2;x<=9;x++)if(x===2||x===9||y===2||y===9)board[y*w+x]=2;
  for(let x=4;x<=7;x++)board[5*w+x]=1;
  board[2*w+5]=0;board[9*w+6]=0;
  let p=strategicContours(board,w,h,1,Infinity,5,3);
  assert.ok(p.some(p=>p.count===4&&p.pool>=20&&p.cut.length===2));
  assert.equal(strategicContours(board,w,h,1,0,5,3),null);
});
test('live chooser sees the large blue enclosure before it closes',()=>{
  for(const f of fixtures.filter(f=>f.side==='blue'&&[48,58,64].includes(f.ply))){
    const g=new DotsGame(20,20);for(const m of f.moves)g.play(...m);
    const m=chooseMove({...g.snapshot(),you:f.side,moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000});
    assert.equal(m.x+20*m.y,f.expected);
  }
});

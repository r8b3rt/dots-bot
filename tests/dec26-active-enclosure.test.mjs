import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,materialScore,reserveMargin,enclosed} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {twoGapRisk} from './support/v6/two-gap-defense-v6.js';
import {enclosureCuts} from './support/v6/frontier-cut-v6.js';
import {guardActiveEnclosure} from './support/v6/active-enclosure-v6.js';
import {chooseMove} from '../bot/index.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec26-active-enclosure.json',import.meta.url)));
const flip=b=>Uint8Array.from(b,v=>v===1?2:v===2?1:v===3?4:v===4?3:v);
const value=p=>p.count/(p.cut.length+1),top=a=>a.reduce((b,p)=>!b||value(p)>value(b)||value(p)===value(b)&&p.count>b.count?p:b,null);
for(const f of fixtures)for(const mirror of [false,true])test(`active enclosure ${f.game}/${f.ply} mirrored ${mirror}`,t=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x,idx=i=>xf(i%20)+20*Math.floor(i/20);
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const req={...g.snapshot(),you:f.side,last:[xf(f.last[0]),f.last[1]],moveNo:f.ply,moveTimeoutMs:5000,timeLeftMs:900000};
  const {board}=buildBoard(req),red=f.side==='red'?1:2,root=scanField(board,20,20,red);
  const play=(b,i,c)=>applyMove(b,i,20,20,c,3-c,undefined,red).board;
  const attack=b=>enclosureCuts(flip(b),20,20,3-red,Infinity,7,4);
  const strength=b=>{const p=top(attack(b));return p?value(p):0;};
  const floor=(b,p)=>Math.min(...p.cut.map(i=>strength(play(b,i,2))));
  const risk=b=>twoGapRisk(b,20,20,red,Infinity,1,true),loss=b=>b.reduce((n,x)=>n+Number(x===3),0);
  assert.equal(guardActiveEnclosure(board,20,20,red,idx(f.old),root,req.last,0),-1);
  const i=guardActiveEnclosure(board,20,20,red,idx(f.old),root,req.last,Infinity);assert.ok(i>=0);
  if(!mirror)assert.equal(i,f.expected);
  const old=play(board,idx(f.old),1),save=play(board,i,1);
  assert.equal(save[i],1);assert.equal(loss(save),loss(board));assert.ok(materialScore(save)>=materialScore(old));
  assert.ok(reserveMargin(save,20,20)>=reserveMargin(old,20,20));
  const own=enclosed(save,20,20,1),foe=enclosed(save,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!own[j]||foe[j])));
  assert.equal(scanField(save,20,20,red).captures[2].length,0);
  const a=risk(old),b=risk(save);assert.ok(b.peak<=a.peak&&b.burden<=a.burden);
  const before=top(attack(old)),after=top(attack(save));assert.ok(after.count>=before.count);
  assert.ok(value(after)>value(before));assert.ok(floor(save,after)>floor(old,before));
  // Earlier proven cuts remain authoritative. At the other replay anchors
  // the normal search must select a legal attacking continuation.
  t.mock.method(performance,'now',()=>0);const m=chooseMove(req);assert.equal(board[m.x+20*m.y],0);
});

// A wide enclosure can create a multi-cell waiting pool even if it captures
// only one enemy. The actual simulated territory, not a fictional score,
// must determine the size of that pool and never count the victim twice.
test('large enclosure counts captured dots and safe empty pool separately',()=>{
  const w=12,h=12,board=new Uint8Array(w*h);
  for(let y=3;y<=7;y++)for(let x=3;x<=7;x++)if(x===3||x===7||y===3||y===7)board[y*w+x]=2;
  board[3*w+5]=0;board[5*w+5]=1;
  const plans=enclosureCuts(board,w,h,1,Infinity,4,1),p=plans[0];
  assert.equal(p.count,1);assert.ok(p.pool>=7);assert.equal(p.cut.length,1);
  let after=board;for(const i of p.cut)after=applyMove(after,i,w,h,2,1,undefined,1).board;
  const oldEnemy=enclosed(board,w,h,2),oldOwn=enclosed(board,w,h,1),enemy=enclosed(after,w,h,2),own=enclosed(after,w,h,1);
  assert.equal(p.count,after.reduce((n,x,i)=>n+Number(x===3&&board[i]!==3),0));
  assert.equal(p.pool,after.reduce((n,x,i)=>n+Number(!x&&enemy[i]&&!own[i]&&(!oldEnemy[i]||oldOwn[i])),0));
});

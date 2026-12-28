import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,enclosed,materialScore,reserveMargin,captureMoves} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {anchorDistances,strategicContours} from './support/v6/strategic-contours-v6.js';
import {inspectContourRace,chooseContourRace,contourExposure} from './support/v6/contour-race-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-contour-race.json',import.meta.url)));
const peak=ps=>Math.max(0,...ps.map(p=>(p.count+.12*p.pool)/(p.cut.length+.5)));

test('Exposure accounts for threatened points without double-counting overlapping families',()=>{
  const p={cut:[0,1],victims:[2,3],count:2,pool:1};
  assert.equal(contourExposure([p,p]),contourExposure([p]));
  assert.ok(contourExposure([p,{cut:[4],victims:[5],count:1,pool:0}])>contourExposure([p]));
});

for(const f of fixtures)for(const mirror of [false,true])test('contour race '+f.id+'/'+f.ply+' mirrored '+mirror,()=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const {board}=buildBoard({...g.snapshot(),you:f.you}),red=f.you==='red'?1:2,root=scanField(board,20,20,red);
  const old=xf(f.old%20)+Math.floor(f.old/20)*20;
  const plan=inspectContourRace(board,20,20,red,root,Infinity);
  assert.equal(chooseContourRace(board,20,20,red,old,root,plan,0),-1);
  if(f.id===905){assert.equal(plan,null);return;} // the successful attack remains intact
  assert.ok(plan);
  const i=chooseContourRace(board,20,20,red,old,root,plan,Infinity);
  if(f.id===902&&f.ply===172){assert.equal(i,-1);return;} // a strong counter-enclosure survives the reply comparison; do not trade it away.
  assert.ok(i>=0&&i!==old&&!board[i]);
  const play=j=>applyMove(board,j,20,20,1,2,undefined,red).board;
  const previous=play(old),after=play(i);
  assert.equal(after[i],1);assert.ok(materialScore(after)>=materialScore(previous));
  assert.ok(reserveMargin(after,20,20)>=reserveMargin(previous,20,20));
  const o=enclosed(after,20,20,1),e=enclosed(after,20,20,2);
  assert.ok(!root.masks[1].some((v,j)=>v&&!root.masks[2][j]&&!board[j]&&j!==i&&(!o[j]||e[j])));
  assert.equal(captureMoves(after,20,20,2,1,o,red).length,0);
  const before= strategicContours(previous,20,20,red,Infinity,plan.gaps,3);
  const next= strategicContours(after,20,20,red,Infinity,plan.gaps,3);
  const burdenA=contourExposure(before,plan.targets),burdenB=contourExposure(next,plan.targets);
  const debt=b=>{const d=anchorDistances(b,20,20,1);return plan.targets.reduce((n,j)=>n+Math.min(15,d[j]),0);};
  assert.ok(peak(next)<=peak(before)+1e-8);
  assert.ok(burdenB<=burdenA+1e-8);
  assert.ok(debt(after)<=debt(previous));
  assert.ok(peak(next)<peak(before)||burdenB<burdenA||debt(after)<debt(previous));
  if(f.id===906){assert.equal(peak(next),0);assert.equal(burdenB,0);}
});

test('integrated engine changes early wide-net defense without weakening winning opening',async t=>{
  const {chooseMove}=await import('../bot/index.js');
  t.mock.method(performance,'now',()=>0);
  for(const [id,ply,expected] of [[900,34,215],[906,80,221],[905,29,245],[905,35,183]]){
    const f=fixtures.find(q=>q.id===id&&q.ply===ply),g=new DotsGame(20,20);
    for(const m of f.moves)g.play(...m);
    const m=chooseMove({...g.snapshot(),you:f.you,moveNo:f.ply,timeLeftMs:900000,moveTimeoutMs:2000});
    assert.equal(m.x+20*m.y,expected);
  }
});

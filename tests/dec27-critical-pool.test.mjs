import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {DotsGame} from './support/arena-reference.mjs';
import {buildBoard,applyMove,enclosed,materialScore,reserveMargin,captureMoves} from '../bot/index.js';
import {scanField} from './support/v6/reserve-v6.js';
import {poolMove,pools} from './support/v6/pool-planner-v6.js';
import {tactical} from './support/v6/contour-tactical-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-critical-pool.json',import.meta.url)));
for(const f of fixtures)for(const mirror of [false,true])test(`critical contour and pool ${f.id}/${f.ply} mirrored ${mirror}`,()=>{
  const g=new DotsGame(20,20),xf=x=>mirror?19-x:x;
  for(const [x,y,c] of f.moves)assert.ok(g.play(xf(x),y,c).ok);
  const red=f.you==='red'?1:2,old=xf(f.old%20)+20*Math.floor(f.old/20);
  const {board:b}=buildBoard({...g.snapshot(),you:f.you}),root=scanField(b,20,20,red);
  const play=i=>applyMove(b,i,20,20,1,2,undefined,red).board;
  const baseline=play(old);
  const flags=f.expect[Number(mirror)];
  for(const [fn,expect] of [[tactical,flags.t],[poolMove,flags.p]]){
    assert.equal(fn(b,20,20,red,old,root,0),-1);
    const i=fn(b,20,20,red,old,root,Infinity);
    assert.equal(i>=0,expect);
    if(i<0)continue;
    assert.notEqual(i,old);assert.equal(b[i],0);const a=play(i);
    assert.equal(a[i],1);assert.ok(materialScore(a)>=materialScore(baseline));
    assert.ok(a.filter(v=>v===3).length<=baseline.filter(v=>v===3).length);
    assert.ok(reserveMargin(a,20,20)>=reserveMargin(baseline,20,20));
    const c=p=>captureMoves(p,20,20,2,1,enclosed(p,20,20,1),red)[0]?.count??0;
    assert.ok(c(a)<=c(baseline));
    const o=enclosed(a,20,20,1),e=enclosed(a,20,20,2);
    for(const before of [b,baseline]){
      const own=enclosed(before,20,20,1),foe=enclosed(before,20,20,2);
      assert.ok(!own.some((v,j)=>v&&!foe[j]&&!before[j]&&j!==i&&(!o[j]||e[j])));
    }
  }
});
test('diamond pool is a real enclosure, not counted as points before completion',()=>{
  const w=12,h=12,b=new Uint8Array(w*h),missing=[4+6*w,8+6*w];
  for(let y=4;y<=8;y++)for(let x=4;x<=8;x++)if(Math.abs(x-6)+Math.abs(y-6)===2&&!missing.includes(x+y*w))b[x+y*w]=1;
  const p=pools(b,w,h,1).find(q=>q.cut.length===2&&missing.every(i=>q.cut.includes(i)));
  assert.ok(p);assert.equal(p.free,5);assert.equal(materialScore(b),0);
  let after=b;for(const i of p.cut)after=applyMove(after,i,w,h,1,2,undefined,1).board;
  assert.equal(reserveMargin(after,w,h),5);assert.equal(materialScore(after),0);
  const invaded=applyMove(after,6+6*w,w,h,2,1,undefined,1).board;
  assert.equal(materialScore(invaded),1);
  assert.equal(pools(b,w,h,1,0),null);
});

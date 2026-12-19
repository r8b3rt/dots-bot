import test from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { chooseMove } from '../bot/index.js';

function game(w,h,seed) {
  const g=new DotsGame(w,h);
  for(let i=0;i<w*h-10;i++){
    const f=g.freeCells();
    assert.ok(g.play(...f[(i*243197+i*i*39+seed*(i*79+7))%f.length]).ok);
  }
  return g;
}

function oracle(g,ours,cache) {
  if(g.full) return g.scoreOf(ours)-g.scoreOf(3-ours);
  const k=g.turn+String.fromCharCode(...g.owner,...g.dead);
  if(cache.has(k))return cache.get(k);
  let result=g.turn===ours?-Infinity:Infinity;
  for(const [x,y] of g.freeCells()){
    const n=g.clone(); assert.ok(n.play(x,y).ok);
    const v=oracle(n,ours,cache);
    result=(g.turn===ours?Math.max:Math.min)(v,result);
  }
  cache.set(k,result);
  return result;
}

function controlledClock(fn,step=.0003) {
  let n=0;
  const desc=Object.getOwnPropertyDescriptor(performance,'now');
  Object.defineProperty(performance,'now',{configurable:true,value:()=>++n*step});
  try {return fn();}
  finally {if(desc)Object.defineProperty(performance,'now',desc);else delete performance.now;}
}

for(const [w,h,seed] of [[7,9,9],[10,7,19]]){
  test(`ten-cell proof backed by an independent oracle on ${w}×${h}`,()=>{
    const g=game(w,h,seed);
    const ours=g.turn, cache=new Map();
    const req={...g.snapshot(),you:ours===1?'red':'blue',timeLeftMs:900000,moveTimeoutMs:2000};
    const m=controlledClock(()=>chooseMove(req));
    const child=g.clone(); assert.ok(child.play(m.x,m.y).ok);
    const ending=oracle(child,ours,cache);
    assert.equal(ending,oracle(g,ours,cache));
    if(ours===2){
      const historical=g.clone(); assert.ok(historical.play(1,2).ok);
      assert.equal(ending,0);
      assert.equal(oracle(historical,ours,cache),-3);
    }else{
      const historical=g.clone(); assert.ok(historical.play(1,1).ok);
      assert.equal(ending,2);
      assert.equal(oracle(historical,ours,cache),1);
    }
    const short=controlledClock(()=>chooseMove({...req,moveTimeoutMs:1}),.2);
    assert.ok(g.isFree(short.x,short.y));
  });
}

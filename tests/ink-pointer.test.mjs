import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDropLayout, paintPigment, ripplePatch } from '../dashboard/ink-pointer.js';

const w = 160, h = 100;
const get = (a, x, y) => Array.from(a.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

test('local refraction does not move the rest of the pigment', () => {
  const base = new Uint8ClampedArray(w*h*4);
  const output = base.slice();
  paintPigment(base,w,h,'page',false,2,makeDropLayout('page',()=>.5));
  ripplePatch(base,output,w,h,119,27,19,1.2,2.1,{ left: 0, top: 0, width: w, height: h }, .9,.1);
  let changed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = get(base,x,y), b = get(output,x,y);
    if ((x-119)**2+(y-27)**2 >= 19**2) assert.deepEqual(b,a);
    else if (a.some((c,i) => c !== b[i])) changed++;
  }
  assert.ok(changed > 100, 'the colour itself deforms near the pointer');
});

test('each new scene uses a different drop count and keeps the larger drops', () => {
  for (const [kind, min] of [['page',3],['preview',2],['board',2]]) {
    let count;
    for (const r of [.01,.88,.36,.95,.1,.79]) {
      const drops = makeDropLayout(kind,()=>r,count);
      assert.notEqual(drops.length,count);
      assert.ok(drops.length >= min && drops.length <= min+1);
      assert.ok(drops.every(([, , a, b]) => a >= .35 && b >= .35));
      count = drops.length;
    }
  }
  const base = new Uint8ClampedArray(w*h*4);
  const drops = makeDropLayout('page',()=>.5);
  paintPigment(base,w,h,'page',false,0,drops);
  for (const [x,y] of drops) {
    const [red,green,blue,alpha] = get(base,Math.floor(w*x),Math.floor(h*y));
    assert.ok(alpha > 75 && red > green && red > blue);
  }
});

test('an opposite swipe pulls from the opposite side of the original drop', () => {
  const base = new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*4;
    base.set([x, y, 0, 240],i);
  }
  const output = new Uint8ClampedArray(4);
  const center = { left: 80, top: 50, width: 1, height: 1 };
  ripplePatch(base,output,w,h,80,50,24,1,0,center,1,0);
  assert.ok(output[0] < 70);
  ripplePatch(base,output,w,h,80,50,24,1,0,center,-1,0);
  assert.ok(output[0] > 90);
});

test('a contact first expands the pigment, then pulls it back and settles', () => {
  const base = new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)base.set([x,y,0,180],(y*w+x)*4);
  const out = new Uint8ClampedArray(4), patch={left:91,top:50,width:1,height:1};
  const paint = p => { ripplePatch(base,out,w,h,80,50,21,0,0,patch,0,0,p); return out[0]; };
  assert.ok(paint(.42)<91);
  assert.ok(paint(.87)>91);
  assert.equal(paint(1),91);
});

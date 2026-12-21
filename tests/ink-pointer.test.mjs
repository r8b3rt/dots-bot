import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { paintPigment, ripplePatch, wakeField, paintWakePatch } from '../dashboard/ink-pointer.js';

const w = 160, h = 100;
const get = (a, x, y) => Array.from(a.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

test('local refraction does not move the rest of the pigment', () => {
  const base = new Uint8ClampedArray(w*h*4);
  const output = base.slice();
  paintPigment(base,w,h,'page',false,2);
  ripplePatch(base,output,w,h,119,27,19,1.2,2.1,{ left: 0, top: 0, width: w, height: h }, .9,.1);
  let changed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = get(base,x,y), b = get(output,x,y);
    if ((x-119)**2+(y-27)**2 >= 19**2) assert.deepEqual(b,a);
    else if (a.some((c,i) => c !== b[i])) changed++;
  }
  assert.ok(changed > 100, 'the colour itself deforms near the pointer');
});

test('colored bands are attached to opposite edges and the center stays quiet', () => {
  const base=new Uint8ClampedArray(w*h*4);
  for(const kind of ['page','section','preview','board'])for(const light of [false,true])for(const t of [0,2,7,12]){
    paintPigment(base,w,h,kind,light,t);
    for(const y of [8,36,64,90]){
      const blue=get(base,2,y), purple=get(base,w-3,y);
      assert.ok(blue[2]>blue[0]&&blue[3]>15, 'blue light runs along the left edge');
      assert.ok(purple[0]>purple[2]&&purple[3]>15, 'wine light runs along the right edge');
      for(const x of [72,80,87])assert.ok(get(base,x,y)[3]<25,'the middle has no red hotspot');
      // Both sides brighten toward an actual edge, not to an isolated blob.
      for(let x=79;x>1;x--)assert.ok(get(base,x-1,y)[3]+1>=get(base,x,y)[3]||x>65);
      for(let x=80;x<w-1;x++)assert.ok(get(base,x+1,y)[3]+1>=get(base,x,y)[3]||x<95);
    }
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

test('the role-page light continues to drift', () => {
  const a=new Uint8ClampedArray(w*h*4), b=a.slice();
  paintPigment(a,w,h,'section',false,1);
  paintPigment(b,w,h,'section',false,2.1);
  let moved=0;
  for(let i=3;i<a.length;i+=4) if(Math.abs(a[i]-b[i])>6)moved++;
  assert.ok(moved>300);
});

test('a water wake travels outward, survives the next stroke, and settles', () => {
  const first={x:35,y:40,vx:1,vy:0,radius:14,force:4,at:0};
  const second={x:105,y:43,vx:0,vy:1,radius:12,force:4,at:360};
  const start=wakeField([first],80,w,h);
  const later=wakeField([first],430,w,h);
  const both=wakeField([first,second],430,w,h);
  assert.ok(later.waves[0].crest>start.waves[0].crest);
  assert.ok(later.waves[0].force<start.waves[0].force);
  assert.deepEqual(both.waves[0],later.waves[0]);
  assert.equal(wakeField([first,second],1341,w,h).waves.length,0);

  const base=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)base.set([x,y,60,175],(y*w+x)*4);
  const out=base.slice();
  paintWakePatch(base,out,w,h,{...both,left:0,top:0,width:w,height:h});
  assert.deepEqual(get(out,75,43),get(base,75,43));
  assert.deepEqual(get(out,140,80),get(base,140,80));
  assert.ok(!out.every((v,i)=>v===base[i]));
});

test('the warm lower corner stays on the edge but keeps drifting',()=>{
  const a=new Uint8ClampedArray(w*h*4), rightEdge=new Set();
  for(let t=0;t<42;t+=.5){
    paintPigment(a,w,h,'page',false,t);
    for(const y of [86,94,98]){
      assert.ok(get(a,126,y)[3]<75&&get(a,112,y)[3]<52,'no heavy warm pool away from the lower edge');
      const edge=get(a,157,y);
      assert.ok(edge[0]>edge[2]&&edge[3]>25,'the warm edge remains visible');
      rightEdge.add(edge[3]);
    }
  }
  assert.ok(rightEdge.size>14);
});

test('pigment fast path matches the pre-optimization raster in both themes', () => {
  const side=9, pixels=new Uint8ClampedArray(side*side*4);
  const frames=createHash('sha256');
  for(const kind of ['page','section','preview','board'])
    for(const light of [true,false])
      for(const phase of [0,2,7,12,24,52]){
        paintPigment(pixels,side,side,kind,light,phase);
        frames.update(pixels);
      }
  assert.equal(frames.digest('hex'),'1941096744c6a21c8b2004c6e0a7ca355083cdc7229f5957ce4d36e4b3e4c4bc');
});

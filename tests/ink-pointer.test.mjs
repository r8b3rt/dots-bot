import test from 'node:test';
import assert from 'node:assert/strict';
import { paintPigment, ripplePatch } from '../dashboard/ink-pointer.js';

const w = 160, h = 100;
const get = (a, x, y) => Array.from(a.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

test('local refraction does not move the rest of the pigment', () => {
  const base = new Uint8ClampedArray(w*h*4);
  const output = base.slice();
  paintPigment(base,w,h,'page',false,2);
  ripplePatch(base,output,w,h,119,27,19,1.2,2.1,{ left: 0, top: 0, width: w, height: h });
  let changed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = get(base,x,y), b = get(output,x,y);
    if ((x-119)**2+(y-27)**2 >= 19**2) assert.deepEqual(b,a);
    else if (a.some((c,i) => c !== b[i])) changed++;
  }
  assert.ok(changed > 100, 'the colour itself deforms near the pointer');
});

test('the idle desktop map has several visible warm regions', () => {
  const base = new Uint8ClampedArray(w*h*4);
  paintPigment(base,w,h,'page',false,0);
  for (const [x,y] of [[20,27],[127,24],[46,82],[149,75]]) {
    const [red,green,blue,alpha] = get(base,x,y);
    assert.ok(alpha > 75 && red > green && red > blue, JSON.stringify({x,y,red,green,blue,alpha}));
  }
});

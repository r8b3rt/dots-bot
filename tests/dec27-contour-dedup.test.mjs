import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {strategicContours} from './support/v6/strategic-contours-v6.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-contour-dedup.json',import.meta.url)));
for(const f of fixtures)test(`exact contour equivalence ${f.id}/${f.ply}/${f.red}`,()=>{
  const b=Uint8Array.from(f.b,Number);
  assert.deepEqual(strategicContours(b,20,20,f.red,Infinity,8,2,true),f.expected);
  assert.equal(strategicContours(b,20,20,f.red,0,8,2,true),null);
});

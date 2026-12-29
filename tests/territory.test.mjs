import test from 'node:test';
import assert from 'node:assert/strict';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, captureTopology, chooseMove } from '../bot/index.js';
import { territoryPlans, escapeRoutes } from '../bot/territory.js';

function neighbours(w) {
  return Array.from({length:w*w}, (_,i) =>
    [i-w,i+w,i-1,i+1].filter(j => j>=0 && j<w*w && Math.abs(i%w-j%w)<=1));
}

function diamond(w,side) {
  const g = new DotsGame(w,w), centre = w>>1, radius = Math.floor(w/4);
  const gaps = [];
  for (let i=0; i<w*w; i++) {
    const x = i%w, y = Math.floor(i/w);
    if (Math.abs(x-centre)+Math.abs(y-centre)!==radius) continue;
    if (Math.abs(x-centre)===3 && (x>centre || y<centre)) gaps.push(i);
    else assert.ok(g.play(x,y,side).ok);
  }
  assert.ok(g.play(centre,centre,3-side).ok);
  return {g,gaps};
}

test('a wide reserve behind a three-gap wall matters even with just one victim', () => {
  const w = 50;
  for (const side of [1,2]) {
    const {g,gaps} = diamond(w,side);
    const req = {...g.snapshot(),you:'red',moveTimeoutMs:1000,timeLeftMs:900000};
    const {board} = buildBoard(req);
    const plans = territoryPlans(board,neighbours(w),side,
      captureTopology(board,w,w,side,3-side),captureTopology(board,w,w,3-side,side),
      18,()=>false);
    assert.equal(plans.length,1);
    const [plan] = plans;
    assert.equal(plan.stones,1);
    assert.equal(plan.pool,264);
    assert.deepEqual(new Set(plan.exits),new Set(gaps));
    for (const i of gaps) assert.ok(plan.gains.get(i)>0);
    const m = chooseMove(req);
    assert.ok(gaps.includes(m.x+w*m.y));
    assert.ok(g.play(m.x,m.y,1).ok);
    for (const i of gaps) {
      if (!g.owner[i]) assert.ok(g.play(i%w,Math.floor(i/w),side).ok);
    }
    assert.equal(g.scoreOf(side),Number(side===1));
  }
});

test('orthogonal escapes share the cost of the missing boundary connection', () => {
  const w = 7, b = new Uint8Array(w*w);
  for (const i of [10,17,24,31]) b[i] = 1;
  const paths = () => escapeRoutes(b,neighbours(w),1,captureTopology(b,w,w,1,2));
  const open = paths();
  assert.equal(open.distance[31],1);
  assert.equal(open.weight[3],4);
  b[3] = 1;
  assert.equal(paths().distance[31],0);
  b[3] = 2;
  assert.equal(paths().distance[31],2);
});

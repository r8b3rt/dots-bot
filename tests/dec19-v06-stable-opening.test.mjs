import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, chooseMove, materialScore, reserveMargin, applyMove } from '../bot/index.js';
import { scanField } from '../bot/reserve-v6.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec19-opening-stability.json', import.meta.url), 'utf8'));

function chooseAtRate(req, rate) {
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  let ticks = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => (++ticks) * rate });
  try {
    return chooseMove(req);
  } finally {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else delete performance.now;
  }
}

for (const fixture of fixtures) {
  test(`ширина поиска дебюта не меняет ход при разной скорости: ${fixture.id}/${fixture.ply}`, () => {
    const w=20,h=20;
    const g=new DotsGame(w,h);
    for(const [x,y,color] of fixture.moves) assert.ok(g.play(x,y,color).ok);
    const req={...g.snapshot(),you:fixture.you,timeLeftMs:900000,moveTimeoutMs:950};
    const [x,y]=fixture.expected;
    for(const rate of [0.015,0.05,0.25]) assert.deepEqual(chooseAtRate(req,rate),{x,y});
    const {board}=buildBoard(req);
    const red=fixture.you==='red'?1:2;
    const root=scanField(board,w,h,red);
    const chosen=applyMove(board,y*w+x,w,h,1,2,root.masks[2],red).board;
    const reply=scanField(chosen,w,h,red);
    const floor=Math.min(materialScore(chosen),...reply.captures[2].map(({index})=>
      materialScore(applyMove(chosen,index,w,h,2,1,reply.masks[1],red).board)));
    assert.ok(floor>=fixture.floor);
    assert.ok(reserveMargin(chosen,w,h)>=fixture.reserve);
  });
}

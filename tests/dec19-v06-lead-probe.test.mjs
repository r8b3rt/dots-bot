import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, materialScore, enclosed } from '../bot/index.js';
import { makeLeadProbe } from '../bot/lead-probe-v6.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/dec19-lead-probe.json', import.meta.url), 'utf8'));

function compare(board, w, h, red) {
  const ours=enclosed(board,w,h,1);
  const probe=makeLeadProbe(board,w,h,red,ours);
  let checked=0;
  let full=0;
  for(let i=0;i<board.length;i++){
    if(board[i])continue;
    const expected=applyMove(board,i,w,h,2,1,ours,red).board;
    const actual=probe(i);
    assert.deepEqual(actual.after,expected);
    assert.equal(actual.score,materialScore(expected));
    assert.deepEqual(actual.defender,enclosed(expected,w,h,1));
    checked++;
    full+=Number(!actual.unchanged);
  }
  return {checked,full};
}

for (const fixture of fixtures) {
  for (const mirror of [false,true]) {
    test(`быстрая проверка всех ходов в защите: ${fixture.id}/${fixture.ply}, зеркало=${mirror}`, () => {
      const w=20,h=20;
      const game=new DotsGame(w,h);
      for(const [x,y,c] of fixture.moves) assert.ok(game.play(mirror?w-1-x:x,y,c).ok);
      const {board}=buildBoard({...game.snapshot(),you:fixture.you});
      const {checked}=compare(board,w,h,fixture.you==='red'?1:2);
      assert.ok(checked>=30);
    });
  }
}

test('несогласованные признаки живых точек требуют полного пересчёта', () => {
  const w=7,h=5;
  const board=new Uint8Array(w*h);
  board[2*w+2]=4;
  assert.deepEqual(compare(board,w,h,1),{checked:34,full:34});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, buildBoard, captureMoves, enclosed, materialScore, reserveMargin } from '../bot/index.js';
import { contourGuard } from '../bot/contour-guard-v6.js';
import { scanField } from '../bot/reserve-v6.js';
import { proveForkGain } from '../bot/fork-defense.js';

const { request, block, previous } = JSON.parse(readFileSync(new URL('./fixtures/dec19-contour-guard.json',import.meta.url)));
const position = buildBoard(request);

for (const map of [(x,y)=>[x,y],(x,y)=>[19-x,y],(x,y)=>[y,x]]) {
  test('preempt the distant contour without spending the reserve', () => {
    const {board: original, width, height} = position;
    const at = i => { const [x,y] = map(i%width,Math.floor(i/width)); return y*width+x; };
    const board = original.slice();
    original.forEach((value,i)=>{board[at(i)]=value;});
    const scan = scanField(board,width,height,2);
    const index = at(block.y*width+block.x);
    assert.deepEqual(scan.captures.slice(1).map(x=>x.length),[0,0]);
    assert.equal(contourGuard(board,width,height,2,scan,-Infinity),-1);
    assert.equal(contourGuard(board,width,height,2,scan,Infinity),index);
    const alternate = applyMove(board,index,width,height,1,2,undefined,2).board;
    assert.equal(materialScore(alternate),materialScore(board));
    assert.ok(reserveMargin(alternate,width,height)>=reserveMargin(board,width,height));
    const other = applyMove(board,at(previous.y*width+previous.x),width,height,1,2,undefined,2).board;
    const move = (p,i,c) => applyMove(p,i,width,height,c,3-c,undefined,2).board;
    const after = move(other,index,2);
    // Re-check the historical branch using exact simulation for all replies,
    // without the contour detector's quiet-response shortcut.
    for(const response of scan.free.filter(i=>i!==index&&!after[i])) {
      const defended=move(after,response,1);
      const forks=scanField(defended,width,height,2).free.some(prep=>{
        const ready=move(defended,prep,2);
        const score=materialScore(ready);
        if(score<=0) return true;
        const ends=captureMoves(ready,width,height,2,1,enclosed(ready,width,height,1),2)
          .filter(({index})=>materialScore(move(ready,index,2))<=0).map(({index})=>index);
        return ends.length>=2&&proveForkGain(ready,2,ends,move,Infinity,score)>=score;
      });
      assert.ok(forks, 'the threat must survive every first defense');
    }
  });
}

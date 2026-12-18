import test from 'node:test';
import assert from 'node:assert/strict';
import { enclosed, captureMoves } from '../bot/index.js';
import { finishCuts } from '../bot/finish-cuts-v6.js';

test('finish-square cut masks match full enclosure after every legal wall placement', () => {
  let state=8721077;
  const rand=cap=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return (state>>>8)%cap;
  };
  let checked=0, newlySealed=0;
  for (const [width,height] of [[5,13],[13,5],[12,17],[20,20],[23,21]]) {
    for(let trial=0;trial<22;trial++){
      const board=Uint8Array.from({length:width*height},()=>{
        const v=rand(100);return v<30+trial%8?1:v<56?2:0;
      });
      for(const wall of [1,2]){
        const before=enclosed(board,width,height,wall);
        const possible=captureMoves(board,width,height,wall,0,new Uint8Array(board.length),wall);
        const finish=new Set();
        const sample=possible.slice(0,3);
        for(const cut of sample){
          const placed=board.slice();
          placed[cut.index]=wall;
          const after=enclosed(placed,width,height,wall);
          for(let index=0;index<board.length&&finish.size<4;index++){
            if(!board[index]&&index!==cut.index&&!before[index]&&after[index])finish.add(index);
          }
        }
        for(let attempt=0;finish.size<8&&attempt<200;attempt++){
          const i=rand(board.length);
          if(!board[i])finish.add(i);
        }
        const list=[...finish], actual=finishCuts(board,width,wall,list);
        for(let answer=0;answer<board.length;answer++){
          if(board[answer])continue;
          const next=board.slice();
          next[answer]=wall;
          const after=enclosed(next,width,height,wall);
          for(let bit=0;bit<list.length;bit++){
            const i=list[bit];
            if(i===answer||before[i])continue;
            assert.equal(Boolean(actual[answer]&(1<<bit)),Boolean(after[i]));
            checked++;
            newlySealed+=Number(after[i]);
          }
        }
      }
    }
  }
  assert.ok(checked>95000);
  assert.ok(newlySealed>100);
});

test('an isolated extra wall cannot introduce a new single-cell closing move', () => {
  let rng=7119;
  for(const [w,h] of [[5,9],[9,5],[14,14]])for(let run=0;run<25;run++){
    const p=Uint8Array.from({length:w*h},()=>{
      rng=(Math.imul(rng,1664525)+1013904223)>>>0;
      const r=(rng>>>16)%8;
      return r<2?1:r<4?2:0;
    });
    const terrain=new Uint8Array(p.length), base=captureMoves(p,w,h,2,1,terrain,2);
    for(let i=0;i<p.length;i++){
      if(p[i])continue;
      const x=i%w,y=i/w|0;
      let neighbor=false;
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
        if(x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h&&p[i+dx+dy*w]===2)neighbor=true;
      }
      if(neighbor)continue;
      p[i]=2;
      assert.deepEqual(captureMoves(p,w,h,2,1,terrain,2),base.filter(m=>m.index!==i));
      p[i]=0;
    }
  }
});

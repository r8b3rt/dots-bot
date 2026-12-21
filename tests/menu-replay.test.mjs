import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove } from '../bot/index.js';
import { createBackdropGame, createExhibition, planBackdropMotif } from '../dashboard/menu-replay.js';
import { backdropMotifs } from '../dashboard/backdrop-motifs.js';

function randomFrom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

test('live exhibits generate different, legal full games using both colors', () => {
  const games = new Set(), sizes = new Set();
  let gamesWithCaptures = 0;
  let lastOpening;
  for (let seed = 0; seed < 18; seed++) {
    const replay = createExhibition({ size: 7 + (seed % 3), random: randomFrom(Math.imul(seed + 11, 0x9e3779b9)), lastOpening });
    const trace = [];
    let board = new Uint8Array(replay.n ** 2), captures = 0;
    let frame;
    while ((frame = replay.step())) {
      const color = trace.length % 2 + 1;
      assert.equal(frame.color, color === 1 ? 'red' : 'blue');
      assert.equal(board[frame.index], 0);
      const ref = applyMove(board, frame.index, replay.n, replay.n, color, 3 - color, undefined, 1);
      assert.deepEqual(frame.board, ref.board);
      const score = [0, 0, 0], newCaptures = [0, 0, 0];
      let revived = 0;
      for (let i = 0; i < board.length; i++) {
        const v = frame.board[i], before = board[i];
        if (v > 2) {
          score[5 - v]++;
          assert.ok(frame.masks[5 - v][i], 'captured stone is covered');
          if (v !== before) newCaptures[5 - v]++;
        }
        if (before > 2 && v < 3) revived++;
      }
      assert.equal(frame.revived, revived);
      assert.deepEqual(frame.score, score);
      assert.deepEqual(frame.captured, newCaptures);
      captures += newCaptures[1] + newCaptures[2];
      board = frame.board;
      trace.push(frame.index);
      assert.equal(frame.ended, trace.length === replay.n ** 2);
    }
    assert.equal(trace.length, replay.n ** 2);
    assert.notDeepEqual(replay.opening, lastOpening);
    lastOpening = replay.opening;
    sizes.add(replay.n);
    games.add(replay.n + ':' + trace.join(','));
    if (captures > 0) gamesWithCaptures++;
  }
  assert.equal(games.size, 18);
  assert.equal(sizes.size, 3);
  assert.ok(gamesWithCaptures >= 14);
});

test('same random seed can reproduce a game for debugging, never repeats its immediate opening', () => {
  const make = lastOpening => createExhibition({ size: 9, random: randomFrom(23), lastOpening });
  const a = make(), b = make();
  assert.equal(a.step().index, b.step().index);
  assert.notEqual(make(a.opening).step().index, a.opening.index);
  assert.notEqual(createExhibition({ lastOpening: a.opening }).n, a.n);
});

test('fullscreen exhibition spreads out with legal moves and ends before the drawings get crowded', () => {
  const width=30,height=23, game=createBackdropGame({width,height,random:randomFrom(3712)});
  let board=new Uint8Array(width*height), frame, ply=0;
  const sectors=new Set();
  const motifs=new Map();
  let ended=false;
  while ((frame=game.step())) {
    assert.equal(board[frame.index],0);
    const color=ply%2+1;
    if (frame.formation) {
      assert.ok(frame.motifCells[frame.index]);
      motifs.set(frame.formation,(motifs.get(frame.formation)??0)+1);
    }
    assert.equal(frame.color,color);
    if (ply<80 || ply%30===0) {
      assert.deepEqual(frame.board,applyMove(board,frame.index,width,height,color,3-color,undefined,1).board);
      sectors.add(Math.floor(frame.index%width/(width/3))+3*Math.floor(Math.floor(frame.index/width)/(height/3)));
    }
    board=frame.board;
    assert.ok(!ended,'the terminal frame is last');
    ended=frame.ended;
    assert.equal(frame.ply,++ply);
  }
  assert.ok(ended);
  assert.ok(ply>=60 && ply<=Math.floor(width*height*.28),String(ply));
  assert.ok(sectors.size >= 7);
  assert.ok(motifs.size>=2,'the same game includes several different silhouettes');
  assert.ok(frame===null);
});

test('early reset never abandons a silhouette already being drawn, on desktop or phone', () => {
    for (const [width,height] of [[16,30],[30,30],[58,30],[58,46]]) for (let seed=0;seed<8;seed++) {
      const game=createBackdropGame({width,height,random:randomFrom(seed*9173+4)});
      const group=[null,new Set(),new Set()];
      let frame, last;
      while ((frame=game.step())) {
        if (frame.formation) group[frame.color].add(frame.index);
        last=frame;
      }
      assert.ok(last.ended);
      assert.ok(last.ply<=Math.min(Math.floor(width*height*.28),200),width+'x'+height+' seed '+seed+': '+last.ply);
      for (const color of [1,2]) {
        assert.ok(group[color].size>=12,'both sides completed a figure');
        let activeEdges=0;
        for (const [a,b,c] of last.motifLinks) if (c===color && (group[c].has(a)||group[c].has(b))) {
          assert.ok(group[c].has(a)&&group[c].has(b),'started outline has all its points');
          activeEdges++;
        }
        assert.ok(activeEdges>=10);
      }
    }
});

test('all 30 requested silhouettes plus the sun fit a live board', () => {
  assert.equal(backdropMotifs.length,31);
  assert.equal(new Set(backdropMotifs.map(m=>m.name)).size,31);
  for(const [w,h] of [[16,30],[46,30],[58,46]])for(let i=0;i<backdropMotifs.length;i++){
    const motif=backdropMotifs[i], board=new Uint8Array(w*h);
    const plan=planBackdropMotif(board,w,h,1,randomFrom(i+6),new Set(),i);
    assert.equal(plan.name,motif.name,motif.name+' on '+w+' × '+h);
    assert.ok(plan.cells.length>=12,motif.name);
    assert.equal(new Set(plan.cells).size,plan.cells.length);
    assert.ok(plan.cells.every(n=>n>=0&&n<board.length));
    const cells=new Set(plan.cells);
    assert.ok(plan.links.every(([a,b])=>cells.has(a)&&cells.has(b)&&a!==b&&
      Math.max(Math.abs(a%w-b%w),Math.abs(Math.floor(a/w)-Math.floor(b/w)))===1),motif.name);
  }
});

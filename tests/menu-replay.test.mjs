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

test('background keeps drawing while old individual dots and completed figures fade independently', () => {
  for (const [width,height] of [[16,30],[46,30],[58,46]]) {
    const game=createBackdropGame({width,height,random:randomFrom(3712)});
    let board=new Uint8Array(width*height), ids=new Uint32Array(board.length), lastPid=0;
    let lastFigures=new Map(), lastFadeDots=new Set(), retiredDots=0, retiredFigures=0;
    const visited=[null,new Set(),new Set()], drawn=new Map(), names=new Set(), completedAt=new Map(), fadingAt=new Map();
    for(let ply=1;ply<=650;ply++) {
      const f=game.step(), color=1+(ply+1)%2;
      assert.equal(f.ply,++lastPid);
      assert.equal(f.color,color);
      const figures=new Map(f.figures.map(s=>[s.id,s]));
      for(const s of figures.values()) {
        visited[s.color].add(s.zone); names.add(s.name);
        if(s.complete&&!completedAt.has(s.id)) completedAt.set(s.id,ply);
        if(s.fading) {
          if(!fadingAt.has(s.id)) fadingAt.set(s.id,ply);
          assert.ok(fadingAt.get(s.id)-completedAt.get(s.id)>=48,'keep completed art visible before dissolving');
          assert.ok(s.complete,'a drawing must be complete before it fades');
          assert.ok(s.links.every(([a,b])=>drawn.get(s.id)?.has(a)&&drawn.get(s.id)?.has(b)));
        }
      }
      const gone=new Set();
      for(let i=0;i<ids.length;i++) if(ids[i]&&ids[i]!==f.unitAt[i]) {
        gone.add(ids[i]); board[i]=0;
      }
      for(const id of gone) {
        if(lastFigures.has(id)) { assert.ok(lastFigures.get(id).fading); assert.ok(!figures.has(id)); assert.equal(ply-fadingAt.get(id),12); retiredFigures++; }
        else { assert.ok(lastFadeDots.has(id)); retiredDots++; }
      }
      assert.ok(f.index>=0, 'a visible move normally fits');
      assert.equal(board[f.index],0);
      if(ply%9===0) assert.deepEqual(f.board,applyMove(board,f.index,width,height,color,3-color,undefined,1).board);
      if(f.formation) {
        const id=f.unitAt[f.index];
        if(!drawn.has(id)) drawn.set(id,new Set());
        drawn.get(id).add(f.index);
      }
      const occupied=f.board.reduce((sum,v)=>sum+Number(!!v),0);
      assert.ok(occupied<=Math.ceil(board.length*.37), 'the background keeps negative space');
      if(ply>70) assert.ok(occupied>=20,'retiring artwork never blanks the entire board');
      board=f.board.slice(); ids=f.unitAt.slice(); lastFigures=figures; lastFadeDots=new Set(f.fadingDots.map(dot=>dot.id));
    }
    assert.ok(retiredDots>30 && retiredFigures>=5);
    assert.ok(visited[1].size>=3 && visited[2].size>=3);
    assert.ok(names.size>=8);
  }
});

test('background checkpoints resume mid-drawing and mid-fade without moving existing dots', () => {
  const random=()=>.327;
  const game=createBackdropGame({width:45,height:30,random});
  for(let i=0;i<142;i++) game.step();
  const snapshot=JSON.parse(JSON.stringify(game.checkpoint()));
  const resumed=createBackdropGame({width:snapshot.width,height:snapshot.height,checkpoint:snapshot,random});
  assert.deepEqual(resumed.frame(),game.frame());
  assert.deepEqual(resumed.checkpoint(),snapshot);
  const {stones,...metadata}=snapshot;
  const visible=game.frame();
  const oldSnapshot={...metadata,board:[...visible.board],unitAt:[...visible.unitAt]};
  const legacy=createBackdropGame({width:snapshot.width,height:snapshot.height,checkpoint:oldSnapshot,random});
  assert.deepEqual(legacy.frame(),visible);
  assert.ok(JSON.stringify(snapshot).length<JSON.stringify(oldSnapshot).length);
  for(let i=0;i<200;i++) assert.deepEqual(resumed.step(),game.step());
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

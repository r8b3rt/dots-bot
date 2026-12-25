import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove } from '../bot/index.js';
import { backdropGallerySize, backdropDotLimit, backdropLattice, backdropCoverage, boxesOverlap, createBackdropGame, createExhibition, planBackdropMotif, primeBackdrop, territoryPaths } from '../dashboard/menu-replay.js';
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

test('background keeps seven finished figures and expires each independent queue in appearance order', () => {
  for (const [width,height] of [[46,42],[46,58],[58,58]]) {
    const game=createBackdropGame({width,height,random:randomFrom(3712)});
    let board=new Uint8Array(width*height), ids=new Uint32Array(board.length);
    let lastFigures=new Map(), lastFadeDots=new Set(), retiredDots=0, retiredFigures=0;
    let highFigure=0, highDot=0, primeAt=0;
    const visited=[null,new Set(),new Set()], drawn=new Map(), fadingAt=new Map(), names=new Set();
    for(let ply=1;ply<=1100;ply++) {
      const f=game.step(), color=1+(ply+1)%2;
      assert.equal(f.ply,ply); assert.equal(f.color,color);
      const figures=new Map(f.figures.map(s=>[s.id,s]));
      const visible=f.figures.filter(s=>s.complete&&!s.fading).length;
      if(visible>=7&&!primeAt)primeAt=ply;
      if(primeAt)assert.ok(visible>=7,'seven complete figures survive each retirement');
      else assert.equal(f.fadingDots.length+f.figures.filter(s=>s.fading).length,0);
      for(const s of figures.values()) {
        visited[s.color].add(s.zone); names.add(s.name);
        if(s.fading) {
          assert.ok(s.complete);
          assert.ok(s.links.every(([a,b])=>drawn.get(s.id)?.has(a)&&drawn.get(s.id)?.has(b)));
          if(!fadingAt.has(s.id)) {assert.ok(s.id>highFigure);highFigure=s.id;fadingAt.set(s.id,ply);}
        }
      }
      for(const dot of f.fadingDots) if(!lastFadeDots.has(dot.id)) {assert.ok(dot.id>highDot);highDot=dot.id;}
      const gone=new Set();
      for(let i=0;i<ids.length;i++) if(ids[i]&&ids[i]!==f.unitAt[i]) {gone.add(ids[i]);board[i]=0;}
      for(const id of gone) {
        if(lastFigures.has(id)) { assert.ok(lastFigures.get(id).fading); assert.ok(!figures.has(id)); assert.equal(ply-fadingAt.get(id),15); retiredFigures++; }
        else { assert.ok(lastFadeDots.has(id)); retiredDots++; }
      }
      assert.ok(f.index>=0);
      assert.equal(board[f.index],0);
      if(ply%9===0) assert.deepEqual(f.board,applyMove(board,f.index,width,height,color,3-color,undefined,1).board);
      if(f.formation) {
        const id=f.unitAt[f.index];
        if(!drawn.has(id)) drawn.set(id,new Set());
        drawn.get(id).add(f.index);
      }
      assert.ok(f.board.reduce((sum,v)=>sum+Number(!!v),0)<=Math.ceil(board.length*.30));
      board=f.board.slice(); ids=f.unitAt.slice(); lastFigures=figures; lastFadeDots=new Set(f.fadingDots.map(dot=>dot.id));
    }
    assert.ok(primeAt>0&&primeAt<570);
    assert.ok(retiredDots>55 && retiredFigures>=5);
    assert.ok(visited[1].size>=4 && visited[2].size>=4);
    assert.ok(names.size>=12);
  }
});

test('background mini-matches capture both colors in legal moves and rotate on both sides', () => {
  for(const [width,height] of [[46,42],[58,58]]) {
    const game=createBackdropGame({width,height,random:randomFrom(3712)});
    const opening=primeBackdrop(game);
    assert.equal(new Set(opening.figures.filter(f=>f.complete).map(f=>(f.box[0]+f.box[2])/2>=width/2)).size,2);
    let previous=new Map(opening.matches.map(m=>[m.id,m])), retired=0;
    const captured=new Set(), sites=new Set();
    for(let i=0;i<760;i++) {
      const frame=game.step(), following=new Map(frame.matches.map(m=>[m.id,m]));
      assert.ok(following.size<=3);
      for(const m of following.values()) {
        const p=previous.get(m.id);
        sites.add(m.x>=width/2);
        if(p&&m.moves!==p.moves) {
          assert.equal(m.moves,p.moves+1);
          const index=m.board.findIndex((v,i)=>v&&!p.board[i]);
          assert.ok(index>=0);
          const color=1+(p.moves%2);
          assert.deepEqual(m.board,applyMove(p.board,index,m.n,m.n,color,3-color,undefined,1).board);
        }
        for(const color of [1,2])if(m.score[color])captured.add(color);
      }
      for(const m of previous.values())if(!following.has(m.id)) {assert.notEqual(m.retireMs,null);retired++;}
      previous=following;
    }
    assert.equal(captured.size,2);
    assert.equal(sites.size,2);
    assert.ok(retired>=4);
  }
});

test('the first frame is already populated on narrow and wide screens', () => {
  for(const [width,height] of [[46,42],[58,58]]) {
    const frame=primeBackdrop(createBackdropGame({width,height,random:randomFrom(581)}));
    assert.ok(frame.figures.filter(s=>s.complete&&!s.fading).length>=7);
    assert.ok(frame.scattered>=62);
  }
});

test('new galleries use varied anchors, without crowding the artwork', () => {
  for(const [width,height] of [[46,42],[58,58]]) {
    const xs=new Set(), ys=new Set(), sites=new Set();
    for(let seed=1;seed<=12;seed++) {
      const game=createBackdropGame({width,height,random:randomFrom(Math.imul(seed,0x9e3779b9))});
      const frame=primeBackdrop(game);
      const figures=frame.figures.filter(f=>f.complete&&!f.fading);
      assert.ok(figures.length>=7, 'seed '+seed+' on '+width+'x'+height);
      for(const [i,figure] of frame.figures.entries()) {
        const {left,top}=backdropMotifs.find(m=>m.name===figure.name).bounds;
        const [l,t,r,b]=figure.box;
        assert.ok(l>=0&&t>=0&&r<width&&b<height);
        assert.ok(!frame.figures.slice(0,i).some(other=>boxesOverlap(other.box,figure.box,1)));
        const x=l-left,y=t-top;
        xs.add(x);ys.add(y);sites.add(x+','+y);
      }
    }
    assert.ok(xs.size>=width/2 && ys.size>=height/2);
    assert.ok(sites.size>=55);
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

test('all 171 silhouettes are distinct, compact figures made from legal dot links', () => {
  assert.equal(backdropMotifs.length,171);
  assert.equal(new Set(backdropMotifs.map(m=>m.name)).size,171);
  assert.equal(new Set(backdropMotifs.map(m=>JSON.stringify(m.walks))).size,171);
  for(const [w,h] of [[16,30],[46,30],[58,46]])for(let i=0;i<backdropMotifs.length;i++){
    const motif=backdropMotifs[i], board=new Uint8Array(w*h);
    assert.ok(motif.bounds.right-motif.bounds.left<=14 && motif.bounds.bottom-motif.bounds.top<=13,motif.name);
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

test('play pockets reserve space from every decorative figure and other matches', () => {
  const game=createBackdropGame({width:46,height:42,random:randomFrom(7712)});
  let finished=0;
  for(let turn=0;turn<780;turn++){
    const frame=game.step();
    const matchBoxes=frame.matches.map(m=>[m.x-3,m.y-3,m.x+3,m.y+3]);
    const shapeBoxes=frame.figures.map(f=>f.box);
    for(const [i,box] of matchBoxes.entries()){
      assert.ok(!shapeBoxes.some(s=>boxesOverlap(s,box,1)));
      assert.ok(!matchBoxes.slice(0,i).some(m=>boxesOverlap(m,box,1)));
    }
    if(frame.matches.some(m=>m.score[1]+m.score[2]>0))finished++;
  }
  assert.ok(finished>40);
});

test('background figures, loose points and mini-games use one responsive square lattice', () => {
  for(const [w,h] of [[320,740],[390,844],[844,390],[1920,1080]]) {
    const plane=backdropLattice(46,42,w,h);
    const a=plane.place([2,4,14,16]), b=plane.place([19,19,25,25]), d=plane.scatter(13,40);
    const origin=a.point(2,4);
    for(const point of [a.point(8,10),b.point(21,24),d.point(13,40)]) for(let k=0;k<2;k++){
      const delta=point[k]-origin[k];
      const node=point[k]-plane.offset[k]-plane.step/2;
      assert.ok(Math.abs(node-Math.round(node/plane.step)*plane.step)<.055);
      assert.ok(Math.abs(delta-Math.round(delta/plane.step)*plane.step)<.11);
    }
    const [x,y]=b.point(19,19), [xx,yy]=b.point(20,20);
    assert.ok(Math.abs(xx-x-(yy-y))<.11);
  }
});

test('a captured stone fills the diamond up to the four living border stones', () => {
  const n=5,i=12,board=new Uint8Array(n*n), mask=new Uint8Array(n*n);
  board[i]=4;mask[i]=1;for(const wall of [7,11,13,17])board[wall]=1;
  const {fill,outline}=territoryPaths(mask,board,1,n,j=>[j%n,Math.floor(j/n)]);
  assert.match(fill,/2 2/);
  for(const point of ['2 1','3 2','2 3','1 2'])assert.ok(outline.includes(point));
  assert.equal(outline.match(/M/g).length,4);
  assert.doesNotMatch(outline,/2 2/);
});

test('dense desktop gallery contains more art, scatter and concurrent matches without overlaps', () => {
  for (const [width,height] of [[87,49],[100,55]]) for(const seed of [3413,6826,10239]) {
    const frame=primeBackdrop(createBackdropGame({width,height,random:randomFrom(seed)}));
    const complete=frame.figures.filter(f=>f.complete&&!f.fading).length;
    assert.ok(complete>=backdropGallerySize(width,height));
    assert.ok(frame.scattered>=backdropDotLimit(width,height)-6);
    assert.ok(frame.matches.filter(m=>m.moves>0).length>=3);
    const boxes=[...frame.figures.map(f=>f.box),...frame.matches.map(m=>[m.x-3,m.y-3,m.x+3,m.y+3])];
    for(const [i,box] of boxes.entries()) {
      assert.ok(!boxes.slice(0,i).some(other=>boxesOverlap(other,box,1)));
      assert.ok(box[0]>=0&&box[1]>=0&&box[2]<width&&box[3]<height);
    }
  }
});


test('screen-space gap filler covers sparse wide and portrait scenes without touching art', () => {
  for(const [width,height] of [[46,42],[87,49],[100,55],[46,108],[109,42]]) {
    const points=[[2,2],[3,4],[width-3,2],[width-3,height-3],[3,height-4]];
    const reserved=[[Math.floor(width*.42),Math.floor(height*.37),Math.floor(width*.62),Math.floor(height*.62)]];
    const isReserved=(x,y)=>reserved.some(([l,t,r,b])=>x>=l-1&&x<=r+1&&y>=t-1&&y<=b+1);
    const fills=backdropCoverage(width,height,points,reserved);
    assert.ok(fills.length>0&&fills.length<=120);
    const distance=(x,y,px,py)=>Math.max(Math.abs(x-px),Math.abs(y-py));
    for(const [i,[x,y,color]] of fills.entries()) {
      assert.ok(x>=0&&y>=0&&x<width&&y<height);
      assert.ok(color===1||color===2);
      assert.ok(!isReserved(x,y),'keep planned artwork unobstructed');
      assert.ok(points.every(([px,py])=>distance(x,y,px,py)>1));
      assert.ok(fills.slice(0,i).every(([px,py])=>distance(x,y,px,py)>2));
    }
    const all=[...points,...fills];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(!isReserved(x,y))
      assert.ok(all.some(([px,py])=>distance(x,y,px,py)<=6),
        'large empty patch at '+x+','+y+' on '+width+'x'+height);
    assert.deepEqual(backdropCoverage(width,height,points,reserved,fills),fills,
      'existing markers remain stable when consecutive frames are unchanged');
    const [x,y]=fills[0];
    const next=backdropCoverage(width,height,[...points,[x,y]],reserved,fills);
    assert.ok(!next.some(([px,py])=>distance(x,y,px,py)<=1),
      'real gameplay replaces nearby decorative filler without overlapping');
  }
});

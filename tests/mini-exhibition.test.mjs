
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExhibition, exhibitionThreads } from '../dashboard/menu-replay.js';

test('mini-exhibition openings vary and produce early legal capture turns in most games', () => {
  const openings = new Set();
  let tacticalGames = 0;
  const pairings = new Set();
  let previous;
  for (let run = 0; run < 24; run++) {
    let seed = Math.imul(run + 11, 0x9e3779b9);
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const game = createExhibition({ size: 7 + (run % 3), lastOpening: previous, random });
    assert.notEqual(game.styles[0],game.styles[1]);
    pairings.add(game.styles.join("/"));
    const trace = [];
    let capture = false;
    for (let i = 0; i < 24; i++) {
      const frame = game.step();
      trace.push(frame.index);
      if (frame.captured[1] || frame.captured[2]) capture = true;
    }
    openings.add(game.n + ':' + trace.slice(0, 7).join(','));
    if (capture) tacticalGames++;
    previous = game.opening;
  }
  assert.ok(openings.size >= 22);
  assert.ok(tacticalGames >= 20);
  assert.ok(pairings.size >= 9);
});

test('miniature keeps both crossed diagonals plus horizontal and vertical neighbors', () => {
  const cross = Uint8Array.of(1, 2, 2, 1);
  const edges = exhibitionThreads(cross, 2);
  assert.deepEqual(edges,[[0,3,1],[1,2,2]]);
  assert.deepEqual(exhibitionThreads(cross,2,{allowCrossings:false}),[[0,3,1]]);
  cross[0]=3;
  assert.deepEqual(exhibitionThreads(cross,2),[[1,2,2]]);
  cross[1]=4;
  assert.deepEqual(exhibitionThreads(cross,2),[]);
  const square=Uint8Array.of(1,1,1,1);
  assert.equal(exhibitionThreads(square,2).length,6,'same-color diagonals also cross');
  const triangle = Uint8Array.of(1,1,0, 0,1,0, 0,0,0);
  assert.deepEqual(exhibitionThreads(triangle,3).map(([a,b])=>[a,b]).sort(), [[0,1],[0,4],[1,4]]);
  triangle[1]=3;
  assert.deepEqual(exhibitionThreads(triangle,3), [[0,4,1]]);
});

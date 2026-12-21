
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

test('horizontal, vertical and diagonal links coexist without crossing diagonals', () => {
  const cross = Uint8Array.of(1, 2, 2, 1);
  const edges = exhibitionThreads(cross, 2);
  assert.equal(edges.length, 1);
  assert.ok(edges.every(([a,b,c]) => cross[a] === c && cross[b] === c));
  const triangle = Uint8Array.of(1,1,0, 0,1,0, 0,0,0);
  assert.deepEqual(exhibitionThreads(triangle,3).map(([a,b])=>[a,b]).sort(), [[0,1],[0,4],[1,4]]);
  triangle[1]=3;
  assert.deepEqual(exhibitionThreads(triangle,3), [[0,4,1]]);
});


import test from 'node:test';
import assert from 'node:assert/strict';
import { createExhibition, exhibitionThreads } from '../dashboard/menu-replay.js';

test('mini-exhibition openings vary and produce early legal capture turns in most games', () => {
  const openings = new Set();
  let tacticalGames = 0;
  let previous;
  for (let run = 0; run < 24; run++) {
    let seed = Math.imul(run + 11, 0x9e3779b9);
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const game = createExhibition({ size: 7 + (run % 3), lastOpening: previous, random });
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
});

test('exhibition threads stay sparse and avoid crossing diagonals', () => {
  const cross = Uint8Array.of(1, 2, 2, 1);
  const edges = exhibitionThreads(cross, 2);
  assert.equal(edges.length, 1);
  assert.ok(edges.every(([a,b,c]) => cross[a] === c && cross[b] === c));
  const solid = new Uint8Array(49).fill(1);
  solid[24] = 3;
  const threads = exhibitionThreads(solid, 7);
  const degree = new Uint8Array(49);
  for (const [a,b,c] of threads) {
    assert.equal(solid[a], c);
    assert.equal(solid[b], c);
    assert.ok(++degree[a] <= 2);
    assert.ok(++degree[b] <= 2);
  }
  assert.ok(threads.length > 10 && threads.length < 48);
});

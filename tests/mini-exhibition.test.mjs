
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExhibition } from '../dashboard/menu-replay.js';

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


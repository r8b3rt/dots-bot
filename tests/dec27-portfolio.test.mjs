import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { DotsGame } from './support/arena-reference.mjs';
import { buildBoard, applyMove, enclosed, materialScore, reserveMargin, captureMoves } from '../bot/index.js';
import { scanField } from './support/v6/reserve-v6.js';
import { anchorDistances } from './support/v6/strategic-contours-v6.js';
import { inspectPortfolio, choosePortfolio } from './support/v6/portfolio-v6.js';
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/dec27-portfolio.json', import.meta.url)));
for (const f of fixtures) for (const mirror of [false, true]) test(`wide portfolio ${f.id}/${f.ply} mirrored ${mirror}`, () => {
  const g = new DotsGame(20, 20), xf = x => mirror ? 19 - x : x;
  for (const [x, y, c] of f.moves) assert.ok(g.play(xf(x), y, c).ok);
  const red = f.you === 'red' ? 1 : 2, old = xf(f.old % 20) + 20 * Math.floor(f.old / 20);
  const { board: b } = buildBoard({ ...g.snapshot(), you: f.you }), root = scanField(b, 20, 20, red);
  assert.equal(inspectPortfolio(b, 20, 20, red, root, 0), null);
  const plans = inspectPortfolio(b, 20, 20, red, root, Infinity);
  assert.equal(Boolean(plans), f.expect >= 0);
  assert.equal(choosePortfolio(b, 20, 20, red, old, root, 0, plans), -1);
  const i = choosePortfolio(b, 20, 20, red, old, root, Infinity, plans);
  assert.equal(i >= 0, f.expect === 1);
  if (i < 0) return;
  assert.notEqual(i, old); assert.equal(b[i], 0);
  const play = k => applyMove(b, k, 20, 20, 1, 2, undefined, red).board;
  const a = play(i), baseline = play(old), o = enclosed(a, 20, 20, 1), e = enclosed(a, 20, 20, 2);
  assert.equal(a[i], 1); assert.ok(materialScore(a) >= materialScore(baseline));
  assert.ok(reserveMargin(a, 20, 20) >= reserveMargin(baseline, 20, 20));
  const capture = p => captureMoves(p, 20, 20, 2, 1, enclosed(p, 20, 20, 1), red)[0]?.count ?? 0;
  assert.ok(capture(a) <= capture(baseline));
  for (const before of [b, baseline]) {
    const own = enclosed(before, 20, 20, 1), foe = enclosed(before, 20, 20, 2);
    assert.ok(!own.some((v, j) => v && !foe[j] && !before[j] && j !== i && (!o[j] || e[j])));
  }
  const grounded = p => { const d = anchorDistances(p, 20, 20, 1); return p.filter((v, j) => v === 1 && d[j] === 0).length; };
  if (grounded(baseline) >= grounded(b) + 3) assert.ok(grounded(a) >= grounded(baseline) - 2);
});

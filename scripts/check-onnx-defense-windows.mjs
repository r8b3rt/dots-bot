import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { coversCell, planActiveWindows } from '../ai/active-windows.js';
import { reviewMoves } from '../ai/teacher-review.js';
import { COLOR, DotsGame, NAME } from '../tests/support/arena-reference.mjs';

const file = process.argv[2];
assert(file, 'node scripts/check-onnx-defense-windows.mjs LOSSES.jsonl');
const rows = (await readFile(file, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));

function worstReply(game, move, color, limit = Infinity) {
  const next = game.clone();
  next.play(...move);
  let worst = 0;
  for (const reply of next.freeCells()) {
    const branch = next.clone();
    const { killed } = branch.play(...reply);
    worst = Math.max(worst, killed.filter(point => point.color === color).length);
    if (worst > limit) break;
  }
  return worst;
}

for (const row of rows) {
  const game = new DotsGame(row.size, row.size);
  const color = COLOR[row.color];
  let largest = 0;
  let attackPly = -1;
  for (const [ply, move] of row.replay.entries()) {
    const turn = game.turn;
    const result = game.play(...move);
    assert(result.ok);
    const lost = result.killed.filter(point => point.color === color).length;
    if (turn !== color && lost > largest) {
      largest = lost;
      attackPly = ply;
    }
  }
  assert(attackPly >= 1);
  for (const offset of [1, 5]) {
    const ply = attackPly - offset;
    if (ply < 2) continue;
    const position = DotsGame.fromMoves(row.size, row.size, row.replay.slice(0, ply));
    assert.equal(position.turn, color);
    const windows = planActiveWindows({ ...position.snapshot(), you: row.color });
    const covered = ([x, y]) => windows.some(window => coversCell(window.core, y * row.size + x, row.size));
    const closure = row.replay[attackPly];
    const [x, y] = row.replay[ply];
    // At the earlier position also test a short continuation with the algorithm.
    const review = offset === 5
      ? reviewMoves(position, `window-audit-${row.seed}-${row.color}`, color, NAME, { x, y }, null, 800, undefined, 6)
      : null;
    const alternatives = review?.probes.slice(1).filter(probe => probe.margin > review.probes[0].margin) ?? [];
    const playedRisk = worstReply(position, row.replay[ply], color);
    let bestRisk = playedRisk;
    let best = [];
    for (const move of position.freeCells()) {
      const risk = worstReply(position, move, color, bestRisk);
      if (risk < bestRisk) best = [];
      if (risk <= bestRisk) {
        bestRisk = risk;
        best.push(move);
      }
    }
    console.log(JSON.stringify({
      seed: row.seed, color: row.color, ply: ply + 1, learnerMovesBeforeCapture: (offset + 1) / 2,
      largest, playedRisk, bestRisk, bestMoves: best.length, coveredBestMoves: best.filter(covered).length,
      strongerTeacherMoves: alternatives.length,
      coveredTeacherMoves: alternatives.filter(({ move }) => covered([move.x, move.y])).length,
      closureCovered: covered(closure), full: windows.some(window =>
        window.core.right - window.core.left === row.size && window.core.bottom - window.core.top === row.size),
    }));
  }
}

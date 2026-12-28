// Standalone wall-clock benchmark. Run with node tests/http-budget.mjs.
import assert from 'node:assert/strict';
import { createBotServer } from '../server/index.js';
import { DotsGame } from './support/arena-reference.mjs';

const records = [];
const server = createBotServer({
  botToken: '', dashboardToken: '',
  gameLogs: { record: event => records.push(event) },
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const cases = [
    [1, 1, 0], [1, 100, 47], [100, 1, 35], [3, 3, 4], [8, 8, 35], [20, 20, 201], [40, 40, 87], [40, 40, 936],
    ...[45, 1400, 4500, 8500, 9997].map(count => [100, 100, count]),
  ];
  for (const [width, height, count] of cases) {
    const game = new DotsGame(width, height);
    for (let k = 0; k < count; k++) {
      const i = (k * 7919 + 7) % (width * height);
      game.owner[i] = 1 + k % 2;
      game.order.push(i);
      game.last = [i % width, Math.floor(i / width)];
    }
    game._settle();
    const body = JSON.stringify({
      ...game.snapshot(), gameId: [width, height, count].join('-'),
      you: count % 2 ? 'blue' : 'red', moveNo: count + 1,
      timeLeftMs: 900000, moveTimeoutMs: 5000,
    });
    async function request() {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/move', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const start = performance.now();
    const move = await request();
    const elapsed = performance.now() - start;
    assert.ok(game.isFree(move.x, move.y));
    assert.deepEqual(await request(), move);
    assert.deepEqual(records.at(-1).move, move);
    assert.equal(records.at(-1).fallback, false);
    console.log(JSON.stringify({ width, height, count, elapsed, move }));
    assert.ok(elapsed < 1000);
  }
} finally {
  server.closeAllConnections();
  server.close();
}

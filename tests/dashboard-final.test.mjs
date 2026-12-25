import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBotServer } from '../server/index.js';
import { createDashboard } from '../server/dashboard.js';
import { DotsGame } from './support/arena-reference.mjs';

const origin = 'https://arena.projectset.ru';
const auth = { Authorization: 'Bearer fixture-final-dashboard-token' };
async function server(t, options = {}) {
  const instance = createBotServer({ botToken: '', dashboardToken: 'fixture-final-dashboard-token', ...options });
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  t.after(() => { instance.closeAllConnections(); instance.close(); });
  const url = 'http://127.0.0.1:' + instance.address().port;
  const post = (route, body, headers = {}) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const json = route => fetch(url + route, { headers: auth }).then(r => r.json());
  return { post, json };
}
function request(game, gameId, you) {
  return { ...game.snapshot(), gameId, you, moveNo: game.order.length + 1,
    timeLeftMs: 120000, moveTimeoutMs: 5000 };
}

for (const [size, you] of [[4, 'red'], [3, 'blue']]) {
  test('public sandbox final opponent point is reconstructed, but not confirmed: '+you, async t => {
    const api = await server(t);
    const game = new DotsGame(size, size);
    const code = you === 'red' ? 1 : 2;
    while (!game.full) {
      if (game.turn === code) {
        const response = await api.post('/v1/move', request(game, 'sandbox', you), { Origin: origin });
        assert.equal(response.status, 200);
        const {x,y} = await response.json();
        assert.ok(game.play(x,y).ok);
      } else {
        const [x,y] = game.freeCells()[0];
        assert.ok(game.play(x,y).ok);
      }
    }
    const [entry] = await api.json('/api/games');
    const detail = await api.json('/api/games/' + encodeURIComponent(entry.id));
    assert.equal(detail.resultSource, 'forced_opponent');
    assert.equal(detail.endedAt, null);
    assert.deepEqual(detail.finalScore, game.score);
    assert.deepEqual(detail.finalPosition.points, game.snapshot().points);
    assert.deepEqual(detail.finalPosition.last, game.last);
    assert.equal(detail.botMoveCount + detail.opponentMoveCount, size*size);
    assert.equal(detail.finalPosition.moveNo, size*size);
    assert.deepEqual(entry.finalScore, detail.finalScore);
    assert.equal(detail.outcome, game.score[you] === game.score[you==='red'?'blue':'red']?'draw':
      game.score[you] > game.score[you==='red'?'blue':'red']?'win':'loss');
    // A bare sandbox end is ambiguous and never becomes a fake confirmation.
    const end = await api.post('/v1/game/end', { gameId: 'sandbox' }, { Origin: origin });
    assert.equal(end.status, 200);
    assert.equal((await api.json('/api/games/'+encodeURIComponent(entry.id))).endedAt, null);
  });
}

test('the last opponent move may change the actual capture score and outcome', () => {
  for (const own of ['red','blue']) {
    const game=new DotsGame(4,4);
    const you=own==='red'?1:2, opponent=3-you;
    for(let y=0;y<4;y++)for(let x=0;x<4;x++){
      if ((x===0||x===1)&&y===0) continue;
      assert.ok(game.play(x,y,x===1&&y===1?you:opponent).ok);
    }
    const before=game.snapshot();
    const dashboard=createDashboard();
    const now=Date.now();
    dashboard.record({request:{...before,gameId:'sandbox',you:own,moveNo:15},
      session:{id:'sandbox#1',gameId:'sandbox',sandboxShared:true,field:before.field,
        startedAt:now,lastActivityAt:now},move:{x:0,y:0},status:200,mode:'practice',durationMs:1,receivedAt:now});
    assert.ok(game.play(0,0,you).ok);
    const partial=game.score;
    assert.ok(game.play(1,0,opponent).ok);
    assert.notDeepEqual(game.score,partial);
    const result=dashboard.get('sandbox#1');
    assert.deepEqual(result.scoreAfter,partial);
    assert.deepEqual(result.finalScore,game.score);
    assert.deepEqual(result.finalPosition.dead,game.snapshot().dead);
    assert.equal(result.outcome,'loss');
  }
});

test('bare early end does not invent a winner; a validated result is durable and idempotent', async t => {
  const folder=await mkdtemp(join(tmpdir(),'dots-final-history-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const historyFile=join(folder,'history.json');
  const dashboard=createDashboard({historyFile});
  const api=await server(t,{dashboard});
  const game=new DotsGame(4,4);
  const response=await api.post('/v1/move',request(game,'early','red'));
  assert.equal(response.status,200);
  const {x,y}=await response.json(); assert.ok(game.play(x,y).ok);
  const [ox,oy]=game.freeCells()[0];assert.ok(game.play(ox,oy).ok);
  const end=await api.post('/v1/game/end',{gameId:'early'});
  assert.equal(end.status,200);
  let detail=await api.json('/api/games/early');
  assert.equal(detail.outcome,'unknown');assert.equal(detail.finalScore,null);
  const final={position:request(game,'early','red'),winner:'blue',reason:'technical'};
  const bad={...final,position:{...final.position,score:{red:999,blue:0}}};
  assert.equal((await api.post('/v1/game/end',{gameId:'early',final:bad})).status,400);
  assert.equal((await api.post('/v1/game/end',{gameId:'early',final})).status,200);
  assert.equal((await api.post('/v1/game/end',{gameId:'early',final})).status,200);
  assert.equal((await api.post('/v1/game/end',{gameId:'early',final:{...final,winner:'red'}})).status,400);
  detail=await api.json('/api/games/early');
  assert.equal(detail.resultSource,'reported');assert.equal(detail.outcome,'loss');
  assert.equal(detail.endReason,'technical');
  assert.deepEqual(detail.finalScore,game.score);assert.deepEqual(detail.finalPosition.points,game.snapshot().points);
  assert.equal(detail.finalPosition.moveNo,2);
  assert.equal(detail.botMoveCount,1);assert.equal(detail.opponentMoveCount,1);
  dashboard.flush();
  const restored=createDashboard({historyFile}).get('early');
  assert.deepEqual(restored.finalPosition,detail.finalPosition);
  assert.equal(restored.outcome,'loss');
});

test('unidentified sandbox end never closes the wrong live session', async t => {
  const api=await server(t);
  const game=new DotsGame(5,5);
  const r=await api.post('/v1/move',request(game,'sandbox','red'),{Origin:origin});
  assert.equal(r.status,200);
  await r.json();
  assert.equal((await api.post('/v1/game/end',{gameId:'sandbox'},{Origin:origin})).status,200);
  const [entry]=await api.json('/api/games');
  assert.equal(entry.active,true);assert.equal(entry.outcome,'unfinished');assert.equal(entry.finalScore,null);
});

test('20x20 terminal snapshot has all 400 points for either bot color', () => {
  for(const own of ['red','blue']) {
    const game=new DotsGame(20,20);
    // Alternate in row-major order. Swap colors for blue penultimate response.
    const you=own==='red'?1:2, opponent=3-you;
    for(let i=0;i<398;i++) assert.ok(game.play(i%20,Math.floor(i/20),i%2?opponent:you).ok);
    const before=game.snapshot(), now=Date.now(), dashboard=createDashboard();
    dashboard.record({request:{...before,gameId:'sandbox',you:own,moveNo:399},
      session:{id:'sandbox#1',gameId:'sandbox',sandboxShared:true,field:before.field,
        startedAt:now,lastActivityAt:now},move:{x:18,y:19},status:200,mode:'practice',durationMs:1,receivedAt:now});
    assert.ok(game.play(18,19,you).ok); assert.ok(game.play(19,19,opponent).ok);
    const result=dashboard.get('sandbox#1');
    assert.equal(result.finalPosition.moveNo,400);
    assert.equal(result.botMoveCount,200);assert.equal(result.opponentMoveCount,200);
    assert.deepEqual(result.finalScore,game.score);
    assert.deepEqual(result.finalPosition.points,game.snapshot().points);
  }
});

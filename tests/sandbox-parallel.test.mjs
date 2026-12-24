import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createBotServer} from '../server/index.js';
import {DotsGame} from './support/arena-reference.mjs';
test('concurrent public browser sandbox boards with the same gameId stay distinct',async t=>{
  const srv=createBotServer({botToken:'',dashboardToken:'test-only'});
  srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>{srv.closeAllConnections();srv.close();});
  const base='http://127.0.0.1:'+srv.address().port;
  const post=async g=>{
    const snap=g.snapshot(),r=await fetch(base+'/v1/move',{method:'POST',
      headers:{'Content-Type':'application/json',Origin:'https://arena.projectset.ru'},
      body:JSON.stringify({...snap,gameId:'sandbox',you:'red',moveNo:g.order.length+1,moveTimeoutMs:5000,timeLeftMs:900000})});
    assert.equal(r.status,200);const m=await r.json();assert.ok(g.play(m.x,m.y,1).ok);return m;
  };
  const a=new DotsGame(7,7),b=new DotsGame(7,7);
  assert.deepEqual(await post(a),await post(b));
  a.play(0,0,2);b.play(6,6,2);
  for(let n=0;n<4;n++){
    await Promise.all([post(a),post(b)]);
    for(const g of [a,b]){let [x,y]=g.freeCells().at(n);assert.ok(g.play(x,y,2).ok);}
  }
  await new Promise(resolve=>setImmediate(resolve));
  const l=await (await fetch(base+'/api/games',{headers:{Authorization:'Bearer test-only'}})).json();
  assert.equal(l.length,2,JSON.stringify(l.map(x=>({id:x.id,moves:x.moveCount}))));
  assert.ok(l.every(x=>x.active&&x.mode==='practice'));
  const detail=await Promise.all(l.map(x=>fetch(base+'/api/games/'+encodeURIComponent(x.id),{headers:{Authorization:'Bearer test-only'}}).then(r=>r.json())));
  for(const [x,y] of [[0,0],[6,6]]){
    const g=detail.find(r=>r.snapshot.points.blue[0]?.[0]===x&&r.snapshot.points.blue[0]?.[1]===y);
    assert.ok(g,'both independent board histories survived');
    assert.equal(g.snapshot.moveNo,9);
    assert.ok(g.moves.filter(m=>m.moveNo>=3).length>=4);
    assert.deepEqual(g.moves.filter(m=>m.moveNo>=3).map(m=>m.moveNo),[3,5,7,9]);
  }
});

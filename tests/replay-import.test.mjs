import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { DotsGame } from './support/arena-reference.mjs';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
function setup() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { addEventListener() {}, setAttribute() {} });
    return elements.get(id);
  };
  return { element, ...runInNewContext(script + '\n({parseReplay, serialise, setArchiveMode, updateReplayInfo, canPlace, canRetry, undoTarget, useGame(game){state=game;}})',
    { document:{getElementById:element,querySelector:element},matchMedia:()=>({}),setTimeout,URL }) };
}
const field={width:3,height:3};
const score={red:0,blue:0};
const logMove=(moveNo,last,x,y,you='red')=>({ moveNo,last,move:{x,y},you,field,status:200,score,scoreAfter:score,durationMs:9 });
const log=(moves,you='red')=>({schemaVersion:1,gameId:'sandbox',you,field,moves,finalScore:score});
test('tournament JSON is reconstructed using arena rules, including captures and correct participant colors', async()=>{
  const moves=[[2,1],[2,2],[1,2],[0,0],[3,2],[4,4],[2,3]];
  const ref=new DotsGame(5,5);
  for(const [x,y] of moves) assert.ok(ref.play(x,y).ok);
  const data={field:{width:5,height:5},red:'B',A:{name:'Alpha'},B:{name:'Beta'},moves:moves.map(([x,y],i)=>[i%2+1,x,y]),scoreA:ref.score.blue,scoreB:ref.score.red};
  const app=setup(),game=await app.parseReplay(data);
  assert.deepEqual({...game.stats.score},ref.score);
  assert.equal(game.stats.score.red,1);
  assert.equal(game.arenaMeta.red,'Beta');
  assert.equal(game.arenaMeta.blue,'Alpha');
  assert.equal(game.placed,7);
  app.useGame(game);app.setArchiveMode('/play');app.updateReplayInfo(game);
  assert.equal(app.element('recordMode').textContent,'Арена · турнир');
  assert.equal(app.element('playerMenuLink').href,'/play');
  assert.equal(app.canPlace(),false);assert.equal(app.canRetry(),false);assert.equal(app.undoTarget(),-1);
  assert.deepEqual(app.serialise(game),data);
});
test('developer archive supports both colors and confirmed opponent skips', async()=>{
  const app=setup();
  let game=await app.parseReplay(log([logMove(1,null,0,0),logMove(2,[0,0],1,0),logMove(4,[2,0],1,1)]));
  assert.equal(game.placed,4);assert.equal(game.skips,1);
  assert.deepEqual(Array.from(game.owners),[1,1,2,0,1,0,0,0,0]);
  game=await app.parseReplay(log([logMove(2,[0,0],1,0,'blue'),logMove(4,[2,0],1,1,'blue')],'blue'));
  assert.equal(game.placed,4); assert.equal(game.arenaMeta.blue,'Наш бот');
});
test('missing history, occupied and out-of-field points, invalid color order and false scores are rejected',async()=>{
  const app=setup();
  for(const data of [
    log([logMove(3,[0,0],1,1)]),
    log([logMove(1,null,0,0),logMove(3,[1,0],0,0)]),
    log([logMove(1,null,9,0)]),
    log([logMove(1,null,0,0),logMove(2,[2,2],1,0)]),
    {...log([logMove(1,null,0,0)]),finalScore:{red:1,blue:0}},
    {field,red:'A',moves:[[2,1,1]],scoreA:0,scoreB:0},
  ]) await assert.rejects(app.parseReplay(data));
});
test('reused sandbox identifier selects the latest run rather than fabricating one long match',async()=>{
  const app=setup();
  const game=await app.parseReplay(log([logMove(1,null,0,0),logMove(3,[1,0],2,0),logMove(1,null,2,2)]));
  assert.equal(game.placed,1); assert.equal(game.owners[8],1);
  assert.match(game.arenaMeta.status,/последний матч/);
  assert.equal(app.serialise(game).moves.length,1);
});
test('website JSON retains earlier format and controls link to local viewer',async()=>{
  const app=setup();
  const game=await app.parseReplay({version:1,settings:{n:3,mode:'local',human:'red',address:'http://localhost:4003',timeout:5000,chance:0},steps:[{point:[0,0],elapsed:null,spent:0,error:'',random:false}]});
  assert.equal(game.placed,1);assert.equal(game.imported,true);
  assert.match(html,/id="quickImport"/);assert.match(html,/id="importGame"/);
  const panel=readFileSync(new URL('../dashboard/index.html',import.meta.url),'utf8');
  assert.match(panel,/href="\/play\?importReplay=developer"/);
});

// A missing last opponent move may be restored only when forced and verified.
test('imports the calculated last opponent point, rejects conflicting final snapshots', async()=>{
  const app=setup();
  const game=new DotsGame(3,3);
  const records=[];
  for(let i=0;i<8;i++){
    const [x,y]=game.freeCells()[0];
    const you=i%2?'blue':'red';const before=game.snapshot();
    assert.ok(game.play(x,y).ok);
    if(you==='blue')records.push({...logMove(i+1,before.last,x,y,you),score:before.score,scoreAfter:game.score});
  }
  const [x,y]=game.freeCells()[0]; assert.ok(game.play(x,y).ok);
  const terminal={...game.snapshot(),you:'blue',source:'forced_opponent',moveNo:9};
  const data={...log(records,'blue'),finalPosition:terminal,finalScore:game.score};
  const replay=await app.parseReplay(data);
  assert.equal(replay.placed,9);assert.equal(replay.ended,true);
  assert.deepEqual({...replay.stats.score},game.score);
  assert.match(replay.arenaMeta.status,/Расчётное/);
  await assert.rejects(app.parseReplay({...data,finalPosition:{...terminal,last:[0,0]}}));
  await assert.rejects(app.parseReplay({...data,finalPosition:{...terminal,points:{...terminal.points,red:[...terminal.points.red.slice(0,-1),terminal.points.red[0]]}}}));
});

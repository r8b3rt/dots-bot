import { backdropMotifs as motifs } from './backdrop-motifs.js';

// Lightweight, independent demo opponents. No match data, server calls or arena strategy code.
const colors = ['', 'red', 'blue'];
const neighbors = (i, n, h = n) => {
  const x = i % n, y = Math.floor(i / n);
  return [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, y ? i - n : -1, y < h - 1 ? i + n : -1];
};

function outside(board, n, color, h = n) {
  const mask = new Uint8Array(board.length);
  const stack = [];
  const visit = i => {
    if (i < 0 || mask[i] || board[i] === color) return;
    mask[i] = 1;
    stack.push(i);
  };
  for (let i = 0; i < n; i++) {
    visit(i); visit(board.length - n + i);
  }
  for (let y=0;y<h;y++) {visit(y*n);visit(y*n+n-1);}
  while (stack.length) for (const i of neighbors(stack.pop(), n, h)) visit(i);
  return mask;
}

function simulate(board, n, index, color, h = n) {
  const next = board.slice();
  next[index] = color;
  for (let pass = 0; pass < 20; pass++) {
    let changed = false;
    for (const wall of [1, 2]) {
      const victim = 3 - wall;
      const open = outside(next, n, wall, h);
      for (let i = 0; i < next.length; i++) {
        if (next[i] !== victim && next[i] !== victim + 2) continue;
        const after = open[i] ? victim : victim + 2;
        if (after !== next[i]) { next[i] = after; changed = true; }
      }
    }
    if (!changed) break;
  }
  return next;
}

function count(board) {
  const score = [0, 0, 0];
  for (const v of board) if (v > 2) score[5 - v]++;
  return score;
}

function claim(board, n, color) {
  const open = outside(board, n, color);
  const mask = new Uint8Array(board.length);
  const queue = [];
  const visit = i => {
    if (i < 0 || mask[i] || open[i] || board[i] === color) return;
    mask[i] = 1;
    queue.push(i);
  };
  for (let i = 0; i < board.length; i++) if (board[i] === 5 - color) visit(i);
  for (let j = 0; j < queue.length; j++) for (const i of neighbors(queue[j], n)) visit(i);
  return mask;
}

// Hunter prefers closing rings around enemy stones. Builder prioritizes blocking
// threats and linking friendly groups but will still take a good capture.
const tactics = [
  { hunt: 2.7, defend: .72, connect: .46, noise: 2.5 },
  { hunt: 1.85, defend: 2.5, connect: .9, noise: 2.25 },
];

function localValue(board, n, index, color, profile, random, h = n) {
  const foe = 3 - color;
  const x = index % n, y = Math.floor(index / n);
  const rim = Math.min(x, y, n - 1 - x, h - 1 - y);
  let value = -Math.abs(rim - 1.7) * .16 + random() * profile.noise;
  for (const i of neighbors(index, n, h)) {
    if (i < 0) continue;
    if (board[i] === color) value += profile.connect;
    if (board[i] === foe) value += .42;
    const around = neighbors(i, n, h);
    if (around.includes(-1)) continue;
    if (board[i] === foe) {
      const own = around.filter(k => board[k] === color).length;
      const free = around.filter(k => board[k] === 0).length;
      if (own + free === 4) value += profile.hunt * [1.15, 2, 4.1, 8.5][own];
    }
    if (board[i] === color) {
      const rival = around.filter(k => board[k] === foe).length;
      const free = around.filter(k => board[k] === 0).length;
      if (rival >= 2 && rival + free === 4) value += profile.defend * (rival === 3 ? 5 : 1.7);
    }
  }
  for (const [dx,dy] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
    const xx = x+dx, yy = y+dy;
    if (xx >= 0 && xx < n && yy >= 0 && yy < h && board[yy*n+xx] === color) value += .6 * profile.connect;
  }
  return value;
}

function choose(board, n, color, profile, random, excluded) {
  const foe = 3 - color;
  let index = -1, best = -Infinity, position;
  const before = count(board);
  for (let i = 0; i < board.length; i++) {
    if (board[i] || i === excluded) continue;
    const result = simulate(board, n, i, color);
    const after = count(result);
    const tactical = (after[color] - before[color]) * 32 - (after[foe] - before[foe]) * 39;
    const value = tactical + localValue(board,n,i,color,profile,random);
    if (value > best) { best = value; index = i; position = result; }
  }
  return { index, position };
}

function exhibitionSize(random, lastOpening) {
  const sizes = [7, 8, 9].filter(n => n !== lastOpening?.n);
  return sizes[Math.floor(random() * sizes.length)];
}

export function createExhibition({ random = Math.random, size, lastOpening } = {}) {
  const n = size ?? exhibitionSize(random, lastOpening);
  const swapped = Number(random() >= .5);
  const profiles = tactics.map((_, i) => {
    const p = tactics[i ^ swapped];
    return { ...p, hunt: p.hunt * (.8 + random() * .4), defend: p.defend * (.8 + random() * .4) };
  });
  let board = new Uint8Array(n * n), ply = 0, opening;
  return {
    n,
    get opening() { return opening; },
    step() {
      if (ply === board.length) return null;
      const color = 1 + (ply % 2);
      const excluded = ply === 0 && lastOpening?.n === n ? lastOpening.index : -1;
      const { index, position } = choose(board, n, color, profiles[color - 1], random, excluded);
      if (ply === 0) opening = { n, index };
      const captured = [0, 0, 0];
      let revived = 0;
      for (let i = 0; i < position.length; i++) {
        if (position[i] >= 3 && board[i] !== position[i]) captured[5 - position[i]]++;
        if (board[i] >= 3 && position[i] < 3) revived++;
      }
      board = position;
      ply++;
      return {
        index, color: colors[color], board, ply, ended: ply === board.length, captured, revived,
        score: count(board),
        masks: [null, claim(board,n,1), claim(board,n,2)],
      };
    },
  };
}


// Each outline is a group of grid walks. Its edges are only rendered after
// both endpoints have actually been played and are still alive.
export function planBackdropMotif(board,width,height,color,random,reserved,design) {
  const anchors=(color===1?[.12,.15,.19,.25,.34]:[.88,.85,.81,.75,.66]).flatMap(x=>
    [.21,.78,.12,.89,.52,.35,.66].map(y=>[Math.round(x*(width-1)),Math.round(y*(height-1))]));
  const bias=Math.floor(random()*anchors.length);
  for(let t=0;t<motifs.length;t++) for(let i=0;i<anchors.length;i++) {
    const motif=motifs[(t+design)%motifs.length], [anchorX,anchorY]=anchors[(i+bias)%anchors.length];
    const { left, right, top, bottom }=motif.bounds;
    const cx=Math.max(-left,Math.min(width-1-right,anchorX));
    const cy=Math.max(-top,Math.min(height-1-bottom,anchorY));
    const cells=new Set(), links=new Set();
    let valid=true;
    const point=(x,y)=>{
      const px=cx+x, py=cy+y;
      if(px<0||px>=width||py<0||py>=height) {valid=false;return -1;}
      const n=py*width+px;
      if(board[n]||reserved.has(n)) {valid=false;return -1;}
      cells.add(n);return n;
    };
    for(const walk of motif.walks) {
      let prior=point(...walk[0]);
      for(let j=1;j<walk.length&&valid;j++){
        const [ax,ay]=walk[j-1], [bx,by]=walk[j];
        const steps=Math.max(Math.abs(bx-ax),Math.abs(by-ay));
        for(let k=1;k<=steps&&valid;k++){
          const next=point(Math.round(ax+(bx-ax)*k/steps),Math.round(ay+(by-ay)*k/steps));
          if(valid&&prior!==next)links.add(Math.min(prior,next)*board.length+Math.max(prior,next));
          prior=next;
        }
      }
      if(!valid)break;
    }
    if(valid)return {name:motif.name,cells:[...cells],links:[...links].map(key=>[Math.floor(key/board.length),key%board.length])};
  }
  return {name:'',cells:[],links:[]};
}

const backdropOpening = 24;
const backdropFinishHold = 2300;
const backdropDissolve = 1250;
const backdropFadeIn = 860;

export function createBackdropGame({ width, height, random = Math.random }) {
  const fronts = [];
  for (let y=0;y<3;y++) for (let x=0;x<4;x++) {
    fronts.push([Math.round((x+.5)*width/4),Math.round((y+.5)*height/3)]);
  }
  for (let i=fronts.length-1;i>0;i--) {
    const j = Math.floor(random()*(i+1));
    [fronts[i],fronts[j]] = [fronts[j],fronts[i]];
  }
  let board = new Uint8Array(width*height), ply = 0;
  let plans, upcoming, reserved=new Set(), stamp=0, nextPlan=0, finished=false;
  // Cheaper to keep a readable composition than to cover the whole grid.
  const inkBudget=Math.min(Math.floor(board.length*.28),200);
  const planCost=pair=>2*Math.max(pair[1].cells.length,pair[2].cells.length);
  const opening=Math.floor(random()*motifs.length);
  const motifCells=new Uint8Array(board.length), motifLinks=[];
  const prepare=()=>{
    const pair=[null,null,null];
    for(const color of [1,2]){
      const p=planBackdropMotif(board,width,height,color,random,reserved,(opening+stamp+color-1)%motifs.length);
      for(const i of p.cells) {reserved.add(i);motifCells[i]=1;}
      for(const [a,b] of p.links) motifLinks.push([a,b,color]);
      pair[color]=p;
    }
    stamp+=2;
    return pair;
  };
  plans=prepare();
  upcoming=prepare();
  const empty = Array.from({length:board.length},(_,i)=>i);
  const slot = Int32Array.from(empty);
  const sample = () => empty[Math.floor(random()*empty.length)];
  return {
    step() {
      if (finished) return null;
      const color = 1 + (ply % 2);
      const [fx,fy] = fronts[(ply < backdropOpening ? Math.floor(ply/2) : Math.floor((ply-backdropOpening)/6))%fronts.length];
      if (nextPlan && ply>=nextPlan) {
        plans=upcoming;
        upcoming=prepare();
        nextPlan=0;
      }
      let intended;
      if(ply>=backdropOpening) while(plans[color].cells.length) {
        const move=plans[color].cells.shift(); reserved.delete(move);
        if(!board[move]) {intended=move;break;}
      }
      const candidates = new Set();
      for(let j=0;j<7;j++) {const p=sample();if(!reserved.has(p)) candidates.add(p);}
      const radius = 3 + Math.floor(ply/96);
      for (let j=0;j<20;j++) {
        const x = fx+Math.floor(random()*(2*radius+1))-radius;
        const y = fy+Math.floor(random()*(2*radius+1))-radius;
        if (x>=0&&x<width&&y>=0&&y<height&&!board[y*width+x]&&!reserved.has(y*width+x)) candidates.add(y*width+x);
      }
      if (!candidates.size) candidates.add(empty.find(i=>!reserved.has(i))??empty[0]);
      const ranked = intended===undefined ? [...candidates].map(index => ({
        index, value: localValue(board,width,index,color,tactics[color-1],random,height)
          - .17*Math.hypot(index%width-fx,Math.floor(index/width)-fy),
      })).sort((a,b)=>b.value-a.value) : [{index:intended,value:0}];
      let winner, best=-Infinity, next;
      const before = count(board);
      for (const candidate of ranked.slice(0,4)) {
        const result = simulate(board,width,candidate.index,color,height);
        const after = count(result), foe=3-color;
        const value = candidate.value + 20*(after[color]-before[color]) - 25*(after[foe]-before[foe]);
        if (value>best) { winner=candidate.index;best=value;next=result; }
      }
      const from = slot[winner], last = empty.pop();
      if (from<empty.length) { empty[from]=last;slot[last]=from; }
      const after = count(next);
      board=next;
      ply++;
      if (ply>=backdropOpening && !nextPlan && !planCost(plans)) {
        // Never start an outline that would have to be cut short by the reset.
        const cost=planCost(upcoming), breathingRoom=8;
        if (cost && ply+breathingRoom+cost<=inkBudget) nextPlan=ply+breathingRoom;
        else finished=true;
      }
      finished ||= !empty.length;
      return { width,height,index:winner,color,board,ply,ended:finished,
        captured:Math.max(0,after[color]-before[color]), motifCells,motifLinks,
        formation:intended===undefined ? "" : plans[color].name };
    },
  };
}


function mountBackdrop(host) {
  const ns = 'http://www.w3.org/2000/svg';
  const create = (tag, cls) => {
    const node = document.createElementNS(ns,tag);
    node.setAttribute('class',cls);
    return node;
  };
  const display = create('svg','ambient-board');
  display.setAttribute('focusable','false');
  display.style.setProperty('--ambient-dissolve',backdropDissolve+'ms');
  display.style.setProperty('--ambient-fade-in',backdropFadeIn+'ms');
  const red = ['red','blue'].map(color => {
    const group=create('g','ambient-team ambient-'+color);
    const links=create('path','ambient-links'), stones=create('path','ambient-stones'), dead=create('path','ambient-dead');
    group.append(links,stones,dead);
    display.append(group);
    return { links,stones,dead };
  });
  const drops = create('g','ambient-pulses');
  display.append(drops);
  host.append(display);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  let stopped = false, worker, workerTried=false, pending=false, timer, round=0, game, current, action;
  let delay = 0, due = 0, bounds;
  const off = () => stopped || reduce.matches || contrast.matches || document.hidden;
  const limit = (x,lo,hi) => Math.min(hi,Math.max(lo,x));
  const size = () => {
    bounds = [host.clientWidth,host.clientHeight];
    if (bounds[0]&&bounds[1]) display.setAttribute('viewBox','0 0 '+bounds.join(' '));
  };
  const draw = (frame, animate = true) => {
    if (!bounds?.[0] || !bounds?.[1]) return;
    const [w,h]=bounds, cw=w/frame.width, ch=h/frame.height, board=frame.board, n=frame.width;
    const r=limit(Math.min(cw,ch)*.26,4.2,12.2);
    const coord = i => [((i%n+.5)*cw).toFixed(1),((Math.floor(i/n)+.5)*ch).toFixed(1)].map(Number);
    const path = [null,['','',''],['','','']];
    const circle = (x,y,r) => 'M'+(x-r)+' '+y+'a'+r+' '+r+' 0 1 0 '+2*r+' 0a'+r+' '+r+' 0 1 0 '+(-2*r)+' 0';
    for (let i=0;i<board.length;i++) {
      const value=board[i];
      if (!value) continue;
      const [x,y]=coord(i), c=value>2?value-2:value, small=r*.56;
      if (value>2) {
        path[c][2]+=circle(x,y,small);
        continue;
      }
      path[c][1]+=circle(x,y,r);
      if(frame.motifCells[i])continue;
      for (const [dx,dy] of [[1,0],[-1,1],[0,1],[1,1]]) {
        const xx=i%n+dx, j=i+dy*n+dx;
        if (xx<0||xx>=n||j>=board.length||board[j]!==c||frame.motifCells[j]) continue;
        if (dx&&dy&&(board[i+dx]===c||board[i+n]===c)) continue;
        const [xxp,yyp]=coord(j);
        path[c][0]+='M'+x+' '+y+'L'+xxp+' '+yyp;
      }
    }
    for(const [a,b,c] of frame.motifLinks){
      if(board[a]!==c||board[b]!==c)continue;
      const [x,y]=coord(a),[xx,yy]=coord(b);
      path[c][0]+='M'+x+' '+y+'L'+xx+' '+yy;
    }
    for (let i=0;i<2;i++) {
      const p=path[i+1];
      red[i].links.setAttribute('d',p[0]);red[i].stones.setAttribute('d',p[1]);red[i].dead.setAttribute('d',p[2]);
    }
    if (animate) {
      const [x,y]=coord(frame.index), color=colors[frame.color];
      const pulse=create('circle','ambient-pulse ambient-'+color+(frame.captured?' is-capture':''));
      pulse.setAttribute('cx',x);pulse.setAttribute('cy',y);pulse.setAttribute('r',r*1.35);
      drops.replaceChildren(pulse);
    }
    host.dataset.ply=String(frame.ply);
    host.toggleAttribute('data-forming',!!frame.formation);
    if(frame.formation)host.dataset.motif=frame.formation;
  };
  function arm() {
    clearTimeout(timer); timer=undefined;
    if (off()||pending||!action) return;
    due=performance.now()+delay;
    timer=setTimeout(()=>{timer=undefined;action();},delay);
  }
  function schedule(ms, callback) {delay=ms;action=callback;arm();}
  function apply(frame) {
    current=frame;
    const opening=frame.ply===backdropOpening;
    host.dataset.phase=frame.ended?'finished':opening?'opening':'playing';
    draw(frame,!opening);
    if (opening) drops.replaceChildren();
    if (!frame.ended) schedule(opening?backdropFadeIn:frame.captured?635:480,step);
    else schedule(backdropFinishHold,()=>{
      host.dataset.phase='resetting';
      drops.replaceChildren();
      schedule(backdropDissolve,reset);
    });
  }
  function reset() {
    size();
    if (!bounds[0]||!bounds[1]) {schedule(180,reset);return;}
    const [w,h]=bounds, width=limit(Math.round(w/31),16,58), height=limit(Math.round(h/36),30,46);
    host.dataset.round=String(++round);
    if (typeof Worker==='function'&&!workerTried) {
      workerTried=true;
      try {
        worker=connectWorker(({frame})=>{
          pending=false;
          if (frame) schedule(0,()=>apply(frame));
        },()=>{worker=undefined;pending=false;schedule(0,reset);});
      } catch {}
    }
    if (worker) {
      pending=true;
      worker.postMessage({type:'backdrop-reset',width,height});
      return;
    }
    game=createBackdropGame({width,height});
    let initial;
    for (let i=0;i<backdropOpening;i++) initial=game.step();
    apply(initial);
  }
  function step() {
    if (worker) {pending=true;worker.postMessage({type:'step'});}
    else apply(game.step());
  }
  function sync() {
    if (off()) {
      if (timer!==undefined) delay=Math.max(0,due-performance.now());
      clearTimeout(timer);timer=undefined;
    } else if (timer===undefined) arm();
    host.toggleAttribute('data-paused',off());
  }
  new ResizeObserver(()=>{
    size();
    if (current) draw(current,false);
  }).observe(host);
  document.addEventListener('dots-exhibition-pause',event=>{stopped=event.detail;sync();});
  document.addEventListener('visibilitychange',sync);
  reduce.addEventListener('change',sync); contrast.addEventListener('change',sync);
  schedule(220,reset);
}

let sharedWorker, workerUnavailable = false, channelId = 0;
const channels = new Map();

function connectWorker(receive, failed) {
  if (workerUnavailable) return null;
  if (!sharedWorker) {
    sharedWorker = new Worker(import.meta.url, { type: 'module', name: 'dots-menu-exhibition' });
    sharedWorker.addEventListener('message', ({ data }) => channels.get(data.channel)?.receive(data));
    sharedWorker.addEventListener('error', () => {
      sharedWorker.terminate();
      sharedWorker = undefined;
      workerUnavailable = true;
      for (const listener of channels.values()) listener.failed();
      channels.clear();
    });
  }
  const channel = ++channelId;
  channels.set(channel, { receive, failed });
  return { postMessage: message => sharedWorker.postMessage({ ...message, channel }) };
}

const slow = { initial: 540, move: 490, capture: 1130, resume: 560, finish: 2300, fade: 280 };
const art = typeof document === 'undefined' ? null : document.querySelector('.menu-art');
if (art) {
  startReplay(art);
  const background = document.querySelector('.ambient-games');
  if (background) mountBackdrop(background);
}

// One worker serves all demonstrations, with separate board states.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const games = new Map();
  self.addEventListener('message', ({ data }) => {
    const { channel, type } = data;
    if (type === 'reset') games.set(channel, createExhibition({ size: data.size, lastOpening: data.lastOpening }));
    if (type === 'backdrop-reset') {
      const game = createBackdropGame({ width:data.width,height:data.height });
      games.set(channel,game);
      let frame;
      for (let i=0;i<backdropOpening;i++) frame=game.step();
      self.postMessage({channel,frame});
    }
    const exhibition = games.get(channel);
    if (type === 'step' && exhibition) {
      const frame = exhibition.step();
      self.postMessage({ channel, frame, opening: exhibition.opening });
    }
  });
}

function startReplay(art, timing = slow) {
  const button = art.querySelector('.art-toggle');
  const buttonText = button?.querySelector('.art-toggle-text');
  const board = art.querySelector('.art-board');
  const grid = board.querySelectorAll('.art-board-grid');
  const trims = board.querySelectorAll('.art-trim');
  const fallback = art.querySelector('.art-fallback');
  const stage = art.querySelector('.art-demo');
  const land = art.querySelector('.art-demo-land');
  const links = art.querySelector('.art-demo-links');
  const pieces = art.querySelector('.art-demo-pieces');
  const pulse = art.querySelector('.art-demo-pulse');
  const status = art.querySelector('.art-status');
  const counters = [null, art.querySelector('.art-red-score'), art.querySelector('.art-blue-score')];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const piecesByIndex = new Map(), areaByColor = new Map();
  const xy = n => 40 + n * 40;
  const format = n => String(n).padStart(2, '0');
  let game, gameNo = 0, lastOpening, worker, waiting = false;
  let asyncAvailable = typeof Worker === 'function';
  let timer, visible = true, paused = reduce.matches;
  let delay = timing.initial, due = 0, action = advance;

  function svg(tag, fields) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k,v] of Object.entries(fields)) node.setAttribute(k, v);
    return node;
  }
  function showState(text, score) {
    status.textContent = text;
    counters[1].textContent = score[1];
    counters[2].textContent = score[2];
  }
  function reset() {
    const size = exhibitionSize(Math.random, lastOpening);
    if (!worker && asyncAvailable) {
      try {
        worker = connectWorker(({ frame, opening }) => {
          waiting = false;
          lastOpening = opening;
          if (frame) schedule(0, () => present(frame));
        }, () => {
          worker = undefined;
          asyncAvailable = waiting = false;
          reset();
          schedule(timing.resume, advance);
        });
        if (!worker) asyncAvailable = false;
      } catch { asyncAvailable = false; }
    }
    if (worker) {
      game = { n: size };
      worker.postMessage({ type: 'reset', size, lastOpening });
    } else game = createExhibition({ size, lastOpening });
    gameNo++;
    art.dataset.round = String(gameNo);
    art.dataset.ply = '0';
    const width = xy(game.n);
    board.setAttribute('viewBox', '0 0 ' + width + ' ' + width);
    grid.forEach((rect, i) => {
      const span = (game.n - 1) * 40 + (i === 0 ? 1 : 0);
      rect.setAttribute('width', span);
      rect.setAttribute('height', span);
    });
    const end=xy(game.n-1)+3, before=end-17;
    trims[0]?.setAttribute('d','M37 54V37H54 M'+before+' '+end+'H'+end+'V'+before);
    trims[1]?.setAttribute('d','M'+before+' 37H'+end+'V54 M37 '+before+'V'+end+'H54');
    art.dataset.turn='red';
    fallback.setAttribute('display', 'none');
    stage.removeAttribute('display');
    piecesByIndex.clear();
    areaByColor.clear();
    for (const layer of [land, links, pieces, pulse]) layer.replaceChildren();
    showState(game.n + ' × ' + game.n + ' · Игра ' + format(gameNo), [0,0,0]);
  }
  function drawLinks(position) {
    const paths = ['', '', ''];
    const n = game.n;
    for (const [i,piece] of piecesByIndex) {
      const color = position[i];
      if (color > 2) continue;
      for (const [dx,dy] of [[1,0],[-1,1],[0,1],[1,1]]) {
        const x = piece.x + dx, y = piece.y + dy;
        if (x < 0 || x >= n || y >= n || position[y*n+x] !== color) continue;
        paths[color] += 'M' + xy(piece.x) + ' ' + xy(piece.y) + 'L' + xy(x) + ' ' + xy(y);
      }
    }
    for (const color of [1,2]) {
      let path = links.children[color - 1];
      if (!path) { path = svg('path', { class: 'art-' + colors[color] }); links.append(path); }
      if (path.getAttribute('d') !== paths[color]) path.setAttribute('d', paths[color]);
    }
  }
  // Trace the captured cells at the actual wall stones, not square tiles around the victims.
  function territoryPaths(mask, position, color) {
    let fill = '', outline = '';
    const n = game.n;
    const point = i => [xy(i % n), xy(Math.floor(i / n))];
    const edge = (a,b) => {
      const wall = mask[a] ? b : a;
      if (position[wall] === color) return point(wall);
      const p = point(a), q = point(b);
      return [(p[0]+q[0])/2, (p[1]+q[1])/2];
    };
    const pair = p => p.join(' ');
    const polygon = points => 'M' + points.map(pair).join('L') + 'Z';
    const segment = (a,b) => 'M' + pair(a) + 'L' + pair(b);
    for (let y = 0; y < n-1; y++) for (let x = 0; x < n-1; x++) {
      const i = y*n+x;
      const corners = [i,i+1,i+n+1,i+n];
      const inside = corners.map(j => mask[j]);
      if (!inside.some(Boolean)) continue;
      const separate = inside[0] === inside[2] && inside[1] === inside[3] && inside[0] !== inside[1];
      if (separate) {
        for (let j = 0; j < 4; j++) if (inside[j]) {
          const a = edge(corners[(j+3)%4],corners[j]), b = edge(corners[j],corners[(j+1)%4]);
          fill += polygon([a,point(corners[j]),b]);
          outline += segment(a,b);
        }
        continue;
      }
      const points = [], cuts = [];
      for (let j = 0; j < 4; j++) {
        const k = (j+1)%4;
        if (inside[j]) points.push(point(corners[j]));
        if (inside[j] !== inside[k]) {
          const p = edge(corners[j],corners[k]);
          points.push(p); cuts.push(p);
        }
      }
      fill += polygon(points);
      if (cuts.length === 2) outline += segment(...cuts);
    }
    return { fill, outline };
  }
  function drawTerritory(frame) {
    for (const c of [1,2]) {
      const { fill, outline } = territoryPaths(frame.masks[c], frame.board, c);
      const old = areaByColor.get(c);
      if (old?.fill === fill) continue;
      old?.node.remove();
      if (!fill) { areaByColor.delete(c); continue; }
      const node = svg('g', { class: 'art-' + colors[c] + (frame.captured[c] ? ' is-capture' : '') });
      node.append(svg('path', { d: fill, class: 'art-demo-fill' }),
        svg('path', { d: outline, class: 'art-demo-outline', pathLength: 1 }));
      areaByColor.set(c, { fill, node });
      land.append(node);
    }
  }
  function drawMove(frame) {
    const x = frame.index % game.n, y = Math.floor(frame.index / game.n);
    const group = svg('g', { class: 'art-' + frame.color + ' art-demo-point', transform: 'translate(' + xy(x) + ' ' + xy(y) + ')' });
    group.append(
      svg('circle', { r: 7.2, class: 'art-stone is-new' }),
      svg('path', { d: 'M-3.1-3.1l6.2 6.2m0-6.2-6.2 6.2', class: 'art-dead-cross' }),
    );
    piecesByIndex.set(frame.index, { x, y, group });
    pieces.append(group);
    for (const [i, piece] of piecesByIndex) piece.group.classList.toggle('is-dead', frame.board[i] > 2);
    pulse.replaceChildren(svg('circle', { cx: xy(x), cy: xy(y), r: 12, class: 'art-demo-halo art-' + frame.color }));
    drawTerritory(frame);
    drawLinks(frame.board);
    art.dataset.ply = String(frame.ply);
  }

  function arm() {
    clearTimeout(timer);
    if (paused || !visible || document.hidden || waiting) return;
    due = performance.now() + delay;
    timer = setTimeout(() => { timer = undefined; action(); }, delay);
  }
  function schedule(ms, callback) {
    delay = ms;
    action = callback;
    arm();
  }
  function advance() {
    if (worker) {
      waiting = true;
      worker.postMessage({ type: 'step' });
      return;
    }
    const frame = game.step();
    lastOpening = game.opening;
    present(frame);
  }
  function present(frame) {
    drawMove(frame);
    art.dataset.turn=frame.color==='red'?'blue':'red';
    const captured = frame.captured[1] + frame.captured[2];
    showState(captured ? 'Захват +' + captured
      : frame.revived ? 'Ожили +' + frame.revived : 'Ход ' + format(frame.ply), frame.score);
    if (!frame.ended) {
      schedule(captured || frame.revived ? timing.capture : timing.move, advance);
    } else {
      schedule(timing.resume, () => {
        showState(frame.score[1] === frame.score[2] ? 'Ничья'
          : frame.score[1] > frame.score[2] ? 'Победили красные' : 'Победили синие', frame.score);
        schedule(timing.finish, () => {
          board.classList.add('art-resetting');
          schedule(timing.fade, () => {
            reset();
            board.classList.remove('art-resetting');
            schedule(timing.resume, advance);
          });
        });
      });
    }
  }

  function suspend() {
    if (timer !== undefined) delay = Math.max(0, due - performance.now());
    clearTimeout(timer);
    timer = undefined;
  }
  function sync() {
    art.dataset.paused = String(paused || !visible || document.hidden);
    if (button) {
      (buttonText ?? button).textContent = paused ? 'Смотреть' : 'Пауза';
      button.setAttribute('aria-label', paused ? 'Смотреть демонстрационные партии' : 'Поставить демонстрационные партии на паузу');
    }
    if (paused || !visible || document.hidden) suspend();
    else if (timer === undefined) arm();
  }
  function setPaused(next) {
    paused = next;
    if (!paused && !game) reset();
    sync();
  }
  button?.addEventListener('click', () => {
    setPaused(!paused);
    document.dispatchEvent(new CustomEvent('dots-exhibition-pause', { detail: paused }));
  });
  if (!button) document.addEventListener('dots-exhibition-pause', event => setPaused(event.detail || reduce.matches));
  document.addEventListener('visibilitychange', sync);
  reduce.addEventListener('change', () => {
    if (reduce.matches) paused = true;
    sync();
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    }).observe(art);
  }
  if (button) button.hidden = false;
  if (!paused) reset();
  sync();
}

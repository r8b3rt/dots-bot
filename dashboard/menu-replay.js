// Lightweight, independent demo opponents. No match data, server calls or arena strategy code.
const colors = ['', 'red', 'blue'];
const neighbors = (i, n) => {
  const x = i % n, y = Math.floor(i / n);
  return [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, y ? i - n : -1, y < n - 1 ? i + n : -1];
};

function outside(board, n, color) {
  const mask = new Uint8Array(board.length);
  const stack = [];
  const visit = i => {
    if (i < 0 || mask[i] || board[i] === color) return;
    mask[i] = 1;
    stack.push(i);
  };
  for (let i = 0; i < n; i++) {
    visit(i); visit(board.length - n + i); visit(i * n); visit(i * n + n - 1);
  }
  while (stack.length) for (const i of neighbors(stack.pop(), n)) visit(i);
  return mask;
}

function simulate(board, n, index, color) {
  const next = board.slice();
  next[index] = color;
  for (let pass = 0; pass < 20; pass++) {
    let changed = false;
    for (const wall of [1, 2]) {
      const victim = 3 - wall;
      const open = outside(next, n, wall);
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

function localValue(board, n, index, color, profile, random) {
  const foe = 3 - color;
  const x = index % n, y = Math.floor(index / n);
  const rim = Math.min(x, y, n - 1 - x, n - 1 - y);
  let value = -Math.abs(rim - 1.7) * .16 + random() * profile.noise;
  for (const i of neighbors(index, n)) {
    if (i < 0) continue;
    if (board[i] === color) value += profile.connect;
    if (board[i] === foe) value += .42;
    const around = neighbors(i, n);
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
    if (xx >= 0 && xx < n && yy >= 0 && yy < n && board[yy*n+xx] === color) value += .6 * profile.connect;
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
const quick = { initial: 210, move: 170, capture: 395, resume: 305, finish: 670, fade: 320 };

const art = typeof document === 'undefined' ? null : document.querySelector('.menu-art');
if (art) {
  startReplay(art);
  const background = document.querySelector('.ambient-games');
  if (background) {
    for (let i=0;i<2;i++) {
      const field = document.createElement('div');
      field.className = 'ambient-round';
      // Local decorative markup; field geometry, captures and moves use the
      // very same rules and renderer as the live mini-game.
      field.innerHTML = '<svg class="art-board" viewBox="0 0 360 360" fill="none" focusable="false">'
        + '<defs><pattern id="ambient-grid-' + i + '" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40"/></pattern></defs>'
        + '<rect x="39.5" y="39.5" class="art-border art-board-grid" width="281" height="281" rx="4"/>'
        + '<rect x="40" y="40" class="art-board-grid" width="280" height="280" fill="url(#ambient-grid-' + i + ')"/>'
        + '<g class="art-fallback"/><g class="art-demo" display="none"><g class="art-demo-land"/><g class="art-demo-links"/><g class="art-demo-pieces"/><g class="art-demo-pulse"/></g></svg>'
        + '<span hidden><b class="art-red-score"></b><b class="art-blue-score"></b><span class="art-status"></span></span>';
      background.append(field);
      startReplay(field, { ...quick, initial: quick.initial + i*1150 });
    }
  }
}

// One worker serves all demonstrations, with separate board states.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const games = new Map();
  self.addEventListener('message', ({ data }) => {
    const { channel, type } = data;
    if (type === 'reset') games.set(channel, createExhibition({ size: data.size, lastOpening: data.lastOpening }));
    const exhibition = games.get(channel);
    if (type === 'step' && exhibition) {
      const frame = exhibition.step();
      self.postMessage({ channel, frame, opening: exhibition.opening });
    }
  });
}

function startReplay(art, timing = slow) {
  const button = art.querySelector('.art-toggle');
  const board = art.querySelector('.art-board');
  const grid = board.querySelectorAll('.art-board-grid');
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
      button.textContent = paused ? 'Смотреть' : 'Пауза';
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

// Short, scripted openings. The capture frames are checked against the real Dots rules in tests.
const longMoves = [[6,1],[6,3],[7,2],[6,4],[2,5],[2,3],[8,3],[3,4],[8,4],[7,4],[5,2],[3,5],[2,6],[3,6],[8,5],[2,7],[7,6],[1,6],[6,7],[1,5],[5,6],[0,2],[4,5],[1,4],[4,4],[0,7],[4,3],[8,8]];
const leftContour = [[2,3],[3,4],[3,5],[3,6],[2,7],[1,6],[1,5],[1,4]];
const rightContour = [[6,1],[7,2],[8,3],[8,4],[8,5],[7,6],[6,7],[5,6],[4,5],[4,4],[4,3],[5,2]];
const turn = ([x,y]) => [8-y,x];
export const demos = [
  { moves: longMoves, captures: {
    24: { color: 'blue', dead: [[2,5],[2,6]], contour: leftContour },
    27: { color: 'red', dead: [[6,3],[6,4],[7,4]], contour: rightContour },
  } },
  { moves: [[2,1],[2,2],[1,2],[6,4],[3,2],[5,5],[6,5],[7,5],[2,3],[0,0],[4,6],[6,6],[4,7],[7,7],[3,7],[1,6],[4,5],[0,7],[2,6],[3,6],[3,5],[8,8]],
    captures: {
      9: { color: 'red', dead: [[2,2]], contour: [[2,1],[3,2],[2,3],[1,2]] },
      12: { color: 'blue', dead: [[6,5]], contour: [[6,4],[7,5],[6,6],[5,5]] },
      21: { color: 'red', dead: [[3,6]], contour: [[3,5],[4,6],[3,7],[2,6]] },
    },
  },
  { moves: longMoves.map((_, i) => turn(longMoves[i ^ 1])), captures: {
    23: { color: 'red', dead: [[2,5],[2,6]].map(turn), contour: leftContour.map(turn) },
    28: { color: 'blue', dead: [[6,3],[6,4],[7,4]].map(turn), contour: rightContour.map(turn) },
  } },
];

const art = typeof document === 'undefined' ? null : document.querySelector('.menu-art');
if (art) startReplay(art);

function startReplay(art) {
  const button = art.querySelector('.art-toggle');
  const board = art.querySelector('.art-board');
  const fallback = art.querySelector('.art-fallback');
  const stage = art.querySelector('.art-demo');
  const land = art.querySelector('.art-demo-land');
  const links = art.querySelector('.art-demo-links');
  const pieces = art.querySelector('.art-demo-pieces');
  const pulse = art.querySelector('.art-demo-pulse');
  const status = art.querySelector('.art-status');
  const counters = {
    red: art.querySelector('.art-red-score'),
    blue: art.querySelector('.art-blue-score'),
  };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const points = new Map();
  const score = { red: 0, blue: 0 };
  const key = (x, y) => y * 9 + x;
  const xy = n => 40 + n * 40;
  const format = n => String(n).padStart(2, '0');
  let game = 0, next = 0, timer, visible = true, paused = reduce.matches, preview = paused;
  let delay = 540, due = 0, action = advance;

  function svg(tag, fields) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k,v] of Object.entries(fields)) node.setAttribute(k, v);
    return node;
  }
  function showState(text) {
    status.textContent = text;
    counters.red.textContent = score.red;
    counters.blue.textContent = score.blue;
  }
  function reset() {
    next = 0;
    score.red = score.blue = 0;
    points.clear();
    for (const layer of [land, links, pieces, pulse]) layer.replaceChildren();
    showState('Новая партия');
  }
  function drawLinks() {
    const paths = { red: '', blue: '' };
    for (const point of points.values()) {
      if (point.dead) continue;
      for (const [dx,dy] of [[1,0],[-1,1],[0,1],[1,1]]) {
        const x = point.x + dx, y = point.y + dy;
        if (x < 0 || x > 8 || y > 8) continue;
        const other = points.get(key(x,y));
        if (other?.color !== point.color || other.dead) continue;
        paths[point.color] += 'M' + xy(point.x) + ' ' + xy(point.y) + 'L' + xy(x) + ' ' + xy(y);
      }
    }
    links.replaceChildren(...Object.entries(paths).map(([color,d]) => svg('path', { d, class: 'art-' + color })));
  }
  function move(animate) {
    const demo = demos[game];
    const [x,y] = demo.moves[next];
    const color = next++ % 2 ? 'blue' : 'red';
    const group = svg('g', { class: 'art-' + color + ' art-demo-point', transform: 'translate(' + xy(x) + ' ' + xy(y) + ')' });
    group.append(
      svg('circle', { r: 7.2, class: animate ? 'art-stone is-new' : 'art-stone' }),
      svg('path', { d: 'M-3.1-3.1l6.2 6.2m0-6.2-6.2 6.2', class: 'art-dead-cross' }),
    );
    points.set(key(x,y), { x, y, color, group, dead: false });
    pieces.append(group);
    if (animate) pulse.replaceChildren(svg('circle', { cx: xy(x), cy: xy(y), r: 12, class: 'art-demo-halo art-' + color }));
    const cap = demo.captures[next];
    if (cap) {
      const area = svg('g', { class: 'art-' + cap.color + (animate ? ' is-capture' : '') });
      const d = 'M' + cap.contour.map(([cx,cy]) => xy(cx) + ' ' + xy(cy)).join('L') + 'Z';
      area.append(svg('path', { d, class: 'art-demo-fill' }), svg('path', { d, class: 'art-demo-outline', pathLength: 1 }));
      land.append(area);
      for (const [cx,cy] of cap.dead) {
        const victim = points.get(key(cx,cy));
        victim.dead = true;
        victim.group.classList.add('is-dead');
      }
      score[cap.color] += cap.dead.length;
    }
    drawLinks();
    showState(cap ? 'Захват +' + cap.dead.length : 'Ход ' + format(next));
    return cap;
  }

  function arm() {
    clearTimeout(timer);
    if (paused || !visible || document.hidden) return;
    due = performance.now() + delay;
    timer = setTimeout(() => { timer = undefined; action(); }, delay);
  }
  function schedule(ms, callback) {
    delay = ms;
    action = callback;
    arm();
  }
  function advance() {
    const captured = move(true);
    if (next < demos[game].moves.length) {
      schedule(captured ? 1470 : 700, advance);
    } else {
      schedule(2850, () => {
        board.classList.add('art-resetting');
        schedule(280, () => {
          game = (game + 1) % demos.length;
          reset();
          board.classList.remove('art-resetting');
          schedule(580, advance);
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
    button.textContent = paused ? 'Смотреть' : 'Пауза';
    button.setAttribute('aria-label', paused ? 'Продолжить мини-партию' : 'Поставить мини-партию на паузу');
    if (paused || !visible || document.hidden) suspend();
    else if (timer === undefined) arm();
  }
  button.addEventListener('click', () => {
    paused = !paused;
    if (!paused && preview) {
      preview = false;
      reset();
      schedule(400, advance);
    }
    sync();
  });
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
  fallback.setAttribute('display', 'none');
  stage.removeAttribute('display');
  button.hidden = false;
  reset();
  if (preview) {
    while (next < demos[0].moves.length) move(false);
    showState('Мини-партия');
  }
  sync();
}

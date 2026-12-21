// Low-resolution pigment map, smoothly enlarged by the browser. Pointer motion
// refracts a small rectangle of the existing map; it never translates a layer.
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const pools = {
  page: [[.13,.27,.25,.32,.82],[.80,.24,.31,.26,.95],[.29,.82,.29,.26,.9],[.93,.74,.25,.32,.75],[.50,.49,.23,.22,.52]],
  preview: [[.22,.25,.28,.31,.68],[.79,.39,.30,.32,.94],[.37,.78,.34,.30,.87]],
  board: [[.17,.23,.29,.30,.55],[.76,.32,.30,.27,.76],[.41,.84,.34,.26,.71]],
};
const palette = {
  dark: [[220,59,86],[235,105,82],[93,123,202],.65],
  light: [[175,54,102],[237,104,75],[99,137,198],.44],
  preview: [[233,77,111],[254,123,93],[105,128,203],.66],
};

export function paintPigment(out, w, h, kind = 'page', light = false, t = 0) {
  const tones = palette[kind === 'preview' ? 'preview' : light ? 'light' : 'dark'];
  const aspect = w / h;
  const poolsHere = pools[kind].map(([x,y,a,b,level], i) => [
    x + Math.sin(t * .28 + i * 1.71) * .022,
    y + Math.cos(t * .25 + i * 1.24) * .027, 1/a, 1/b, level,
  ]);
  const u = new Float32Array(w), v = new Float32Array(h);
  for (let x = 0; x < w; x++) u[x] = Math.sin(x / w * (8 + aspect) + t * .37) + .36 * Math.sin(x / w * 26 - t * .29);
  for (let y = 0; y < h; y++) v[y] = Math.sin(y / h * 9.5 - t * .34) + .4 * Math.cos(y / h * 19 + t * .31);
  const gain = kind === 'board' ? .43 : 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xx = (x + .5)/w + .036*v[y] + .013*u[x]*v[y];
    const yy = (y + .5)/h + .037*u[x] - .015*u[x]*v[y];
    let hot = 0, warm = 0;
    for (let k = 0; k < poolsHere.length; k++) {
      const [cx,cy,rx,ry,level] = poolsHere[k];
      const a = (xx-cx)*rx, b = (yy-cy)*ry;
      const weight = Math.max(0, 1 - a*a - b*b);
      const shade = weight*weight*level;
      if (k % 2) warm = Math.max(warm, shade);
      else hot = Math.max(hot, shade);
    }
    const a = (xx - .13) * 2.45, b = (yy - .14) * 2.3;
    const c = Math.max(0, 1 - a*a - b*b);
    const cool = c*c*.40;
    const sum = Math.max(.001, hot + warm + cool);
    const i = (y*w+x)*4;
    for (let channel = 0; channel < 3; channel++) {
      out[i+channel] = (tones[0][channel]*hot + tones[1][channel]*warm + tones[2][channel]*cool) / sum;
    }
    // Pigment mixtures do not grow brighter just because two soft edges meet.
    out[i+3] = 255 * Math.max(hot, warm, cool) * tones[3] * gain;
  }
}

export function ripplePatch(base, out, w, h, x, y, radius, strength, phase, patch) {
  const { left, top, width, height } = patch;
  const limit = radius * radius;
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const gx = px+left, gy = py+top;
    const dx = gx-x, dy = gy-y, dist = dx*dx+dy*dy;
    const dest = (py*width+px)*4;
    if (dist >= limit) {
      const src = (gy*w+gx)*4;
      for (let channel = 0; channel < 4; channel++) out[dest+channel] = base[src+channel];
      continue;
    }
    const r = Math.sqrt(dist) / radius;
    const fade = (1-r)*(1-r);
    const ring = Math.sin(17*r - phase) * fade * strength;
    const curl = Math.cos(13*r - phase*1.14) * fade * strength;
    const dxStep = dx * ring * .9 - dy * curl * .49;
    const dyStep = dy * ring * .9 + dx * curl * .49;
    const sx = clamp(gx+dxStep, 0, w-1), sy = clamp(gy+dyStep, 0, h-1);
    const ix = Math.floor(sx), iy = Math.floor(sy);
    const i = (iy*w+ix)*4, right = ix < w-1 ? 4 : 0, below = iy < h-1 ? w*4 : 0;
    const fx = sx-ix, fy = sy-iy;
    for (let channel = 0; channel < 4; channel++) {
      const a = i+channel;
      out[dest+channel] = (base[a]*(1-fx)+base[a+right]*fx)*(1-fy)
        +(base[a+below]*(1-fx)+base[a+below+right]*fx)*fy;
    }
    // Small curved highlights are visible only where there is pigment.
    const tint = Math.max(0, ring) * out[dest+3] / 255;
    out[dest] += tint*92; out[dest+1] += tint*41; out[dest+2] += tint*32;
    out[dest+3] *= 1 + ring*.16;
  }
}

function startWater() {
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const contrast = matchMedia('(forced-colors: active)');
  const surfaces = [];
  let hover = null, frame = 0, ambient = 0, last = -Infinity;
  const off = () => motion.matches || contrast.matches || root.dataset.motion === 'off';
  const light = () => root.dataset.theme === 'light' || (root.dataset.theme !== 'dark' && !dark.matches);
  for (const [selector, kind] of [['.ink-backdrop','page'],['.menu-art','preview'],['#viewport','board'],['.board-shell','board']]) {
    const host = document.querySelector(selector);
    if (!host) continue;
    const layer = host.querySelector(':scope > .ink-drift');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: true });
    if (!layer || !context) continue;
    layer.append(canvas);
    surfaces.push({ host, layer, canvas, context, kind, visible: true, base: null, old: null, wake: null });
  }
  if (!surfaces.length) return;
  const size = (s, force = false) => {
    const { width, height } = s.host.getBoundingClientRect();
    if (width < 2 || height < 2) return;
    const density = Math.min(.25, (s.kind === 'page' ? 196 : 154) / Math.max(width, height));
    const w = Math.max(16, Math.round(width*density)), h = Math.max(16, Math.round(height*density));
    if (!force && s.base && s.w === w && s.h === h) return;
    s.w = s.canvas.width = w; s.h = s.canvas.height = h;
    s.base = s.context.createImageData(w,h);
    s.old = s.wake = null;
    baseline(s, performance.now());
    s.layer.dataset.rendered = '';
  };
  function baseline(s, now) {
    if (!s.base) return;
    paintPigment(s.base.data, s.w, s.h, s.kind, light(), off() ? 0 : now/1000);
    s.context.putImageData(s.base,0,0);
    s.old = null;
  }
  function restore(s) {
    if (!s.old) return;
    const { left, top, width, height } = s.old;
    s.context.putImageData(s.base,0,0,left,top,width,height);
    s.old = null;
  }
  function sample(now) {
    frame = 0;
    if (off() || document.hidden) return;
    if (now-last < 25) { frame = requestAnimationFrame(sample); return; }
    last = now;
    let active = false;
    for (const s of surfaces) {
      const q = s.wake;
      if (!q) continue;
      if (now-q.at > 790 || !s.visible) { restore(s); s.wake = null; continue; }
      active = true;
      restore(s);
      const { x, y, radius } = q;
      const left = Math.max(0, Math.floor(x-radius)), top = Math.max(0, Math.floor(y-radius));
      const width = Math.min(s.w, Math.ceil(x+radius)) - left, height = Math.min(s.h, Math.ceil(y+radius)) - top;
      if (width < 1 || height < 1) continue;
      if (!s.patch || s.patch.width !== width || s.patch.height !== height) s.patch = s.context.createImageData(width,height);
      const patch = { left, top, width, height };
      const fall = Math.max(0, 1 - (now-q.at)/790);
      ripplePatch(s.base.data,s.patch.data,s.w,s.h,x,y,radius,fall*q.power,now*.011,patch);
      s.context.putImageData(s.patch,left,top);
      s.old = patch;
    }
    if (active) frame = requestAnimationFrame(sample);
  }
  const restart = () => {
    cancelAnimationFrame(frame); frame = 0;
    clearInterval(ambient); ambient = 0;
    hover = null;
    for (const s of surfaces) { s.wake = null; size(s,true); }
    if (!off() && !document.hidden) {
      ambient = setInterval(() => {
        for (const s of surfaces) if (s.visible && !s.wake) baseline(s,performance.now());
      }, 145);
    }
  };
  const rects = () => { for (const s of surfaces) s.rect = null; };
  window.addEventListener('pointermove', event => {
    if (off() || event.pointerType === 'touch') return;
    let current, rect;
    for (let i=surfaces.length-1;i>=0;i--) {
      const s = surfaces[i];
      if (!s.base || !s.visible || (s.kind === 'page' && event.target instanceof Element &&
          event.target.closest('.entry-card, .masthead, .player-header-tools, .card, .board-card, .box'))) continue;
      const b = s.rect ??= s.host.getBoundingClientRect();
      if (event.clientX>=b.left && event.clientX<b.right && event.clientY>=b.top && event.clientY<b.bottom) {
        current=s; rect=b; break;
      }
    }
    if (!current) { hover = null; return; }
    const s = current;
    const x = (event.clientX-rect.left)*s.w/rect.width;
    const y = (event.clientY-rect.top)*s.h/rect.height;
    const now = performance.now();
    const jump = hover?.s === s ? Math.hypot(x-hover.x,y-hover.y) : 1;
    const power = clamp(.72+jump*.075,.72,1.35);
    const radius = (s.kind === 'page' ? 145 : 110) * s.w / rect.width;
    hover = { s,x,y };
    s.wake = { x,y,radius,power,at:now };
    if (!frame) frame = requestAnimationFrame(sample);
  }, { passive: true });
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const s = surfaces.find(s => s.host === entry.target);
      s.visible = entry.isIntersecting;
      if (!s.visible) { restore(s); s.wake = null; }
    }
  });
  const resized = new ResizeObserver(entries => {
    rects();
    for (const entry of entries) size(surfaces.find(s => s.host === entry.target));
  });
  for (const s of surfaces) { visibility.observe(s.host); resized.observe(s.host); }
  window.addEventListener('scroll',rects,{ passive:true,capture:true });
  window.addEventListener('dots-theme-change',restart);
  document.addEventListener('visibilitychange',restart);
  motion.addEventListener('change',restart);
  contrast.addEventListener('change',restart);
  new MutationObserver(restart).observe(root,{ attributes:true,attributeFilter:['data-motion'] });
  restart();
}
if (typeof document !== 'undefined') startWater();

// Low-resolution pigment map, smoothly enlarged by the browser. Pointer motion
// refracts a small rectangle of the existing map; it never translates a layer.
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
// Use separate edge pockets rather than increasing one broad red wash.
const anchors = [[.13,.19],[.87,.19],[.13,.81],[.87,.81],[.50,.065],[.50,.935],[.035,.49],[.965,.51]];
const fivePools = [[0,1,2,3,4],[0,1,2,3,5],[0,1,2,3,6],[0,1,2,3,7]];
const sixPools = [[0,1,2,3,4,5],[0,1,2,3,6,7]];
const backdropMin = 5;

export function makeDropLayout(kind = 'page',random = Math.random,previous) {
  if (kind !== 'page' && kind !== 'section') {
    const flip=random()>=.5;
    return [[.22,flip?.73:.28],[.78,flip?.27:.72]].map(([x,y])=>[
      x+(random()-.5)*.045,y+(random()-.5)*.064,
      .31+random()*.045,.34+random()*.052,.88+random()*.11,
    ]);
  }
  const section=kind==='section';
  const count=previous===backdropMin ? backdropMin+1 : previous===backdropMin+1 ? backdropMin : backdropMin+Number(random()>=.5);
  const variants=count===backdropMin ? fivePools : sixPools;
  return variants[Math.floor(random()*variants.length)].map(i=>{
    const [x,y]=anchors[i], edgeCenter=i>=4;
    return [
      x+(random()-.5)*.035,y+(random()-.5)*.038,
      (edgeCenter?.205:section?.33:.30)+random()*.043,
      (edgeCenter?.25:section?.365:.35)+random()*.041,
      (edgeCenter?.81:.91)+random()*.087,
    ];
  });
}

function sceneDropCount(min) {
  const key = 'dots-water-count:' + location.pathname;
  let previous;
  try { previous = Number(sessionStorage.getItem(key)); } catch {}
  const count = previous===min ? min+1 : previous===min+1 ? min : min+Number(Math.random()>=.5);
  try { sessionStorage.setItem(key,String(count)); } catch {}
  return count;
}
const palette = {
  dark: [[216,43,73],[228,67,86],.66],
  light: [[187,47,83],[227,80,103],.45],
  preview: [[226,63,94],[241,94,105],.66],
};

export function paintPigment(out, w, h, kind = 'page', light = false, t = 0, drops = makeDropLayout(kind)) {
  const tones = palette[kind === 'preview' ? 'preview' : light ? 'light' : 'dark'];
  const aspect=w/h, range=kind==='page'?.043:kind==='section'?.070:.062;
  const poolsHere=drops.map(([x,y,a,b,level],i)=>{
    const swell=Math.sin(t*.73+i*2.08)*.11;
    return [x+Math.sin(t*.62+i*2.12)*range,y+Math.cos(t*.54+i*1.63)*range,
      1/(a*(1+swell)),1/(b*(1-swell*.63)),level];
  });
  const u = new Float32Array(w), v = new Float32Array(h);
  for (let x = 0; x < w; x++) u[x] = Math.sin(x / w * (8 + aspect) + t * .37) + .36 * Math.sin(x / w * 26 - t * .29);
  for (let y = 0; y < h; y++) v[y] = Math.sin(y / h * 9.5 - t * .34) + .4 * Math.cos(y / h * 19 + t * .31);
  const gain = kind === 'board' ? .64 : kind === 'section' ? 1.16 : 1;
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
    const sum = Math.max(.001, hot + warm);
    const i = (y*w+x)*4;
    for (let channel = 0; channel < 3; channel++) {
      out[i+channel] = (tones[0][channel]*hot + tones[1][channel]*warm) / sum;
    }
    // Pigment mixtures do not grow brighter just because two soft edges meet.
    out[i+3] = 255 * Math.max(hot, warm) * tones[2] * gain;
  }
}

export function ripplePatch(base, out, w, h, x, y, radius, strength, phase, patch, vx = 0, vy = 0, splash = null) {
  const { left, top, width, height } = patch;
  const limit = radius * radius;
  const life = splash ?? 0;
  const spread = life < .45 ? Math.sin(life/.45*Math.PI/2) : Math.cos((life-.45)/.55*Math.PI*1.52)*(1-(life-.45)/.55);
  const crest = .08 + life*.80;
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
    const ring = Math.sin(14*r - phase) * fade * strength;
    const curl = Math.cos(11*r - phase*1.08) * fade * strength;
    // Pull existing pigment into the swiped direction and pinch the sides.
    // Both displacements smoothly fall to zero at the same circular boundary.
    const along = (dx*vx + dy*vy) / radius, cross = (dx*vy - dy*vx) / radius;
    const weight = fade * (1 + 2*r) * strength;
    const pull = radius * .55 * weight * (1 + .55*along);
    const pinch = radius * cross * weight * .18;
    // A tap pushes pigment outward, leaves a thin expanding crest, then
    // reverses the flow before settling back exactly into the resting map.
    const band = Math.max(0,1-Math.abs(r-crest)*7);
    const pulse = splash === null ? 0 : (spread * (1-r) * 2.00 + band*(1-life)*.40);
    const dxStep = dx * ring * .78 - dy * curl * .42 - vx * pull + vy * pinch - dx * pulse;
    const dyStep = dy * ring * .78 + dx * curl * .42 - vy * pull - vx * pinch - dy * pulse;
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
    const tint = (Math.max(0, ring) + (splash === null ? 0 : band*band*(1-life)*.65)) * out[dest+3] / 255;
    out[dest] += tint*92; out[dest+1] += tint*41; out[dest+2] += tint*32;
    out[dest+3] *= 1 + ring*.16 + (splash === null ? 0 : (band*.34 - Math.max(0,spread)*fade*.33)*(1-life));
  }
}


// A swipe leaves several independent wakes. A crest moves outward from each
// point where it was made; moving the pointer cannot relocate an older crest.
export function wakeField(wakes, now, w, h) {
  const waves=[];
  let left=w, top=h, right=0, bottom=0;
  for (const q of wakes) {
    const age=(now-q.at)/980;
    if (age<0 || age>=1) continue;
    const crest=q.radius*(.22+.79*age);
    const thickness=q.radius*(.13+.045*age);
    const reach=crest+2.25*thickness;
    const wave={...q,crest,thickness,reach,force:q.force*(1-age)**1.85};
    waves.push(wave);
    left=Math.min(left,Math.floor(q.x-reach));right=Math.max(right,Math.ceil(q.x+reach));
    top=Math.min(top,Math.floor(q.y-reach));bottom=Math.max(bottom,Math.ceil(q.y+reach));
  }
  left=Math.max(0,left);top=Math.max(0,top);
  return {waves,left,top,width:Math.max(0,Math.min(w,right)-left),height:Math.max(0,Math.min(h,bottom)-top)};
}

export function paintWakePatch(base,out,w,h,field) {
  const {waves,left,top,width,height}=field;
  for (let py=0;py<height;py++) for(let px=0;px<width;px++) {
    const x=left+px,y=top+py,dest=(py*width+px)*4;
    let bendX=0,bendY=0,glint=0;
    for(const q of waves) {
      const dx=x-q.x,dy=y-q.y;
      if(Math.abs(dx)>=q.reach||Math.abs(dy)>=q.reach) continue;
      const d=Math.hypot(dx,dy);
      if(d<.1||d>=q.reach) continue;
      const nx=dx/d,ny=dy/d;
      const u=(d-q.crest)/q.thickness;
      if(Math.abs(u)>=2.25)continue;
      // The signed slope makes one bright crest and a darker trough, not
      // a copy of the whole stain. Momentum favors the sides of the wake.
      const window=(1-(u/2.25)**2)**2;
      const along=nx*q.vx+ny*q.vy;
      const cross=nx*q.vy-ny*q.vx;
      const slope=u*window*q.force*(.69+.31*cross*cross);
      const turn=window*q.force*along*.19;
      bendX+=nx*slope-ny*turn;
      bendY+=ny*slope+nx*turn;
      glint+=slope;
    }
    const sx=clamp(x+clamp(bendX,-7,7),0,w-1), sy=clamp(y+clamp(bendY,-7,7),0,h-1);
    const ix=Math.floor(sx),iy=Math.floor(sy),i=(iy*w+ix)*4;
    const right=ix+1<w?4:0,below=iy+1<h?w*4:0,fx=sx-ix,fy=sy-iy;
    for(let k=0;k<4;k++){
      const a=i+k;
      out[dest+k]=(base[a]*(1-fx)+base[a+right]*fx)*(1-fy)
        +(base[a+below]*(1-fx)+base[a+below+right]*fx)*fy;
    }
    const light=clamp(glint*.019,-.14,.20)*out[dest+3]/255;
    out[dest]+=light*100;
    out[dest+1]+=light*42;
    out[dest+2]+=light*40;
  }
}

function paintContact(s,rx,ry,scale) {
  s.contact?.remove();
  const bead = document.createElement('span');
  bead.className = 'ink-contact';
  bead.style.left = rx+'px';
  bead.style.top = ry+'px';
  bead.style.setProperty('--splash-size',scale+'px');
  const film = document.createElement('i');
  film.className = 'ink-contact-film';
  bead.append(film);
  for (let i=0;i<8;i++) {
    const drop = document.createElement('i');
    const angle=(Math.PI*2/8)*(i+.2), reach=scale*(.48+(i%3)*.10);
    drop.className = 'ink-contact-bead';
    drop.style.setProperty('--sx',(Math.cos(angle)*reach).toFixed(1)+'px');
    drop.style.setProperty('--sy',(Math.sin(angle)*reach*.78).toFixed(1)+'px');
    drop.style.setProperty('--bead',(4+(i%3)*2)+'px');
    bead.append(drop);
  }
  s.contact=bead;
  s.layer.append(bead);
  film.addEventListener('animationend',()=>{bead.remove();if(s.contact===bead)s.contact=null;},{once:true});
}

function startWater() {
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const contrast = matchMedia('(forced-colors: active)');
  const surfaces = [];
  const pageKind=document.body.classList.contains('menu-page')?'page':'section';
  const previous=2*backdropMin+1-sceneDropCount(backdropMin);
  let hover = null, frame = 0, ambient = 0, last = -Infinity;
  const off = () => motion.matches || contrast.matches || root.dataset.motion === 'off';
  const light = () => root.dataset.theme === 'light' || (root.dataset.theme !== 'dark' && !dark.matches);
  for (const [selector, kind] of [['.ink-backdrop',pageKind],['.menu-art','preview'],['#viewport','board'],['.board-shell','board']]) {
    const host = document.querySelector(selector);
    if (!host) continue;
    const layer = host.querySelector(':scope > .ink-drift');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: true });
    if (!layer || !context) continue;
    layer.append(canvas);
    const drops=makeDropLayout(kind,Math.random,host.classList.contains('ink-backdrop')?previous:undefined);
    layer.dataset.pools = String(drops.length);
    surfaces.push({ host, layer, canvas, context, kind, drops, visible: true, base: null, old: null, wake: null });
  }
  if (!surfaces.length) return;
  const size = (s, force = false) => {
    const { width, height } = s.host.getBoundingClientRect();
    if (width < 2 || height < 2) return;
    const density = Math.min(.25, (s.host.classList.contains('ink-backdrop') ? 196 : 154) / Math.max(width, height));
    const w = Math.max(16, Math.round(width*density)), h = Math.max(16, Math.round(height*density));
    if (!force && s.base && s.w === w && s.h === h) return;
    s.w = s.canvas.width = w; s.h = s.canvas.height = h;
    s.base = s.context.createImageData(w,h);
    s.old=s.wake=null;
    s.waves=[];
    baseline(s, performance.now());
    s.layer.dataset.rendered = '';
  };
  function baseline(s, now) {
    if (!s.base) return;
    paintPigment(s.base.data, s.w, s.h, s.kind, light(), off() ? 0 : now/1000,s.drops);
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
      if(!s.visible){restore(s);s.wake=null;s.waves=[];continue;}
      if(s.waves?.length){
        s.waves=s.waves.filter(q=>now-q.at<980);
        restore(s);
        if(!s.waves.length)continue;
        active=true;
        const field=wakeField(s.waves,now,s.w,s.h);
        if(!field.width||!field.height)continue;
        if(!s.patch||s.patch.width!==field.width||s.patch.height!==field.height)s.patch=s.context.createImageData(field.width,field.height);
        paintWakePatch(s.base.data,s.patch.data,s.w,s.h,field);
        s.context.putImageData(s.patch,field.left,field.top);
        s.old=field;
        continue;
      }
      const q = s.wake;
      if (!q) continue;
      const lifetime = 1120;
      if (now-q.at > lifetime) { restore(s); s.wake = null; continue; }
      active = true;
      restore(s);
      const { x, y, radius } = q;
      const left = Math.max(0, Math.floor(x-radius)), top = Math.max(0, Math.floor(y-radius));
      const width = Math.min(s.w, Math.ceil(x+radius)) - left, height = Math.min(s.h, Math.ceil(y+radius)) - top;
      if (width < 1 || height < 1) continue;
      if (!s.patch || s.patch.width !== width || s.patch.height !== height) s.patch = s.context.createImageData(width,height);
      const patch = { left, top, width, height };
      const age = clamp((now-q.at)/lifetime,0,1);
      const fall = (1-age) ** 1.65;
      ripplePatch(s.base.data,s.patch.data,s.w,s.h,x,y,radius,fall*q.power,now*.011,patch,q.vx,q.vy,q.tap ? age : null);
      s.context.putImageData(s.patch,left,top);
      s.old = patch;
    }
    if (active) frame = requestAnimationFrame(sample);
  }
  const restart = () => {
    cancelAnimationFrame(frame); frame = 0;
    clearInterval(ambient); ambient = 0;
    hover = null;
    for (const s of surfaces) { s.wake = null; s.contact?.remove(); s.contact=null; size(s,true); }
    if (!off() && !document.hidden) {
      ambient = setInterval(() => {
        for (const s of surfaces) if (s.visible && !s.wake && !s.waves?.length) baseline(s,performance.now());
      }, 64);
    }
  };
  const rects = () => { for (const s of surfaces) s.rect = null; };
  const pointEffect = (event,tap) => {
    if (off() || (tap&&event.button!==0) || (event.target instanceof Element &&
        event.target.closest('button, input, select, a')) || (!tap&&event.pointerType==='touch'&&event.target.id==='board')) return;
    let current, rect;
    for (let i=surfaces.length-1;i>=0;i--) {
      const s = surfaces[i];
      if (!s.base || !s.visible || (s.host.classList.contains('ink-backdrop') && event.target instanceof Element &&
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
    const prior = hover?.s === s && now-hover.at < 125 ? hover : null;
    const dx = prior ? x-prior.x : 0, dy = prior ? y-prior.y : 0;
    const dist = Math.hypot(dx,dy);
    if (!tap && s.wake?.tap && Math.hypot(x-s.wake.x,y-s.wake.y) < s.w*6/rect.width) return;
    hover={s,x,y,at:now};
    const density=s.w/rect.width;
    if(tap){
      s.waves=[];
      s.wake={x,y,radius:(s.host.classList.contains('ink-backdrop')?184:139)*density,power:0,vx:0,vy:0,at:now,tap};
      const at=(clamp(Math.round(y),0,s.h-1)*s.w+clamp(Math.round(x),0,s.w-1))*4+3;
      if(s.base.data[at]>=7)paintContact(s,event.clientX-rect.left,event.clientY-rect.top,s.host.classList.contains('ink-backdrop')?142:112);
    }else{
      if(!prior||dist<1.6*density||dist>145*density)return;
      s.wake=null;
      const lastWave=s.waves.at(-1);
      if(lastWave&&Math.hypot(x-lastWave.x,y-lastWave.y)<8*density&&now-lastWave.at<28)return;
      const speed=clamp(dist/(Math.max(14,now-prior.at)*density*.7),.12,1);
      const segments=clamp(Math.ceil(dist/(33*density)),1,3);
      for(let j=1;j<=segments;j++){
        const p=j/segments;
        s.waves.push({x:prior.x+dx*p,y:prior.y+dy*p,vx:dx/dist,vy:dy/dist,
          radius:Math.max(5,(68+speed*37)*density),force:2.6+speed*3.2,at:now-(segments-j)*9});
      }
      s.waves=s.waves.slice(-9);
    }
    if (!frame) frame=requestAnimationFrame(sample);
  };
  window.addEventListener('pointermove',event=>pointEffect(event,false),{passive:true});
  window.addEventListener('pointerdown',event=>pointEffect(event,true),{passive:true});
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const s = surfaces.find(s => s.host === entry.target);
      s.visible = entry.isIntersecting;
      if (!s.visible) { restore(s); s.wake=null; s.waves=[]; }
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

// Low-resolution pigment map, smoothly enlarged by the browser. Pointer motion
// refracts a small rectangle of the existing map; it never translates a layer.
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
// Color comes in two continuous bands along opposite edges. Curved falloff
// changes with time without creating closed, high-contrast color islands.
const palettes = {
  dark: [[151,56,99],[193,92,122],[52,88,157],[91,117,185]],
  light: [[145,80,120],[172,106,140],[77,113,179],[110,142,201]],
  preview: [[160,67,113],[194,100,147],[59,95,169],[91,125,193]],
  previewLight: [[196,109,128],[225,145,127],[79,125,195],[128,157,221]],
};
const smooth=(a,b,n)=> {
  const x=clamp((n-a)/(b-a),0,1);
  return x*x*(3-2*x);
};

export function paintPigment(out, w, h, kind = 'page', light = false, t = 0) {
  const p=palettes[kind==='preview'?(light?'previewLight':'preview'):light?'light':'dark'];
  const gain=kind==='board'?.57:kind==='section'?1.09:1;
  const opacity=light?(kind==='preview'?.30:.33):.56;
  for(let y=0;y<h;y++){
    const ny=(y+.5)/h;
    // Keep the landing-page warm band against the bottom-right edge
    // without flattening its drift farther up the screen.
    const lowerWarm=kind==='page'?smooth(.43,.98,ny):0;
    const warmAngle=ny*.15-.075+Math.sin(ny*4.6-t*.47)*.053+Math.cos(ny*9.2+t*.31)*.016
      -lowerWarm*(.057+.012*Math.sin(ny*5+t*.35));
    const coolAngle=ny*.15-.075+Math.sin(ny*5.2+t*.38+1.6)*.060;
    const warmStrength=(.78+.15*Math.cos(ny*4.15-t*.37))*(1-.18*lowerWarm);
    const coolStrength=.80+.13*Math.cos(ny*3.65+t*.29+1);
    // These fold amplitudes depend on scanline and time, never on x.
    const warmRidge=.47+.25*Math.sin(ny*5+t*.30);
    const coolRidge=.54+.24*Math.cos(ny*4.7-t*.27);
    for(let x=0;x<w;x++){
      const nx=(x+.5)/w;
      const warm=smooth(.52,1.04,nx+warmAngle)*warmStrength;
      const cool=smooth(.52,1.04,1-nx+coolAngle)*coolStrength;
      // The soft inner fold is part of each band and never a separate blob.
      // Most pixels are clear or belong to one band. Do not mix colors
      // from an absent band, and overwrite old pixels as bands drift away.
      const idx=(y*w+x)*4;
      if (!warm && !cool) {
        out[idx]=out[idx+1]=out[idx+2]=out[idx+3]=0;
        continue;
      }
      const weight=Math.max(.001,warm+cool);
      if (!warm || !cool) {
        const start=warm?p[0]:p[2], end=warm?p[1]:p[3];
        const density=warm||cool;
        const fold=warm ? smooth(.18,.73,density)*warmRidge : smooth(.14,.66,density)*coolRidge;
        for(let j=0;j<3;j++) out[idx+j]=(start[j]+(end[j]-start[j])*fold)*density/weight;
        out[idx+3]=255*density*opacity*gain;
        continue;
      }
      const warmFold=smooth(.18,.73,warm)*warmRidge;
      const coolFold=smooth(.14,.66,cool)*coolRidge;
      for(let j=0;j<3;j++){
        const wv=p[0][j]+(p[1][j]-p[0][j])*warmFold;
        const cv=p[2][j]+(p[3][j]-p[2][j])*coolFold;
        out[idx+j]=(wv*warm+cv*cool)/weight;
      }
      out[idx+3]=255*Math.max(warm,cool)*opacity*gain;
    }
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
    if(bendX===0&&bendY===0&&glint===0) {
      const src=(y*w+x)*4;
      out[dest]=base[src];out[dest+1]=base[src+1];out[dest+2]=base[src+2];out[dest+3]=base[src+3];
      continue;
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

function paintContact(layer,rx,ry,scale) {
  while(layer.childElementCount>=4) layer.firstElementChild.remove();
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
  layer.append(bead);
  const cleanup=setTimeout(()=>bead.remove(),1300);
  film.addEventListener('animationend',()=>{clearTimeout(cleanup);bead.remove();},{once:true});
}

const clickEffectKey='dots-click-effect';

function installClickEffect(off) {
  const buildLayer=host=>{
    const node=document.createElement('div');
    node.className='ink-click-layer';
    node.setAttribute('aria-hidden','true');
    host.append(node);
    return node;
  };
  const layer=buildLayer(document.body), dialogLayers=new WeakMap();
  function show(target,x,y,scale) {
    const dialog=target.closest?.('dialog[open]');
    if(dialog) {
      const rect=dialog.getBoundingClientRect();
      if(x>=rect.left&&x<rect.right&&y>=rect.top&&y<rect.bottom){
        let local=dialogLayers.get(dialog);
        if(!local){local=buildLayer(dialog);dialogLayers.set(dialog,local);}
        paintContact(local,x-rect.left-dialog.clientLeft+dialog.scrollLeft,y-rect.top-dialog.clientTop+dialog.scrollTop,scale);
        return;
      }
    }
    paintContact(layer,x,y,scale);
  }
  const clear=()=>document.querySelectorAll('.ink-click-layer').forEach(node=>node.replaceChildren());
  const read=()=>{try{return localStorage.getItem(clickEffectKey)!=='off';}catch{return true;}};
  let enabled=read();
  const button=document.createElement('button');
  button.type='button';
  button.className='motion-switch click-effect-switch';
  button.dataset.dotsClickEffect='';
  button.setAttribute('aria-label','Эффект нажатия');
  button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5m-9.5 9.5a9.5 9.5 0 0 1-9.5-9.5"/><path class="motion-slash" d="M4 20 20 4"/></svg>';
  const sync=()=>{
    button.setAttribute('aria-pressed',String(enabled));
    button.title=enabled?'Эффект нажатия включён':'Эффект нажатия выключен';
    if(!enabled||off()) clear();
  };
  button.addEventListener('click',()=>{
    enabled=!enabled;
    try{localStorage.setItem(clickEffectKey,enabled?'on':'off');}catch{}
    sync();
  });
  document.querySelector('[data-dots-motion]')?.after(button);
  sync();
  const canPlay=()=>enabled&&!off()&&!document.hidden&&!document.documentElement.hasAttribute("data-menu-morph");
  window.addEventListener('pointerdown',event=>{
    if(!canPlay()||event.button!==0||event.isPrimary===false||event.target.closest?.('[data-dots-click-effect]'))return;
    show(event.target,event.clientX,event.clientY,event.pointerType==='touch'?100:126);
  },{capture:true,passive:true});
  window.addEventListener('click',event=>{
    if(!canPlay()||event.detail!==0)return;
    const control=event.target.closest?.('button, a[href], input, select, summary, [role="button"]');
    if(!control||control===button)return;
    const box=control.getBoundingClientRect();
    if(box.width&&box.height)show(control,box.left+box.width/2,box.top+box.height/2,100);
  },{capture:true,passive:true});
  window.addEventListener('storage',event=>{if(event.key===clickEffectKey||event.key===null){enabled=read();sync();}});
  window.addEventListener('pageshow',event=>{if(event.persisted){enabled=read();sync();}});
  window.addEventListener('dots-motion-change',sync);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
  return ()=>enabled;
}

function startWater() {
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const contrast = matchMedia('(forced-colors: active)');
  const surfaces = [];
  const pageKind=document.body.classList.contains('menu-page')?'page':'section';
  let hover = null, frame = 0, ambient = 0, last = -Infinity;
  const off = () => motion.matches || contrast.matches || root.dataset.motion === 'off';
  const clickEffectEnabled=installClickEffect(off);
  const light = () => root.dataset.theme === 'light' || (root.dataset.theme !== 'dark' && !dark.matches);
  for (const [selector, kind] of [['.ink-backdrop',pageKind],['.menu-art','preview'],['#viewport','board'],['.board-shell','board']]) {
    const host = document.querySelector(selector);
    if (!host) continue;
    const layer = host.querySelector(':scope > .ink-drift');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: true });
    if (!layer || !context) continue;
    layer.append(canvas);
    layer.dataset.lightBands = '2';
    surfaces.push({ host,layer,canvas,context,kind,visible:true,base:null,old:null,wake:null,phase:0,ambientAt:0 });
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
    baseline(s);
    s.layer.dataset.rendered = '';
  };
  function baseline(s) {
    if (!s.base) return;
    paintPigment(s.base.data,s.w,s.h,s.kind,light(),s.phase);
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
      if(q.tap&&!clickEffectEnabled()){restore(s);s.wake=null;continue;}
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
  const morphing=()=>root.hasAttribute('data-menu-morph');
  const restarting = () => root.hasAttribute('data-dots-navigating') || morphing();
  const restart = (repaint = true) => {
    cancelAnimationFrame(frame); frame = 0;
    clearInterval(ambient); ambient = 0;
    hover = null;
    const then=performance.now();
    for (const s of surfaces) { s.wake=null; s.ambientAt=then; if(repaint) size(s,true); else restore(s); }
    if (!off() && !document.hidden && !restarting()) {
      ambient=setInterval(()=>{
        const now=performance.now();
        for(const s of surfaces){
          const dt=Math.min(48,now-s.ambientAt);
          s.ambientAt=now;
          if(!s.visible||s.wake||s.waves?.length)continue;
          // Hold the local light phase during refraction; never jump to the wall clock.
          s.phase+=dt*.00048;
          baseline(s);
        }
      },36);
    }
  };
  const rects = () => { for (const s of surfaces) s.rect = null; };
  const pointEffect = (event,tap) => {
    if (off() || restarting() || (tap&&(!clickEffectEnabled()||event.button!==0||event.isPrimary===false)) || (event.target instanceof Element &&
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
    if (!morphing()) for (const entry of entries) size(surfaces.find(s => s.host === entry.target));
  });
  for (const s of surfaces) { visibility.observe(s.host); resized.observe(s.host); }
  window.addEventListener('scroll',rects,{ passive:true,capture:true });
  window.addEventListener('dots-theme-change',restart);
  window.addEventListener('dots-navigation-change',()=>restart(false));
  window.addEventListener('dots-menu-view-change',()=>restart(!morphing()));
  document.addEventListener('visibilitychange',restart);
  motion.addEventListener('change',restart);
  contrast.addEventListener('change',restart);
  window.addEventListener('dots-motion-change',()=>restart(false));
  restart();
}
if (typeof document !== 'undefined') startWater();

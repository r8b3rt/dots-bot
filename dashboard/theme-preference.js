(() => {
  'use strict';
  const key = 'dots-color-theme';
  const motionKey = 'dots-motion';
  const choices = ['auto', 'light', 'dark'];
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const normalize = value => choices.includes(value) ? value : 'auto';
  const read = () => {
    try { return normalize(localStorage.getItem(key)); } catch { return 'auto'; }
  };
  const readMotion = () => { try { return localStorage.getItem(motionKey)!=='off'; } catch { return true; } };
  let saved = read(), motion=readMotion(), temporaryMotion=false;
  let temporary = false;
  const sync = () => {
    for (const control of document.querySelectorAll('[data-dots-theme]')) {
      if (control.type === 'radio') control.checked = control.value === saved;
      else control.value = saved;
    }
  };
  function showMotion() {
    root.dataset.motion=motion?'on':'off';
    const control=document.querySelector('[data-dots-motion]');
    if(control){
      control.setAttribute('aria-pressed',String(motion));
      control.title=motion?'Анимации включены':'Анимации выключены';
    }
  }
  function syncMotion() {
    const before=root.dataset.motion;
    showMotion();
    if(root.dataset.motion!==before) window.dispatchEvent(new Event('dots-motion-change'));
  }
  function apply() {
    root.dataset.theme = saved;
    sync();
    window.dispatchEvent(new Event('dots-theme-change'));
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  const palette = value => value === 'auto' ? (system.matches ? 'dark' : 'light') : value;
  let sweep;
  function clearSweep() {
    delete root.dataset.themeSweep;
    for (const p of ['--theme-x','--theme-y','--theme-reach']) root.style.removeProperty(p);
  }
  function cancelSweep() {
    if (!sweep) return;
    sweep.skipTransition();
    sweep=undefined;
    clearSweep();
  }
  function set(value, control) {
    const next=normalize(value);
    if (next===saved) return;
    cancelSweep();
    saved=next;
    try { localStorage.setItem(key, saved); temporary = false; } catch { temporary = true; }
    if (typeof document.startViewTransition!=='function' || reduced.matches || contrast.matches || document.hidden || root.hasAttribute('data-dots-navigating') ||
        root.dataset.motion==='off' || palette(normalize(root.dataset.theme))===palette(next)) {
      apply();return;
    }
    const target=control?.closest('label')??control??document.querySelector('.theme-switch');
    const rect=target?.getBoundingClientRect();
    const x=rect?rect.left+rect.width/2:innerWidth/2, y=rect?rect.top+rect.height/2:innerHeight/2;
    const reach=Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y));
    root.style.setProperty('--theme-x',x+'px');
    root.style.setProperty('--theme-y',y+'px');
    root.style.setProperty('--theme-reach',reach+'px');
    root.dataset.themeSweep='';
    const transition=document.startViewTransition(()=>{
      if(sweep!==transition)return;
      apply();
      // Let the player board and charts redraw in the new palette before capture.
      return new Promise(resolve=>{
        const fallback=setTimeout(resolve,70);
        requestAnimationFrame(()=>{clearTimeout(fallback);resolve();});
      });
    });
    sweep=transition;
    transition.ready.catch(()=>{});
    const finish=()=>{if(sweep===transition){sweep=undefined;clearSweep();}};
    transition.finished.then(finish,finish);
  }
  window.DotsTheme = Object.freeze({ cycle: () => set(choices[(choices.indexOf(saved) + 1) % choices.length]) });
  root.dataset.theme = saved;
  root.dataset.motion=motion?'on':'off';
  document.addEventListener('DOMContentLoaded',()=>{sync();showMotion();},{once:true});
  document.addEventListener('click',event=>{
    if(!event.target.closest?.('[data-dots-motion]'))return;
    motion=!motion;
    try { localStorage.setItem(motionKey,motion?'on':'off');temporaryMotion=false; } catch { temporaryMotion=true; }
    if(!motion&&sweep){cancelSweep();apply();}
    syncMotion();
  });
  document.addEventListener('change', event => {
    const control = event.target;
    if (control.matches('[data-dots-theme]') && (control.type !== 'radio' || control.checked)) set(control.value,control);
  });
  system.addEventListener('change', () => { if (saved === 'auto') { cancelSweep();apply(); } });
  for(const setting of [reduced,contrast]) setting.addEventListener('change',()=>{
    if(setting.matches&&sweep){cancelSweep();apply();}
  });
  const canAnimate=()=>motion&&!reduced.matches&&!contrast.matches&&!document.hidden;
  let navigating, exit, intro;
  // Repaint the source route's last decorative frame while modules load. Only
  // known SVG elements and inert numeric path data are reconstructed here.
  function bridgeBackdrop() {
    if(typeof MutationObserver!=='function'||typeof document.createElementNS!=='function')return;
    let picture;
    try {picture=JSON.parse(sessionStorage.getItem('dots-backdrop-poster-v2'));} catch {return;}
    if(!Array.isArray(picture?.bounds)||picture.bounds.length!==2||
       !picture.bounds.every(n=>Number.isFinite(n)&&n>0&&n<=20000)||!Array.isArray(picture.groups)||picture.groups.length>120)return;
    const paint=()=>{
      const host=document.querySelector('.ambient-games');
      if(!host)return false;
      if(host.querySelector('.ambient-board'))return true;
      const ns='http://www.w3.org/2000/svg', make=(tag,cls)=>{
        const node=document.createElementNS(ns,tag);node.setAttribute('class',cls);return node;
      };
      const svg=make('svg','ambient-board ambient-bridge');
      svg.setAttribute('viewBox','0 0 '+picture.bounds.join(' '));svg.setAttribute('preserveAspectRatio','xMidYMid slice');
      for(const row of picture.groups) {
        if(!Array.isArray(row)||!['red','blue'].includes(row[0])||!Number.isFinite(row[1]))continue;
        const group=make('g','ambient-team ambient-'+row[0]);
        group.setAttribute('opacity',Math.min(1,Math.max(0,row[1])));
        if(row[6]===true)group.setAttribute('data-ambient-match','poster');
        for(const [j,cls] of [[3,'ambient-match-claim'],[0,'ambient-links'],[1,'ambient-stones'],[2,'ambient-dead']]) {
          const d=row[j+2];
          if(typeof d!=='string'||!d||d.length>300000||!/^[0-9eE+,. ahvZLM-]+$/.test(d))continue;
          const path=make('path',cls);path.setAttribute('d',d);group.append(path);
        }
        svg.append(group);
      }
      if(svg.childElementCount) {
        host.prepend(svg);
        // The carried SVG is cropped with xMidYMid slice; carry the same
        // transform to the dotted wallpaper until the live renderer takes over.
        const g=picture.grid, w=host.clientWidth,h=host.clientHeight;
        if(Array.isArray(g)&&g.length===3&&g.every(Number.isFinite)&&g[0]>0&&w>0&&h>0) {
          const scale=Math.max(w/picture.bounds[0],h/picture.bounds[1]), style=document.body.style;
          style.setProperty('--dots-grid-step',g[0]*scale+'px');
          style.setProperty('--dots-grid-x',g[1]*scale+(w-picture.bounds[0]*scale)/2+'px');
          style.setProperty('--dots-grid-y',g[2]*scale+(h-picture.bounds[1]*scale)/2+'px');
        }
      }
      return true;
    };
    if(!paint()) {
      const observer=new MutationObserver(()=>{if(paint())observer.disconnect();});
      observer.observe(root,{childList:true,subtree:true});
      document.addEventListener('DOMContentLoaded',()=>{paint();observer.disconnect();},{once:true});
    }
  }
  bridgeBackdrop();
  const arrivalKey='dots-page-arrival';
  const activation=()=>globalThis.navigation?.activation;
  const navigationFrom=()=>activation()?.from?.url??document.referrer;
  function noteArrival(href) {
    try {
      const target=new URL(href,location.href);
      if(target.origin===location.origin && (target.pathname!==location.pathname || activation()?.navigationType==='replace')) {
        sessionStorage.setItem(arrivalKey, JSON.stringify({url:target.pathname+target.search,at:Date.now()}));
      }
    } catch {}
  }
  function recentArrival() {
    try {
      const mark=JSON.parse(sessionStorage.getItem(arrivalKey));
      return mark?.url===location.pathname+location.search && Date.now()-mark.at<10000;
    } catch {return false;}
  }
  function internalArrival() {
    const from=navigationFrom();
    if(activation()?.navigationType==='reload')return false;
    if(from) {
      const url=new URL(from,location.href);
      if(url.origin===location.origin && (url.pathname!==location.pathname||activation()?.navigationType==='replace'))return true;
    }
    return recentArrival();
  }
  function entry() {
    if(intro||!canAnimate()||location.pathname!=='/'||internalArrival()||globalThis.navigation?.activation?.navigationType==='traverse')return;
    intro=true;
    root.dataset.dotsIntro='';
    setTimeout(()=>delete root.dataset.dotsIntro,740);
  }
  function fallbackArrival() {
    if(!canAnimate())return;
    const foreground=document.querySelector('.entry-card, .player-header, .masthead');
    foreground?.animate?.([{opacity:0,transform:'translateY(14px)'},{opacity:1,transform:'none'}],
      {duration:350,easing:'cubic-bezier(.22,.67,.26,1)',id:'dots-page-fallback'});
    const content=document.querySelector('.layout, .masthead + main');
    content?.animate?.([{opacity:.55},{opacity:1}],{duration:270,easing:'ease-out'});
  }
  function navigation(event) {
    if(event.type==='pageswap'&&event.activation?.entry?.url)noteArrival(event.activation.entry.url);
    if(event.type==='pagereveal') queueMicrotask(()=>{try{sessionStorage.removeItem(arrivalKey);}catch{}});
    if (!event.viewTransition) {
      if(event.type==='pagereveal'&&internalArrival()) fallbackArrival();
      else if(event.type==='pagereveal') entry();
      return;
    }
    if(!canAnimate()){event.viewTransition.skipTransition();return;}
    const transition=navigating=event.viewTransition;
    root.dataset.dotsNavigating='';
    const signal=()=>window.dispatchEvent(new Event('dots-navigation-change'));
    signal();
    const finish=()=>{
      if(navigating!==transition)return;
      navigating=undefined;
      delete root.dataset.dotsNavigating;
      delete root.dataset.authForward;
      if(!document.hidden)signal();
    };
    if(event.type==='pagereveal') transition.ready.catch(fallbackArrival);
    transition.finished.then(finish,finish);
  }
  window.addEventListener('pageswap',navigation);
  window.addEventListener('pagereveal',navigation);
  // Older browsers can still animate a direct opening without native page snapshots.
  if(!('onpagereveal' in window)) document.addEventListener('DOMContentLoaded',()=>{
    if(typeof location!=='undefined')entry();
  },{once:true});
  const externalLink=event=>{
    const link=event.target.closest?.('a[href]');
    if(!link||link.hasAttribute('download'))return null;
    const url=new URL(link.href,location.href);
    return ['http:','https:'].includes(url.protocol)&&url.origin!==location.origin?link:null;
  };
  document.addEventListener('pointerdown',event=>{
    if(event.button!==0||!canAnimate())return;
    const link=externalLink(event);
    link?.animate?.([
      {opacity:1,transform:'translateY(0)'},
      {opacity:.72,transform:'translateY(1px)'},
      {opacity:1,transform:'translateY(0)'},
    ],{duration:210,easing:'ease-out'});
  },{passive:true});
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||!canAnimate())return;
    const clicked=event.target.closest?.('a[href]');
    if(clicked&&!clicked.hasAttribute('download')&&(!clicked.target||clicked.target.toLowerCase()==='_self'))noteArrival(clicked.href);
    const link=externalLink(event);
    if(!link||link.target&&link.target.toLowerCase()!=='_self'||!document.body?.animate)return;
    event.preventDefault();
    if(exit)return;
    const href=link.href;
    exit=document.body.animate([{opacity:1},{opacity:.2}],{duration:155,easing:'ease-in',fill:'forwards',id:'dots-external-exit'});
    const departing=exit;
    const leave=()=>{if(exit===departing)location.assign(href);};
    const safety=setTimeout(leave,185);
    exit.finished.then(()=>{clearTimeout(safety);leave();},()=>{});
  });
  window.addEventListener('pageshow', event => {
    if(event?.persisted){exit?.cancel();exit=undefined;}
    cancelSweep();
    if(!navigating) {delete root.dataset.dotsNavigating;delete root.dataset.authForward;}
    if (!temporaryMotion) motion=readMotion();
    syncMotion();
    if (!temporary) saved = read(); apply();
  });
  window.addEventListener('storage', event => {
    if(event.key===motionKey||event.key===null){
      motion=readMotion();temporaryMotion=false;
      if(!motion&&sweep){cancelSweep();apply();}
      syncMotion();
    }
    if (event.key === key || event.key === null) {
      cancelSweep();
      saved = read();
      temporary = false;
      apply();
    }
  });
})();

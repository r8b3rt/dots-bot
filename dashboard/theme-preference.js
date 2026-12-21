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
  let navigating;
  function navigation(event) {
    if (!event.viewTransition) return;
    if(!motion){event.viewTransition.skipTransition();return;}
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
    transition.finished.then(finish,finish);
  }
  window.addEventListener('pageswap',navigation);
  window.addEventListener('pagereveal',navigation);
  window.addEventListener('pageshow', () => {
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

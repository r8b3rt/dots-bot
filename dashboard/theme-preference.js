(() => {
  'use strict';
  const key = 'dots-color-theme';
  const choices = ['auto', 'light', 'dark'];
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const normalize = value => choices.includes(value) ? value : 'auto';
  const read = () => {
    try { return normalize(localStorage.getItem(key)); } catch { return 'auto'; }
  };
  let saved = read();
  let temporary = false;
  const sync = () => {
    for (const control of document.querySelectorAll('[data-dots-theme]')) {
      if (control.type === 'radio') control.checked = control.value === saved;
      else control.value = saved;
    }
  };
  function apply() {
    root.dataset.theme = saved;
    sync();
    window.dispatchEvent(new Event('dots-theme-change'));
  }
  function set(value) {
    saved = normalize(value);
    try { localStorage.setItem(key, saved); temporary = false; } catch { temporary = true; }
    apply();
  }
  window.DotsTheme = Object.freeze({ cycle: () => set(choices[(choices.indexOf(saved) + 1) % choices.length]) });
  root.dataset.theme = saved;
  document.addEventListener('DOMContentLoaded', sync, { once: true });
  document.addEventListener('change', event => {
    const control = event.target;
    if (control.matches('[data-dots-theme]') && (control.type !== 'radio' || control.checked)) set(control.value);
  });
  system.addEventListener('change', () => { if (saved === 'auto') apply(); });
  window.addEventListener('pageshow', () => { if (!temporary) saved = read(); apply(); });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      saved = read();
      temporary = false;
      apply();
    }
  });
})();

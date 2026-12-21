(() => {
  'use strict';
  const page = document.querySelector('.ink-backdrop');
  const field = document.querySelector('.menu-art, #viewport, .board-shell');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  let frame = 0, settle = 0, point = null;
  const isOff = () => reduced.matches || root.dataset.motion === 'off';
  const clamp = value => Math.max(-1, Math.min(1, value));
  const set = (surface, x, y, bloom) => {
    if (!surface) return;
    surface.style.setProperty('--ink-x', x.toFixed(1) + 'px');
    surface.style.setProperty('--ink-y', y.toFixed(1) + 'px');
    surface.style.setProperty('--ink-bloom', String(bloom));
  };
  const clear = () => {
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    frame = settle = 0;
    point = null;
    set(page, 0, 0, 1);
    set(field, 0, 0, 1);
  };
  function render() {
    frame = 0;
    if (!point || isOff()) return;
    const { x, y } = point;
    const fx = clamp((x / Math.max(1, innerWidth) - .5) * 2);
    const fy = clamp((y / Math.max(1, innerHeight) - .5) * 2);
    const box = field?.getBoundingClientRect();
    const inField = box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    // Keep the outside paint subdued when attention moves onto the small board.
    set(page, fx * (inField ? 38 : 142), fy * (inField ? 24 : 96), inField ? 1 : 1.16);
    if (inField) {
      set(field, ((x - box.left) / box.width - .5) * Math.min(190, box.width * .42),
        ((y - box.top) / box.height - .5) * Math.min(152, box.height * .4), 1.24);
    } else set(field, 0, 0, 1);
    clearTimeout(settle);
    settle = setTimeout(() => {
      page?.style.setProperty('--ink-bloom', '1');
      field?.style.setProperty('--ink-bloom', '1');
    }, 380);
  }
  window.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || isOff()) return;
    point = { x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(render);
  }, { passive: true });
  window.addEventListener('pointerout', event => { if (!event.relatedTarget) clear(); }, { passive: true });
  window.addEventListener('blur', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  reduced.addEventListener('change', clear);
  new MutationObserver(() => { if (isOff()) clear(); }).observe(root, { attributes: true, attributeFilter: ['data-motion'] });
})();

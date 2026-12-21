(() => {
  'use strict';
  const page = document.querySelector('.ink-backdrop > .ink-drift');
  const field = document.querySelector('.menu-art, #viewport, .board-shell');
  const surface = field?.querySelector('.ink-drift');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  let frame = 0, settle = 0, point = null, bounds = null;
  const invalidate = () => { bounds = null; };
  const updateStyle = (node, key, value) => {
    if (node && node.style[key] !== value) node.style[key] = value;
  };
  const isOff = () => reduced.matches || root.dataset.motion === 'off';
  const clamp = value => Math.max(-1, Math.min(1, value));
  const set = (surface, x, y, bloom) => {
    updateStyle(surface, 'translate', x.toFixed(1) + 'px ' + y.toFixed(1) + 'px');
    updateStyle(surface, 'scale', String(bloom));
  };
  const clear = () => {
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    frame = settle = 0;
    point = null;
    set(page, 0, 0, 1);
    set(surface, 0, 0, 1);
  };
  function render() {
    frame = 0;
    if (!point || isOff()) return;
    const { x, y } = point;
    const fx = clamp((x / Math.max(1, innerWidth) - .5) * 2);
    const fy = clamp((y / Math.max(1, innerHeight) - .5) * 2);
    const box = bounds ??= field?.getBoundingClientRect();
    const inField = box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    // Keep the outside paint subdued when attention moves onto the small board.
    set(page, fx * (inField ? 38 : 142), fy * (inField ? 24 : 96), inField ? 1 : 1.16);
    if (inField) {
      set(surface, ((x - box.left) / box.width - .5) * Math.min(190, box.width * .42),
        ((y - box.top) / box.height - .5) * Math.min(152, box.height * .4), 1.24);
    } else set(surface, 0, 0, 1);
    clearTimeout(settle);
    settle = setTimeout(() => {
      updateStyle(page, 'scale', '1');
      updateStyle(surface, 'scale', '1');
    }, 380);
  }
  window.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || isOff()) return;
    point = { x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(render);
  }, { passive: true });
  window.addEventListener('pointerout', event => { if (!event.relatedTarget) clear(); }, { passive: true });
  window.addEventListener('blur', clear);
  window.addEventListener('resize', invalidate, { passive: true });
  window.addEventListener('scroll', invalidate, { passive: true, capture: true });
  if (field) {
    field.addEventListener('pointerenter', invalidate, { passive: true });
    new ResizeObserver(invalidate).observe(field);
    new IntersectionObserver(([entry]) => { surface.toggleAttribute('data-offscreen', !entry.isIntersecting); invalidate(); }).observe(field);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  reduced.addEventListener('change', clear);
  new MutationObserver(() => { if (isOff()) clear(); }).observe(root, { attributes: true, attributeFilter: ['data-motion'] });
})();

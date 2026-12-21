import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../dashboard/theme-preference.js', import.meta.url), 'utf8');

function page(storage, unavailable = false) {
  const events = {};
  const root = { dataset: {} };
  const selects = [{ value: '' }, { value: '' }];
  const radios = ['auto', 'light', 'dark'].map(value => ({ value, type: 'radio', matches: () => true }));
  let changes = 0;
  const on = (name, callback) => { events[name] = callback; };
  const storageApi = {
    getItem(key) { if (unavailable) throw Error('blocked'); return storage.get(key); },
    setItem(key, value) { if (unavailable) throw Error('blocked'); storage.set(key, value); },
  };
  const window = { addEventListener: on, dispatchEvent(event) { assert.equal(event.type, 'dots-theme-change'); changes++; } };
  runInNewContext(source, {
    Event, window, localStorage: storageApi,
    matchMedia: () => ({ addEventListener(_name, fn) { on('system', fn); } }),
    document: { documentElement: root, addEventListener: on, querySelectorAll: () => [...selects, ...radios] },
  });
  return {
    selects, radios, root, events, window,
    changes: () => changes,
    select(value) { events.change({ target: { matches: () => true, value } }); },
  };
}

test('цветовая тема читается до отрисовки и сохраняется между экранами', () => {
  const storage = new Map();
  const menu = page(storage);
  assert.equal(menu.root.dataset.theme, 'auto');
  menu.events.DOMContentLoaded();
  assert.deepEqual(menu.radios.map(radio => radio.checked), [true, false, false]);
  menu.radios[2].checked = true;
  menu.events.change({ target: menu.radios[2] });
  assert.deepEqual(menu.radios.map(radio => radio.checked), [false, false, true]);
  assert.deepEqual(menu.selects.map(select => select.value), ['dark', 'dark']);
  const player = page(storage);
  assert.equal(player.root.dataset.theme, 'dark');
  player.events.DOMContentLoaded();
  assert.equal(player.selects[0].value, 'dark');
  player.window.DotsTheme.cycle();
  assert.equal(player.root.dataset.theme, 'auto');
  menu.events.pageshow();
  assert.equal(menu.root.dataset.theme, 'auto');
  const before = menu.changes();
  menu.events.system();
  assert.equal(menu.changes(), before + 1);
  menu.select('light');
  player.events.storage({ key: 'dots-color-theme' });
  assert.equal(player.root.dataset.theme, 'light');
  player.select('invalid');
  assert.equal(player.root.dataset.theme, 'auto');
});

test('без доступа к хранилищу тема работает до ухода со страницы', () => {
  const menu = page(new Map(), true);
  assert.equal(menu.root.dataset.theme, 'auto');
  menu.select('light');
  menu.events.pageshow();
  assert.equal(menu.root.dataset.theme, 'light');
});

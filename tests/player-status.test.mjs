import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

test('only server matches track the arena availability', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      addEventListener(event, callback) { this[event] = callback; },
      option: {},
      querySelector() { return this.option; },
    });
    return elements.get(id);
  };
  const doc = {
    hidden: false,
    body: { hasAttribute: () => true },
    defaultView: { location: { origin: 'https://d03.projectset.ru' } },
    getElementById: element,
    addEventListener(event, callback) { this[event] = callback; },
  };
  let refresh, calls = 0;
  let reply = { status: 200, ok: true, json: async () => ({ status: 'ok' }) };
  const app = runInNewContext(script + '\n({ bindProjectBotStatus, syncSettings });', {
    document: doc, matchMedia: () => ({}), AbortSignal,
    setInterval(callback, ms) { assert.equal(ms, 30000); refresh = callback; },
    async fetch(url, options) {
      calls++;
      assert.equal(url, 'https://d03.projectset.ru/v1/health?player=1');
      assert.equal(options.cache, 'no-store');
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  const label = () => element('redServer').option.textContent;
  element('mode').value = 'project';
  app.bindProjectBotStatus();
  await refresh();
  assert.equal(calls, 0);
  app.syncSettings();
  assert.equal(element('projectBotHelp').hidden, false);
  assert.equal(element('duelFields').hidden, true);

  element('mode').value = 'duel';
  element('redServer').value = 'project';
  element('blueServer').value = 'custom';
  app.syncSettings();
  assert.equal(element('duelFields').hidden, false);
  assert.equal(element('redAddress').disabled, true);
  assert.equal(element('blueAddress').disabled, false);
  await element('mode').change();
  assert.equal(label(), 'Наш сервер · работает');

  reply = { status: 503, ok: false, json: async () => ({ error: { code: 'bot_disabled' } }) };
  await refresh();
  assert.equal(label(), 'Наш сервер · выключен');
  reply = new TypeError('network down');
  await refresh();
  assert.equal(label(), 'Наш сервер · недоступен');
  doc.hidden = true;
  await refresh();
  assert.equal(calls, 3);
});

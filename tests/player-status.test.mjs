import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

test('the project mode option tracks availability without a manual check', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { addEventListener() {} });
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
  const ok = { status: 200, ok: true, json: async () => ({ status: 'ok' }) };
  let reply = ok;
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
  const label = () => element('projectBotOption').textContent;
  app.bindProjectBotStatus();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(label(), 'Против нашего бота · работает');
  element('mode').value = 'project';
  app.syncSettings();
  assert.equal(element('health').hidden, true);
  assert.equal(element('projectBotHelp').hidden, false);

  reply = { status: 503, ok: false, json: async () => ({ error: { code: 'bot_disabled' } }) };
  await refresh();
  assert.equal(label(), 'Против нашего бота · выключен');
  reply = new TypeError('network down');
  await refresh();
  assert.equal(label(), 'Против нашего бота · недоступен');

  doc.hidden = true;
  await refresh();
  assert.equal(calls, 3);
  doc.hidden = false;
  reply = ok;
  await doc.visibilitychange();
  assert.equal(label(), 'Против нашего бота · работает');
  element('mode').value = 'http';
  app.syncSettings();
  assert.equal(element('health').hidden, false);
});

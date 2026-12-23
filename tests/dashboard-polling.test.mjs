
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const html = readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8');
const refresh = html.slice(html.indexOf('    async function refreshGames('), html.indexOf('    function scoreBar('));
test('idle polling does not reinsert the initial empty-history skeleton or redraw the empty board', async () => {
  let request, emptyRenders = 0, skeletonShows = 0, hidden = true;
  const elements = new Map();
  elements.set('games-loading', { get hidden() { return hidden; }, set hidden(value) { if (!value) skeletonShows++; hidden = value; } });
  const byId = id => { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); };
  const ctx = { byId, AbortController, fetchJson: () => new Promise(resolve => { request = resolve; }),
    refreshRecent: async () => {}, filteredGames: () => [], selectAvailable: () => {}, renderGames: () => {},
    notice: () => {}, renderGame() { emptyRenders++; ctx.markRendered(); } };
  runInNewContext('let games=[], game=null, selected=null, gamesRequest, gamesInitialRequestStarted=false, emptyGameRendered=false; ' + refresh +
    '\nthis.refreshGames=refreshGames; this.markRendered=()=>{emptyGameRendered=true;};',ctx);
  const initial = ctx.refreshGames();
  assert.equal(hidden, false);
  request([]); await initial;
  assert.equal(hidden, true);
  assert.equal(emptyRenders, 1);
  for (let i=0;i<4;i++) {
    const poll=ctx.refreshGames();
    assert.equal(hidden,true,'already loaded empty history must stay visually stable');
    request([]); await poll;
  }
  assert.equal(skeletonShows,1);
  assert.equal(emptyRenders,1);
});
test('shared styles preserve document width during background data updates', () => {
  const css = readFileSync(new URL('../dashboard/theme.css', import.meta.url), 'utf8');
  assert.match(css, /html:has\(body:not\(\.menu-page\)\)\s*\{\s*scrollbar-gutter:\s*stable/);
});

test('bot status distinguishes enabled, disabled and unreachable without relying on color', () => {
  const block = html.slice(html.indexOf('    function setHealth('), html.indexOf('    async function fetchJson('));
  const indicator = { dataset: { state: 'pending' }, textContent: '' };
  const ctx = { byId: () => indicator, setText: (id, value) => { indicator.textContent = value; } };
  runInNewContext(block + '\nthis.setHealth=setHealth;', ctx);
  ctx.setHealth(true, true);
  assert.equal(indicator.dataset.state, 'ok');
  assert.equal(indicator.textContent, 'Бот на связи');
  ctx.setHealth(false, false);
  assert.equal(indicator.dataset.state, 'off');
  assert.equal(indicator.textContent, 'Бот выключен');
  ctx.setHealth(false, true);
  assert.equal(indicator.dataset.state, 'error');
  assert.equal(indicator.textContent, 'Нет связи с ботом');
  assert.match(html, /id="health"[^>]+role="status"/);
  assert.match(html, /class="bot-control"[\s\S]*?id="toggle-bot"/);
});

test('team links copy on ordinary activation, preserve native new-tab gestures and update status in place', async () => {
  const block = html.slice(html.indexOf("    const teamMenu = byId('team-menu');"), html.indexOf("    for (const menu of [teamMenu, byId('arena-menu')])"));
  const events = new Map(), copied = [], notices = [];
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = new Set(); }
    append(...items) { for (const item of items) { item.parentElement = this; this.children.push(item); } }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    matches(selector) {
      return selector === 'li' ? this.tag === 'li' : selector === 'a.team-address' ? this.tag === 'a' && this.className === 'team-address'
        : selector.startsWith('.') && (this.className || '').split(' ').includes(selector.slice(1));
    }
    querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
    toggleAttribute(name, state) { state ? this.attributes.add(name) : this.attributes.delete(name); }
    addEventListener(type, fn) { events.set(type, fn); }
  }
  const list = new Element('ul'), menu = new Element('details');
  menu.open = true;
  menu.querySelector = () => ({ focus() {} });
  const doc = { hidden: false, createElement: tag => new Element(tag), addEventListener() {} };
  const address = 'https://d03.projectset.ru';
  let teams = [{ name: 'Team', address, online: true }];
  const context = { byId: id => id === 'team-menu' ? menu : list,
    document: doc, fetchJson: async () => teams, setInterval() {}, clearInterval() {},
    navigator: { clipboard: { writeText: async value => copied.push(value) } },
    notice: (...args) => notices.push(args) };
  runInNewContext('let botEnabled = true;\n' + block + '\nthis.refresh=refreshTeamAddresses; this.disable=()=>{botEnabled=false;};', context);
  await context.refresh();
  const link = list.querySelector('.team-address'), status = link.querySelector('.team-status');
  assert.equal(link.tag, 'a');
  assert.equal(link.href, address);
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(status.textContent, 'На связи');
  context.disable();
  await context.refresh();
  assert.equal(list.querySelector('.team-address'), link);
  assert.equal(status.textContent, 'Бот выключен');
  assert.ok(status.attributes.has('data-bot-disabled'));
  const click = events.get('click');
  let prevented = 0;
  const event = { target: link.querySelector('.team-name'), button: 0, preventDefault() { prevented++; } };
  await click({ ...event, button: 1 });
  await click({ ...event, ctrlKey: true });
  assert.equal(prevented, 0);
  assert.equal(copied.length, 0);
  assert.equal(menu.open, true);
  await click(event);
  assert.equal(prevented, 1);
  assert.deepEqual(copied, [address]);
  assert.equal(menu.open, false);
  assert.equal(notices.at(-1)[1], 'Адрес скопирован.');
  menu.open = true;
  teams = [];
  await context.refresh();
  assert.equal(list.children.length, 0);
});

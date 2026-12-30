const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const now = Date.now();
const id = '1234567890123456789';
const row = { id, handle: 'alice', views: 60, spread: 0, createdAt: now - 3_600_000 };
const sample = { detected: 'Alice', posts: [row] };
const ext = 'chrome-extension://test/';
const page = { id: 'test', url: ext + 'report.html', tab: { id: 20 } };
const content = { id: 'test', url: 'https://x.com/home', tab: { id: 1 }, frameId: 0 };

// Run the actual worker with isolated, asynchronous MV3 events and storage copies.
function worker(viewPulse) {
  const db = { viewPulse };
  const tabs = new Map();
  const reloads = [];
  const alarms = new Map();
  let clock = now;
  function event() {
    return { addListener(fn) { this.fire = fn; } };
  }
  const chrome = {
    runtime: { id: 'test', getURL: name => ext + name, onMessage: event(), onInstalled: event(), onStartup: event() },
    storage: { local: {
      get: async () => structuredClone(db),
      set: async data => Object.assign(db, structuredClone(data))
    } },
    action: { setBadgeText() {}, setTitle() {}, setBadgeBackgroundColor() {} },
    tabs: {
      onRemoved: event(),
      query: async query => [...tabs.values()].filter(tab => query.active ? tab.active : tab.pinned),
      get: async id => tabs.get(id),
      create: async options => {
        const tab = { ...options, id: tabs.size + 1 };
        tabs.set(tab.id, tab);
        return tab;
      },
      reload: async id => reloads.push(id),
      sendMessage: async () => send('samples', sample, content)
    },
    alarms: {
      onAlarm: event(),
      get: async key => alarms.get(key),
      create: async (key, alarm) => alarms.set(key, alarm),
      clear: async key => alarms.delete(key)
    }
  };
  const run = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8'), context);
  const context = vm.createContext({ chrome, URL, console, importScripts: run, Date: class extends Date {
    static now() { return clock; }
  } });
  run('background.js');
  function send(name, args = {}, sender = page) {
    return new Promise(resolve => {
      const kept = chrome.runtime.onMessage.fire({ type: 'pulse:' + name, ...args }, sender, response => resolve(structuredClone(response)));
      if (!kept) resolve(null);
    });
  }
  const settings = settings => send('settings', { settings });
  const tick = minutes => {
    clock += minutes * 60_000;
    for (const name of alarms.keys()) chrome.alarms.onAlarm.fire({ name });
    return send('dashboard');
  };
  return { send, settings, tick, db, chrome, tabs, reloads, alarms };
}

test('no account detection, samples, scanning or monitoring while analytics is off', async () => {
  const { send, settings, db, tabs, alarms } = worker();
  await settings({ analytics: false });
  assert.equal((await send('samples', sample, content)).accepted, 0);
  assert.equal(db.viewPulse.detected, '');
  assert.deepEqual(db.viewPulse.posts, {});
  assert.equal((await settings({ analytics: 'false' })).ok, false);
  await settings({ handle: '@Alice' });
  assert.equal((await send('start')).ok, false);
  assert.equal((await send('scan-active')).ok, false);
  assert.equal(tabs.size + alarms.size, 0);
  assert.equal(await send('settings', { settings: { analytics: true } }, content), null);
  assert.equal(await send('export', {}, content), null);
});

test('migrate old posts without re-repairing v2 history or resuming a monitor', async () => {
  const samples = [{ t: now - 2000, views: 1, spread: 0 }, { t: now, views: 9000, spread: 0 }];
  for (const version of [1, 2]) {
    const { send, db } = worker({
      version, detected: 'alice', posts: { [id]: { ...row, samples } },
      settings: { interval: 5, breakout: 300 }, monitor: { handle: 'alice', tabId: 8 }
    });
    const data = await send('dashboard');
    assert.equal(data.posts[0].samples.length, version);
    assert.equal(data.settings.interval, 5);
    assert.equal(data.settings.analytics, true);
    assert.equal(data.settings.showViews, true);
    assert.equal(db.viewPulse.monitor, null);
  }
});

test('partial settings, account filter, untrusted input, and engagement-only updates', async () => {
  const { send, settings, db } = worker();
  await Promise.all([settings({ analytics: true, showViews: false }), settings({ showEngagement: true })]);
  assert.equal((await settings({ handle: 'bad name' })).ok, false);
  assert.equal((await send('samples', sample, { ...content, frameId: 1 })).ok, false);
  assert.equal((await send('samples', sample, { ...content, url: 'https://x.com.example/' })).ok, false);
  const results = await send('samples', {
    detected: 'alice', posts: [
      null, { ...row, handle: 'other' }, { ...row, views: -1 }, { ...row, id: '__proto__' },
      { ...row, engagement: { likes: 12, replies: 1, quotes: -3, junk: 4 } }
    ]
  }, content);
  assert.equal(results.accepted, 1);
  const update = { posts: [{ ...row, engagement: { likes: 0 } }] };
  assert.equal((await send('samples', update, content)).accepted, 1);
  assert.equal((await send('samples', update, content)).accepted, 0);
  assert.deepEqual(db.viewPulse.posts[id].engagement, { likes: 0, replies: 1 });
  assert.equal(db.viewPulse.posts[id].samples.length, 1);
  assert.equal(db.viewPulse.settings.showViews, false);
  assert.equal(db.viewPulse.settings.showEngagement, true);
});

test('monitor honors interval, navigation, opt-out and startup tab ID changes', async () => {
  const { send, settings, chrome, tick, tabs, reloads, alarms } = worker();
  await settings({ analytics: true, handle: 'alice' });
  assert.equal((await send('start')).ok, true);
  const tab = tabs.get(1);
  assert.equal(tab.active, false);
  await tick(1);
  assert.deepEqual(reloads, []);
  await tick(1);
  assert.deepEqual(reloads, [1]);
  tabs.delete(1);
  tabs.set(8, { ...tab, id: 8 });
  chrome.runtime.onStartup.fire();
  assert.equal((await tick(2)).monitor.tabId, 8);
  tabs.get(8).url = 'https://x.com/alice';
  assert.equal((await tick(2)).monitor, null);
  assert.deepEqual(reloads, [1, 8]);
  await send('start');
  await settings({ analytics: false });
  assert.equal((await send('dashboard')).monitor, null);
  assert.equal(alarms.size, 0);
});

test('active scan can save within the message handler, export and clear span accounts', { timeout: 2000 }, async () => {
  const { send, settings, tabs } = worker();
  await settings({ analytics: true });
  tabs.set(1, { id: 1, active: true, url: 'https://x.com/home' });
  assert.equal((await send('scan-active')).accepted, 1);
  await send('samples', { detected: 'bob', posts: [{ ...row, handle: 'bob', id: '123456' }] }, content);
  const data = await send('dashboard');
  assert.equal(data.historyCount, 2);
  assert.equal(data.posts.length, 1);
  assert.equal(data.handle, 'bob');
  await settings({ analytics: false });
  assert.equal(Object.keys((await send('export')).data.posts).length, 2);
  assert.equal((await send('clear')).cleared, 2);
  assert.deepEqual((await send('export')).data.posts, {});
});

test('a storage failure is reported without losing history or blocking queued writes', async () => {
  const { send, settings, chrome, db } = worker();
  await settings({ analytics: true });
  await send('samples', sample, content);
  const save = chrome.storage.local.set;
  chrome.storage.local.set = async () => {
    chrome.storage.local.set = save;
    throw new Error('Storage quota exceeded');
  };
  const [failed, saved] = await Promise.all([
    send('clear'),
    send('samples', { posts: [{ ...row, id: '456789' }] }, content)
  ]);
  assert.deepEqual(failed, { ok: false, error: 'Storage quota exceeded' });
  assert.equal(saved.accepted, 1);
  assert.equal(Object.keys(db.viewPulse.posts).length, 2);
});

test('new samples bound history to 150 posts over 14 days, and opt-out stops pending collection', async () => {
  const { send, settings, db, tick } = worker();
  await settings({ analytics: true });
  for (let i = 0; i < 2; i++) {
    const posts = Array.from({ length: 80 }, (_, j) => ({ ...row, id: String(100000 + 80 * i + j) }));
    assert.equal((await send('samples', { detected: 'alice', posts }, content)).accepted, 80);
    await tick(1);
  }
  assert.equal(Object.keys(db.viewPulse.posts).length, 150);
  await tick(14 * 24 * 60);
  await send('samples', sample, content);
  const [, result] = await Promise.all([
    settings({ analytics: false }),
    send('samples', { detected: 'bob', posts: [{ ...row, handle: 'bob', id: '456789' }] }, content)
  ]);
  assert.equal(result.accepted, 0);
  assert.equal(db.viewPulse.detected, 'alice');
  assert.deepEqual(Object.keys(db.viewPulse.posts), [id]);
});

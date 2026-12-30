import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const DIR = new URL('../extension/', import.meta.url);
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

// A profile holds what outlives a service worker: storage, alarms and tabs.
const profile = saved => ({ store: saved ? { viewPulse: clone(saved) } : {}, alarms: {}, log: [], errors: [] });
function worker(p) {
  const on = {};
  const event = name => ({ addListener: f => { on[name] = f; } });
  const chrome = {
    storage: { local: {
      get: async k => clone(k in p.store ? { [k]: p.store[k] } : {}),
      set: async v => { Object.assign(p.store, clone(v)); p.log.push('save'); }
    } },
    alarms: { get: async n => p.alarms[n], create: async (n, o) => { p.alarms[n] = o; },
      clear: async n => delete p.alarms[n], onAlarm: event('alarm') },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    tabs: { query: async () => [{ id: 7, url: 'https://x.com/home' }], get: async () => { throw Error('none'); },
      create: async () => { p.log.push('TAB CREATED'); return { id: 9 }; }, reload: async () => p.log.push('TAB RELOADED'), onRemoved: event('removed') },
    scripting: { executeScript: async o => { p.log.push('inject ' + o.files.at(-1)); }, insertCSS: async () => {} },
    runtime: { id: 'ext', getURL: s => 'chrome-extension://ext/' + s, onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') }
  };
  const ctx = vm.createContext({ chrome, URL, Intl, console: { ...console, error: e => p.errors.push(e) } });
  ctx.importScripts = f => vm.runInContext(fs.readFileSync(new URL(f, DIR), 'utf8'), ctx);
  ctx.importScripts('background.js');
  const settle = () => new Promise(r => setTimeout(r, 30));
  const message = (m, sender) => new Promise(r => on.message(m, { id: 'ext', ...sender }, r));
  return {
    installed: async () => { on.installed({}); await settle(); },
    startup: async () => { on.startup(); await settle(); },
    ui: (type, extra) => message({ type: 'pulse:' + type, ...extra }, { url: 'chrome-extension://ext/popup.html' }),
    sample: () => message({ type: 'pulse:samples', detected: 'tester', posts: [{ id: '1999999999999999999', handle: 'tester', views: 50, spread: 0, text: 'hi' }] },
      { url: 'https://x.com/home', frameId: 0, tab: { id: 7 } })
  };
}
const analytics = p => p.store.viewPulse.settings.analytics;
const version = p => p.store.viewPulse.version;
const alarmOn = p => 'view-pulse-refresh' in p.alarms;
const now = Date.now();
const post = (id, samples) => ({ id, handle: 'tester', createdAt: now - 5 * 3600e3, text: 'post', samples, engagement: { likes: 2 }, pending: null });
const good = [{ t: now - 3 * 3600e3, views: 100, spread: 0 }, { t: now - 2 * 3600e3, views: 200, spread: 0 }, { t: now - 3600e3, views: 300, spread: 0 }];
const old = (v, samples = good) => ({ ...(v && { version: v }), detected: 'tester', monitor: null, posts: { 12345678: post('12345678', samples) },
  settings: { handle: 'tester', interval: 5, breakout: 2000, showViews: true, analytics: false, showPace: false, showEngagement: true, showForecast: true, showInteractions: true } });

async function test(name, run) { await run(); console.log('PASS', name); }
function clean(p) {
  assert.deepEqual(p.errors, []);
  assert(!p.log.some(x => x.startsWith('TAB')), 'no tab opened or reloaded');
}

await test('fresh install: on, saved at v4, alarm set, settings saved before injection, samples accepted', async () => {
  const p = profile(), w = worker(p);
  await w.installed();
  assert.equal(analytics(p), true); assert.equal(version(p), 4); assert(alarmOn(p));
  assert(p.log.indexOf('save') < p.log.indexOf('inject timeline.js') && p.log.includes('inject content.js'));
  assert.equal((await w.sample()).accepted, 1);
  assert.equal(version(p), 4); clean(p);
});
await test('v3 stored false: on once, history and other settings kept', async () => {
  const p = profile(old(3)), before = old(3), w = worker(p);
  await w.installed();
  assert.deepEqual(p.store.viewPulse, { ...before, version: 4, settings: { ...before.settings, analytics: true } });
  assert(alarmOn(p)); assert(p.log.indexOf('save') < p.log.indexOf('inject timeline.js')); clean(p);
});
await test('v3 migrates on browser startup alone', async () => {
  const p = profile(old(3)); await worker(p).startup();
  assert.equal(analytics(p), true); assert.equal(version(p), 4); assert(alarmOn(p)); clean(p);
});
await test('switch-off sticks across restart, update and other writers; can be re-enabled', async () => {
  const p = profile(old(3)); let w = worker(p);
  await w.installed();
  assert((await w.ui('settings', { settings: { analytics: false } })).ok);
  assert.equal(analytics(p), false); assert.equal(version(p), 4); assert(!alarmOn(p));
  w = worker(p); await w.startup();
  w = worker(p); await w.installed();
  assert.equal((await w.sample()).accepted, 0);
  await w.ui('settings', { settings: { showViews: false } });
  await w.ui('pause'); await w.ui('clear');
  assert.equal((await worker(p).ui('dashboard')).settings.analytics, false);
  assert.equal(analytics(p), false); assert.equal(version(p), 4); assert(!alarmOn(p));
  await w.ui('settings', { settings: { analytics: true } });
  assert.equal(analytics(p), true); assert(alarmOn(p)); clean(p);
});
await test('v1 (no version): history cut at bad reading, empty post dropped, on', async () => {
  const saved = old(0, [good[0], good[1], { t: now - 1.5 * 3600e3, views: 900000, spread: 0 }, good[2]]);
  saved.posts['87654321'] = post('87654321', []);
  const p = profile(saved); await worker(p).installed();
  assert.deepEqual(Object.keys(p.store.viewPulse.posts), ['12345678']);
  assert.deepEqual(p.store.viewPulse.posts['12345678'].samples.map(s => s.views), [100, 200]);
  assert.equal(analytics(p), true); assert.equal(version(p), 4); clean(p);
});

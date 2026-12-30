importScripts('core.js');

const { DAY, MINUTE, DEFAULT_SETTINGS, addReading, handle, metrics, profileLink, repair, xUrl } = ViewPulse;
const DATA_VERSION = 4;
const KEY = 'viewPulse';
const ALARM = 'view-pulse-refresh';
const TAB_MARKER = '#view-pulse-monitor';
const X_TABS = ['https://x.com/*', 'https://twitter.com/*'];
const FLAGS = Object.keys(DEFAULT_SETTINGS).filter(key => typeof DEFAULT_SETTINGS[key] === 'boolean');
let queue = Promise.resolve();

function ordered(action) {
  const result = queue.then(action);
  // Messages report errors to the caller. Keep the queue available for later writes.
  queue = result.catch(() => {});
  return result;
}

async function state() {
  const saved = (await chrome.storage.local.get(KEY))[KEY];
  const settings = { ...DEFAULT_SETTINGS, ...saved?.settings };
  settings.handle = handle(settings.handle);
  for (const key of FLAGS) {
    if (typeof settings[key] !== 'boolean') settings[key] = DEFAULT_SETTINGS[key];
  }
  const data = { ...saved, detected: handle(saved?.detected), posts: saved?.posts || {}, monitor: saved?.monitor || null, settings };
  if ((data.version || 1) < 2) {
    // Earlier versions could store another post's view count, which then froze the post's history.
    for (const [id, post] of Object.entries(data.posts)) {
      const samples = repair(Array.isArray(post?.samples) ? post.samples : []);
      if (samples.length) data.posts[id] = { ...post, samples, pending: null };
      else delete data.posts[id];
    }
  }
  // Analytics became on by default in version 4. Turn it on once for older data, even if it was off.
  // Data saved at version 4 or later keeps the user's choice.
  if ((data.version || 1) < 4) {
    // Collecting while browsing is the new default. Timed tab reloads still need a click.
    if (saved?.settings?.analytics !== true) data.monitor = null;
    settings.analytics = true;
  }
  if (!settings.analytics || data.monitor?.handle !== account(data)) data.monitor = null;
  if ((data.version || 1) < DATA_VERSION || (saved?.monitor && !data.monitor)) {
    data.version = DATA_VERSION;
    await save(data);
  }
  return data;
}

function save(data) {
  return chrome.storage.local.set({ [KEY]: data });
}

function account(data) {
  return data.settings.handle || data.detected;
}

function currentPosts(data) {
  return Object.values(data.posts).filter(post => post.handle === account(data))
    .map(post => data.native?.[post.id] ? { ...post, native: data.native[post.id] } : post);
}

async function updateBadge(data) {
  const now = Date.now();
  const count = data.settings.analytics
    ? currentPosts(data).filter(post => ViewPulse.isSurging(post, now, data.settings)).length : 0;
  await chrome.action.setBadgeBackgroundColor({ color: '#6FFFD3' });
  if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: '#0B0C10' });
  await chrome.action.setBadgeText({ text: count ? String(count) : '' });
  await chrome.action.setTitle({ title: count ? `Parallax for X · ${count} ${count === 1 ? 'post' : 'posts'} surging` : 'Parallax for X' });
}

function cleanEngagement(value) {
  if (!value || typeof value !== 'object') return null;
  const clean = {};
  for (const key of ['replies', 'reposts', 'quotes', 'likes', 'bookmarks']) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) clean[key] = value[key];
  }
  return Object.keys(clean).length ? clean : null;
}

async function addSamples(message, sender) {
  if (!sender.tab || sender.frameId !== 0 || !xUrl(sender.url)) throw new Error('Samples must come from an X tab.');
  const data = await state();
  if (!data.settings.analytics) return { accepted: 0 };
  const detected = handle(message.detected);
  const accountChanged = detected && detected !== data.detected;
  if (accountChanged) {
    data.detected = detected;
    if (data.monitor && data.monitor.handle !== account(data)) data.monitor = null;
  }

  const now = Date.now();
  let accepted = 0;
  for (const post of Array.isArray(message.posts) ? message.posts.slice(0, 80) : []) {
    if (!post?.handle || post.handle !== account(data) || typeof post.id !== 'string' || !/^\d{5,25}$/.test(post.id)) continue;
    if (!Number.isSafeInteger(post.views) || post.views < 0 || !Number.isFinite(post.spread) || post.spread < 0) continue;
    const previous = data.posts[post.id];
    if (previous && previous.handle !== post.handle) continue;
    const reading = addReading(previous?.samples || [], previous?.pending || null, { t: now, views: post.views, spread: post.spread });
    const { samples } = reading;
    const incoming = cleanEngagement(post.engagement);
    const changed = incoming && Object.keys(incoming).some(key => incoming[key] !== previous?.engagement?.[key]);
    const text = String(post.text || previous?.text || '').slice(0, 220);
    if (previous && !changed && text === previous.text && samples === previous.samples && reading.pending === (previous.pending || null)) continue;
    const createdAt = Number.isFinite(post.createdAt) && post.createdAt > 0 && post.createdAt <= now ? post.createdAt : previous?.createdAt || now;
    data.posts[post.id] = {
      id: post.id, handle: post.handle, createdAt, text, samples,
      engagement: incoming ? { ...previous?.engagement, ...incoming } : previous?.engagement || null,
      pending: reading.pending
    };
    accepted++;
  }
  if (accepted) {
    data.posts = Object.fromEntries(Object.entries(data.posts)
      .filter(([, post]) => post.samples.length && post.samples.at(-1).t >= now - 14 * DAY)
      .sort(([, a], [, b]) => b.samples.at(-1).t - a.samples.at(-1).t)
      .slice(0, 150));
  }
  if (accountChanged || accepted) {
    await save(data);
    await updateBadge(data);
  }
  return { accepted };
}

// Keeps the series X's analytics page loaded, apart from Parallax's own readings.
async function addNative(message, sender) {
  if (!sender.tab || sender.frameId !== 0 || !xUrl(sender.url)) throw new Error('Analytics must come from an X tab.');
  const data = await state();
  if (!data.settings.analytics || typeof message.id !== 'string' || !/^\d{5,25}$/.test(message.id)) return { accepted: 0 };
  const now = Date.now();
  const { id, kind } = message;
  let points = ViewPulse.cleanNative(kind, message.points, now);
  if (!points) return { accepted: 0 };
  const saved = data.native?.[id] || {};
  if (kind === 'hourly') {
    // The first and latest 48 hours arrive separately. A repeat of an hour replaces the older count.
    points = [...new Map([...(saved.hourly?.points || []), ...points])].sort((a, b) => a[0] - b[0]).slice(-400);
  }
  data.native = Object.fromEntries(Object.entries({ ...data.native, [id]: { ...saved, [kind]: { at: now, points }, at: now } })
    .filter(([, item]) => item.at >= now - 14 * DAY)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, 60));
  await save(data);
  await updateBadge(data);
  return { accepted: 1 };
}

function monitorUrl(name) {
  return `https://x.com/${name}${TAB_MARKER}`;
}

function onMonitorProfile(tab, name) {
  const url = xUrl(tab?.pendingUrl || tab?.url);
  return tab?.pinned && url?.hash === TAB_MARKER && profileLink(url) === name;
}

function requireAnalytics(data) {
  if (!data.settings.analytics) throw new Error('Enable analytics first.');
}

async function monitorTab(data, requested = false) {
  const monitor = data.monitor;
  if (monitor) {
    const tab = await chrome.tabs.get(monitor.tabId).catch(() => null);
    if (onMonitorProfile(tab, monitor.handle)) return tab;
    data.monitor = null;
    await save(data);
  }
  if (requested) throw new Error('The monitoring tab is unavailable. Start monitoring again.');
  return null;
}

async function start() {
  const data = await state();
  requireAnalytics(data);
  const name = account(data);
  if (!name) throw new Error('Open X while signed in or enter your @handle in Settings.');
  const url = monitorUrl(name);
  await syncAlarm(data);
  const existing = (await chrome.tabs.query({ pinned: true, url: X_TABS })).find(tab => onMonitorProfile(tab, name));
  const tab = existing || await chrome.tabs.create({ url, pinned: true, active: false });
  data.monitor = { tabId: tab.id, handle: name, lastRefresh: Date.now() };
  await save(data);
  if (existing && existing.status !== 'loading') await chrome.tabs.reload(tab.id);
  return {};
}

async function refresh(data, requested = false) {
  const tab = await monitorTab(data, requested);
  if (!tab) return;
  const { tabId, lastRefresh } = data.monitor;
  const now = Date.now();
  const wait = requested ? 15_000 : data.settings.interval * MINUTE - 2000;
  if (tab.status === 'loading' || (now >= lastRefresh && now - lastRefresh < wait)) return;
  await chrome.tabs.reload(tabId);
  data.monitor.lastRefresh = now;
  await save(data);
}

async function scanTab(tab) {
  if (!tab?.id || !xUrl(tab.url)) throw new Error('Open your X profile or a post in the active tab.');
  const scan = () => chrome.tabs.sendMessage(tab.id, { type: 'pulse:scan' });
  let result;
  try {
    result = await scan();
  } catch {
    await installContent(tab.id);
    result = await scan();
  }
  if (!result?.ok) throw new Error(result?.error || 'X is still loading. Try again in a moment.');
  return result;
}

async function installContent(tabId) {
  const target = { tabId };
  await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['timeline.js'] });
  await chrome.scripting.insertCSS({ target, files: ['inline.css'] });
  await chrome.scripting.executeScript({ target, files: ['core.js', 'content.js'] });
}

async function injectOpenTabs() {
  const tabs = await chrome.tabs.query({ url: X_TABS });
  await Promise.allSettled(tabs.filter(tab => !tab.discarded).map(tab => installContent(tab.id)));
}

async function saveSettings(values) {
  const data = await state();
  const oldAccount = account(data);
  const next = { ...data.settings, ...values };
  const name = handle(next.handle);
  if (typeof next.handle !== 'string' || (next.handle.trim() && !name)) throw new Error('Enter a valid X handle.');
  const interval = Number(next.interval);
  const breakout = Number(next.breakout);
  if (![2, 5, 10].includes(interval)) throw new Error('Choose a 2, 5 or 10 minute refresh interval.');
  if (!Number.isInteger(breakout) || breakout < 100 || breakout > 100_000_000) {
    throw new Error('Enter a breakout threshold between 100 and 100,000,000 views per hour.');
  }
  data.settings = { handle: name, interval, breakout };
  for (const key of FLAGS) {
    if (typeof next[key] !== 'boolean') throw new Error('Invalid setting.');
    data.settings[key] = next[key];
  }
  if (!data.settings.analytics || oldAccount !== account(data)) data.monitor = null;
  await save(data);
  await syncAlarm(data);
  await updateBadge(data);
  return { settings: data.settings };
}

async function syncAlarm(data) {
  if (!data.settings.analytics) return chrome.alarms.clear(ALARM);
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(() => {
  ordered(async () => {
    const data = await state();
    await syncAlarm(data);
    await updateBadge(data);
  }).catch(console.error)
    // Save migrated settings first, so scripts added to open X tabs read them straight away.
    .then(injectOpenTabs).catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  ordered(async () => {
    const data = await state();
    if (data.monitor) {
      const tabs = await chrome.tabs.query({ pinned: true, url: X_TABS });
      const restored = tabs.find(tab => onMonitorProfile(tab, data.monitor.handle));
      data.monitor = restored ? { ...data.monitor, tabId: restored.id } : null;
      await save(data);
    }
    await syncAlarm(data);
    await updateBadge(data);
  }).catch(console.error);
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== ALARM) return;
  ordered(async () => {
    const data = await state();
    if (!data.settings.analytics) return syncAlarm(data);
    try {
      await refresh(data);
    } finally {
      await updateBadge(data);
    }
  }).catch(console.error);
});

chrome.tabs.onRemoved.addListener((tabId, details) => {
  if (details.isWindowClosing) return;
  ordered(async () => {
    const data = await state();
    if (data.monitor?.tabId !== tabId) return;
    data.monitor = null;
    await save(data);
  }).catch(console.error);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !message?.type) return;
  // Only the extension's own pages may read history or change preferences.
  if (!['pulse:samples', 'pulse:native'].includes(message.type) && !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  const task = (() => {
    switch (message.type) {
      case 'pulse:samples': return ordered(() => addSamples(message, sender));
      case 'pulse:native': return ordered(() => addNative(message, sender));
      case 'pulse:dashboard': return ordered(async () => {
        const data = await state();
        if (data.monitor) await monitorTab(data);
        const now = Date.now();
        // The popup builds just the selected chart locally. Never serialize every derived series.
        const posts = message.compact && !data.settings.analytics ? [] : currentPosts(data).map(post => {
          const { series, ...summary } = metrics(post, now, data.settings);
          return { ...post, ...summary };
        });
        const historyCount = Object.keys(data.posts).length;
        return { handle: account(data), detected: data.detected, monitor: data.monitor, settings: data.settings, posts, now, historyCount };
      });
      case 'pulse:clear': return ordered(async () => {
        const data = await state();
        const cleared = Object.keys(data.posts).length;
        data.posts = {};
        data.native = {};
        data.monitor = null;
        await save(data);
        await updateBadge(data);
        return { cleared };
      });
      case 'pulse:export': return ordered(async () => {
        const { version, settings, posts, native = {} } = await state();
        return { data: { version, exportedAt: new Date().toISOString(), settings, posts, native } };
      });
      case 'pulse:start': return ordered(start);
      case 'pulse:pause': return ordered(async () => {
        const data = await state();
        data.monitor = null;
        await save(data);
        return {};
      });
      case 'pulse:refresh': return ordered(async () => {
        const data = await state();
        await refresh(data, true);
        return {};
      });
      case 'pulse:open-monitor': return ordered(async () => {
        const tab = await monitorTab(await state(), true);
        await chrome.tabs.update(tab.id, { active: true });
        return {};
      });
      // Scanning waits for the content script to save its sample through this listener.
      case 'pulse:scan-active': return ordered(async () => {
        requireAnalytics(await state());
        return chrome.tabs.query({ active: true, currentWindow: true });
      }).then(([tab]) => scanTab(tab));
      case 'pulse:settings': return ordered(() => saveSettings(message.settings));
      default: return null;
    }
  })();
  if (!task) return;
  task.then(value => respond({ ...value, ok: true }), error => respond({ ok: false, error: error.message }));
  return true;
});

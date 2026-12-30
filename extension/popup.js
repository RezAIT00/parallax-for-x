'use strict';

const { MINUTE, HOUR, DAY, formatRate, formatCount, formatDuration } = ViewPulse;
const el = id => document.getElementById(id);
const form = el('settings');
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const compact = new Intl.NumberFormat(undefined, { notation:'compact', maximumFractionDigits:1 });
const titleOf = post => post.text || 'Post by @' + post.handle;
const live = post => post.pace && !post.stale;
const count = post => (post.last?.spread ? '≈' : '') + formatCount(post.last?.views);
const rate = measurement => measurement ? (measurement.rounded ? '≈' : '') + formatRate(measurement.rate) + '/hr' : '—';
const ago = timestamp => data.now - timestamp < MINUTE ? 'just now' : formatDuration(data.now - timestamp) + ' ago';
const text = (id, value) => { el(id).textContent = value; };
const show = (id, visible) => { el(id).hidden = !visible; };
let data, selectedId, chartState, noticeTimer;
let requestId = 0;
let busy = false;
let panel = 'overview';
let chartType = 'pace';

async function send(type, fields = {}) {
  const result = await chrome.runtime.sendMessage({ type: 'pulse:' + type, ...fields });
  if (!result?.ok) throw new Error(result?.error || 'Could not reach Parallax.');
  return result;
}

function notice(message, error = false) {
  clearTimeout(noticeTimer);
  text('message', message);
  show('message', message);
  el('message').classList.toggle('error', error);
  noticeTimer = setTimeout(() => show('message', false), error ? 6500 : 3000);
}

function failed(error) {
  notice(error.message, true);
}

async function load() {
  const id = ++requestId;
  const next = await send('dashboard', { compact: true });
  if (id !== requestId) return;
  data = next;
  render();
}

async function act(action) {
  if (busy) return;
  busy = true;
  show('message', false);
  updateControls();
  try {
    await action();
  } catch (error) {
    failed(error);
  } finally {
    busy = false;
    updateControls();
    await load().catch(failed);
  }
}

function updateControls() {
  const { monitor, handle, historyCount } = data;
  el('toggle-monitor').disabled = busy || !handle;
  el('sync').disabled = el('enable-analytics').disabled = el('show-views').disabled = busy;
  el('export').disabled = el('clear').disabled = busy || !historyCount;
  form.querySelector('[type=submit]').disabled = busy;
  text('history-count', historyCount + (historyCount === 1 ? ' post' : ' posts'));
  text('toggle-monitor', monitor ? 'Pause' : 'Start tracking');
  el('toggle-monitor').classList.toggle('pause', !!monitor);
  el('toggle-monitor').title = monitor ? 'Pause automatic refreshes' : 'Open a pinned X profile tab for automatic readings';
  el('sync').title = monitor ? 'Refresh tracking tab' : 'Scan active X tab';
  el('sync').setAttribute('aria-label', el('sync').title);
}

function render() {
  const { settings, handle, posts, monitor } = data;
  updateControls();
  if (!form.hidden) return;
  const enabled = settings.analytics;
  el('settings-toggle').disabled = false;
  show('home', !enabled);
  show('dashboard', enabled);
  show('report', enabled);
  show('sync', enabled);
  show('account', enabled && handle);
  show('suffix', !enabled || !handle);
  if (!enabled || !posts.length) el('picker').close();
  if (!enabled) {
    el('show-views').checked = settings.showViews;
    el('preview').classList.toggle('off', !settings.showViews);
    text('views-description', settings.showViews
      ? 'Fills in missing counts when X provides the data.'
      : 'Turn on to restore missing counts on X.');
    return;
  }
  text('account', '@' + handle);
  el('account').href = 'https://x.com/' + handle;
  text('mode', monitor ? 'Every ' + settings.interval + ' min' : 'While browsing X');
  el('mode').classList.toggle('live', !!monitor);
  show('open-monitor', monitor);
  show('toggle-monitor', handle);
  text('last-sample', posts.length ? 'Last reading ' + ago(Math.max(...posts.map(post => post.last.t))) :
    monitor ? 'Waiting for the first reading' : handle ? 'Tracking opens a pinned profile tab' : 'Automatic tracking is off');
  show('empty', !posts.length);
  show('focus', posts.length);
  if (!posts.length) {
    text('empty-title', handle ? 'Waiting for your posts' : 'Find your X profile');
    text('empty-copy', monitor ? 'Your pinned profile tab is collecting view counts. Check back in a minute.' :
      handle ? 'Visit your profile to read visible posts, or start tracking to check your profile automatically.' :
        'Open X while signed in to detect your profile, or choose an account in Settings.');
    el('open-profile').href = 'https://x.com/' + (handle || 'home');
    show('enter-handle', !handle);
    return;
  }
  const fresh = posts.filter(live);
  const today = posts.filter(post => data.now - post.createdAt <= DAY);
  const surging = fresh.filter(post => post.signal === 'Surging').length;
  text('sum-rate', fresh.length ? formatRate(fresh.reduce((sum, post) => sum + post.pace.rate, 0)) : '—');
  text('sum-views', today.length ? formatCount(today.reduce((sum, post) => sum + post.last.views, 0)) + ' views' : '—');
  text('sum-surging', surging + ' / ' + posts.length);
  el('sum-surging').classList.toggle('up', !!surging);
  el('surge-info').title = 'Posts above ' + number.format(settings.breakout) + ' views/hr out of all saved posts';
  const selected = posts.find(post => post.id === selectedId) || sortedPosts()[0];
  selectedId = selected.id;
  text('focus-age', posts.length + (posts.length === 1 ? ' post' : ' posts') + '  ·  Posted ' + ago(selected.createdAt));
  text('post-title', titleOf(selected));
  el('select-post').title = titleOf(selected) + ' · ' + dateTime.format(selected.createdAt);
  el('focus-link').href = 'https://x.com/' + selected.handle + '/status/' + selected.id;
  el('x-chart').href = 'https://x.com/i/account_analytics/content/' + selected.id;
  renderReadout(selected);
  renderStats(selected);
  if (el('picker').open) listPosts();
}

function renderReadout(post) {
  const views = chartType === 'views';
  const measurement = post.pace || post.lifetime;
  const trend = post.trend?.change;
  text('signal', post.stale ? 'Last reading' : post.signal);
  el('signal').dataset.signal = post.stale ? 'Stale' : post.signal;
  text('trend', !views && trend != null ? (trend > 0 ? '+' : '') + Math.round(trend * 100) + '%' : '');
  el('trend').className = trend > 0 ? 'up' : 'down';
  el('trend').title = post.trend?.source ? 'Last 15 minutes compared with the 15 before, from X analytics'
    : 'Pace over the last 30 minutes compared with the preceding hour';
  text('pace', views ? count(post) : (measurement?.rounded ? '≈' : '') + formatRate(measurement?.rate));
  text('unit', views ? 'total views' : post.pace ? 'views/hr' : 'views/hr · lifetime avg');
  let note = "Collecting. For an instant answer, open X's chart (wave icon).";
  if (views) note = 'Last read ' + ago(post.last.t) + (post.last.spread ? ' · Rounded by X' : '');
  else if (post.pace) {
    note = 'Measured over ' + formatDuration(post.pace.span);
    if (post.pace.source) note += ' · X analytics';
    if (post.pace.rounded) note += ' · ±' + formatRate(post.pace.err) + '/hr';
    if (post.stale) note += ' · Updated ' + ago(post.last.t);
  }
  text('pace-note', note);
  for (const button of document.querySelectorAll('[data-chart]')) {
    button.setAttribute('aria-pressed', String(button.dataset.chart === chartType));
  }
  drawChart(post);
}

function renderStats(post) {
  const { showInteractions, showForecast } = data.settings;
  if (!showInteractions && panel === 'engagement') panel = 'overview';
  for (const button of document.querySelectorAll('[data-panel]')) {
    button.hidden = button.dataset.panel === 'engagement' && !showInteractions;
    button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
  }
  const engagement = post.engagementRate == null ? '—' : percent.format(post.engagementRate);
  const engagementHint = 'Likes, replies, reposts, quotes and bookmarks divided by views';
  const stats = el('stats');
  stats.replaceChildren();
  function add(label, value, hint = '') {
    const item = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    item.title = hint || (value === '—' ? 'No reading available' : '');
    item.append(term, detail);
    stats.append(item);
  }
  function gain(label, key) {
    const value = post.gains?.[key];
    add(label, value == null ? '—' : '+' + formatCount(value), 'Estimated views gained in this period ending at the last reading');
  }
  if (panel === 'overview') {
    add('Total views', count(post), number.format(post.last.views) + ' views' + (post.last.spread ? ' (rounded by X)' : ''));
    add('Lifetime avg', rate(post.lifetime), 'Total views divided by hours since posting');
    add('Peak pace', rate(post.peak), post.peak ? 'Peak recorded ' + formatDuration(post.peak.age) + ' after posting' : '');
    add('First hour', formatCount(post.firstHour), 'Estimated views one hour after posting');
    if (showInteractions) add('Engagement', engagement, engagementHint);
    else gain('Last hour', 'h1');
    if (post.ageAtLast >= DAY) add('First day', formatCount(post.firstDay), 'Estimated views 24 hours after posting');
    else if (showForecast) add('24h forecast', post.projection ? '≈' + formatCount(post.projection.views) : '—',
      post.projection ? 'Estimated views if pace halves every ' + post.projection.halfLife.toFixed(1) + ' hours' : 'Needs a recent pace reading');
    else gain('Last 15 min', 'm15');
  } else if (panel === 'growth') {
    gain('Last 15 min', 'm15');
    gain('Last hour', 'h1');
    gain('Last 6 hours', 'h6');
    gain('Last 24 hours', 'h24');
    add('Pace vs avg', post.vsAverage == null ? '—' : post.vsAverage.toFixed(2) + '×', 'Last measured pace divided by the lifetime average');
    add('Readings', formatCount(post.samples.length), 'Saved readings for this post');
  } else {
    for (const key of ['likes', 'replies', 'reposts', 'quotes', 'bookmarks']) {
      const fraction = post.rates?.[key];
      add(key[0].toUpperCase() + key.slice(1), formatCount(post.engagement?.[key]), fraction == null ? '' : percent.format(fraction) + ' of views');
    }
    add('Engagement', engagement, engagementHint);
  }
}

function hideTip() {
  show('chart-tip', false);
  show('chart-guide', false);
}

function drawChart(post) {
  const canvas = el('chart');
  const views = chartType === 'views';
  const points = views ? post.samples : (post.series ??= ViewPulse.paceChart(post, data.now).points);
  const value = point => views ? point.views : point.rate;
  chartState = null;
  hideTip();
  show('chart-placeholder', points.length < 2);
  canvas.style.visibility = points.length < 2 ? 'hidden' : 'visible';
  if (points.length < 2) {
    text('chart-placeholder', views ? 'The chart appears after two readings.' : "Open X's chart with the wave icon to fill this in now.");
    return;
  }
  const ratio = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const start = points[0].t;
  const end = points.at(-1).t;
  const top = Math.max(1, ...points.map(value));
  const bottom = views ? Math.min(...points.map(value)) : 0;
  const range = Math.max(top - bottom, 1);
  const floor = Math.max(0, bottom - range * .08);
  const ceiling = top + range * .08;
  const x = point => 4 + (w - 59) * (point.t - start) / Math.max(end - start, 1);
  const y = n => h - 23 - (h - 33) * (n - floor) / (ceiling - floor);
  ctx.font = '10px "Segoe UI", sans-serif';
  ctx.fillStyle = '#9ba9a6';
  ctx.textAlign = 'right';
  ctx.strokeStyle = '#33403f';
  ctx.setLineDash([2, 4]);
  for (const fraction of [0, .5, 1]) {
    const n = bottom + fraction * (top - bottom);
    if (top === bottom && fraction) continue;
    const pos = Math.round(y(n)) + .5;
    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(w - 49, pos);
    ctx.stroke();
    ctx.fillText(compact.format(n), w, pos + 3, 45);
  }
  ctx.setLineDash([]);
  const formatter = end - start >= DAY ? dateTime : time;
  for (const fraction of [0, .5, 1]) {
    ctx.textAlign = fraction === 0 ? 'left' : fraction === 1 ? 'right' : 'center';
    ctx.fillText(formatter.format(start + (end - start) * fraction), fraction * (w - 51), h - 3, 101);
  }
  const fill = ctx.createLinearGradient(0, 0, 0, h - 20);
  fill.addColorStop(0, '#6fffd34b');
  fill.addColorStop(1, '#6fffd303');
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#6fffd3';
  function dot(point, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(point), y(value(point)), radius, 0, Math.PI * 2);
    ctx.fill();
  }
  // Keep breaks in the reading history visible instead of connecting distant observations.
  for (let i = 0; i < points.length;) {
    const first = points[i++];
    ctx.beginPath();
    ctx.moveTo(x(first), y(value(first)));
    while (i < points.length && points[i].t - points[i - 1].t <= 2.5 * HOUR) {
      const point = points[i++];
      ctx.lineTo(x(point), y(value(point)));
    }
    const last = points[i - 1];
    if (first === last) dot(first, 2, '#6fffd3');
    else {
      ctx.stroke();
      ctx.lineTo(x(last), h - 22);
      ctx.lineTo(x(first), h - 22);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
  }
  dot(points.at(-1), 8, '#6fffd32b');
  dot(points.at(-1), 3.5, '#6fffd3');
  const unit = views ? ' views' : ' views/hr';
  canvas.setAttribute('aria-label', number.format(value(points[0])) + unit + ' to ' + number.format(value(points.at(-1))) + unit + ' over ' + formatDuration(end - start));
  chartState = { points, x, value, unit };
}

el('chart').addEventListener('pointermove', event => {
  if (!chartState) return;
  const { points, x, value, unit } = chartState;
  const px = event.offsetX;
  const point = points.reduce((a, b) => Math.abs(x(a) - px) < Math.abs(x(b) - px) ? a : b);
  const tip = el('chart-tip');
  tip.textContent = dateTime.format(point.t) + ' · ' + number.format(value(point)) + unit;
  show('chart-tip', true);
  show('chart-guide', true);
  tip.style.left = Math.max(0, Math.min(x(point) - tip.offsetWidth / 2, el('chart').clientWidth - tip.offsetWidth)) + 'px';
  el('chart-guide').style.left = x(point) + 'px';
});
el('chart').addEventListener('pointerleave', hideTip);

function sortedPosts() {
  const speed = post => live(post) ? post.pace.rate : -1;
  const by = {
    now: (a, b) => speed(b) - speed(a) || b.createdAt - a.createdAt,
    views: (a, b) => b.last.views - a.last.views,
    new: (a, b) => b.createdAt - a.createdAt
  };
  return [...data.posts].sort(by[el('sort').value]);
}

function listPosts() {
  const list = el('posts');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  const query = el('search').value.toLowerCase().trim();
  const posts = sortedPosts().filter(post => titleOf(post).toLowerCase().includes(query));
  text('post-count', posts.length);
  const rows = posts.map(post => {
    const row = document.createElement('button');
    row.className = 'post';
    row.dataset.id = post.id;
    row.setAttribute('aria-pressed', String(selectedId === post.id));
    const main = document.createElement('span');
    const title = document.createElement('strong');
    title.dir = 'auto';
    title.textContent = row.title = titleOf(post);
    const meta = document.createElement('small');
    meta.textContent = count(post) + ' views · ' + ago(post.createdAt);
    main.append(title, meta);
    const detail = document.createElement('b');
    detail.textContent = live(post) ? rate(post.pace) : post.signal;
    row.append(main, detail);
    row.addEventListener('click', () => {
      selectedId = post.id;
      el('picker').close();
      render();
    });
    return row;
  });
  list.replaceChildren(...rows);
  if (!posts.length) list.textContent = 'No posts match this search.';
  if (focused) rows.find(row => row.dataset.id === focused)?.focus({ preventScroll:true });
}

function updateOptions() {
  el('advanced').disabled = el('advanced').hidden = !form.elements.analytics.checked;
}

function openSettings() {
  for (const [name, value] of Object.entries(data.settings)) {
    const input = form.elements.namedItem(name);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  form.elements.handle.placeholder = data.detected ? '@' + data.detected : 'Auto-detect';
  updateOptions();
  show('top', false);
  show('dashboard', false);
  show('home', false);
  show('settings', true);
  el('back').focus();
}

function closeSettings() {
  show('settings', false);
  show('top', true);
  render();
  el('settings-toggle').focus();
}

async function saveSettings(settings) {
  const result = await send('settings', { settings });
  data.settings = result.settings;
  if (!form.hidden) closeSettings();
  if (result.settings.analytics) send('scan-active').catch(() => {});
}

el('settings-toggle').addEventListener('click', openSettings);
el('enter-handle').addEventListener('click', () => {
  openSettings();
  form.elements.handle.focus();
});
el('back').addEventListener('click', closeSettings);
form.elements.analytics.addEventListener('change', updateOptions);
form.addEventListener('submit', event => {
  event.preventDefault();
  const settings = {};
  for (const input of form.querySelectorAll('[name]')) {
    if (input.matches(':disabled')) continue;
    settings[input.name] = input.type === 'checkbox' ? input.checked : input.value;
  }
  act(() => saveSettings(settings));
});
el('enable-analytics').addEventListener('click', () => act(() => saveSettings({ analytics:true })));
el('show-views').addEventListener('change', event => act(() => saveSettings({ showViews:event.target.checked })));
el('clear').addEventListener('click', () => el('confirm').showModal());
el('cancel-clear').addEventListener('click', () => el('confirm').close());
el('confirm-clear').addEventListener('click', () => {
  el('confirm').close();
  act(async () => {
    await send('clear');
    selectedId = null;
    notice('Local history cleared. Automatic tracking paused.');
  });
});
el('export').addEventListener('click', () => act(async () => {
  const result = await send('export');
  const file = new Blob([JSON.stringify(result.data, null, 2)], { type:'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'parallax-' + result.data.exportedAt.slice(0, 10) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}));

el('toggle-monitor').addEventListener('click', () => act(() => send(data.monitor ? 'pause' : 'start')));
el('open-monitor').addEventListener('click', () => act(() => send('open-monitor')));
el('sync').addEventListener('click', () => act(async () => {
  if (data.monitor) {
    await send('refresh');
    return;
  }
  const result = await send('scan-active');
  notice(result.accepted ? 'Read ' + result.accepted + (result.accepted === 1 ? ' post.' : ' posts.') : 'No new counts on this tab. Try your X profile.');
}));
for (const button of document.querySelectorAll('[data-panel]')) {
  button.addEventListener('click', () => {
    panel = button.dataset.panel;
    render();
  });
}
for (const button of document.querySelectorAll('[data-chart]')) {
  button.addEventListener('click', () => {
    chartType = button.dataset.chart;
    render();
  });
}
el('select-post').addEventListener('click', () => {
  el('search').value = '';
  listPosts();
  el('picker').showModal();
  el('search').focus();
  el('posts').querySelector('[aria-pressed=true]')?.scrollIntoView({ block:'nearest' });
});
el('close-picker').addEventListener('click', () => el('picker').close());
el('search').addEventListener('input', listPosts);
el('sort').addEventListener('change', listPosts);
chrome.storage.onChanged.addListener((changes, area) => {
  if (!busy && area === 'local' && changes.viewPulse) load().catch(failed);
});
load().catch(failed);
setInterval(() => { if (data?.settings.analytics && form.hidden) load().catch(failed); }, 15000);

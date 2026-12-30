'use strict';
const $ = (id) => document.getElementById(id);
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const colors = ['#6fffd3', '#bcabff', '#ffbc78'];
const hour = 3600000;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const text = (post) => post.text || 'Media post · ' + post.id;
const url = (post) => 'https://x.com/' + post.handle + '/status/' + post.id;
const views = (post) => post.last.views;
const display = (value, format = number) => (Number.isFinite(value) ? format.format(value) : '—');
let data,
  rows = [],
  selected = [],
  columns = [],
  order = 'Posted',
  direction = -1,
  request = 0;
function node(tag, value) {
  const element = document.createElement(tag);
  if (value != null) element.textContent = value;
  return element;
}
function dot(index) {
  const icon = node('i');
  icon.style.background = colors[index];
  return icon;
}
function summarize() {
  const sorted = rows.map(views).sort((a, b) => a - b);
  const n = sorted.length;
  const total = sorted.reduce((a, b) => a + b, 0);
  const stats = [
    ['Total views', n ? total : null],
    ['Average per post', total / n],
    ['Median views', (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2],
    ['Most viewed', sorted[n - 1]],
  ];
  if (data.settings.showInteractions) {
    const rates = rows.map((p) => p.engagementRate).filter(Number.isFinite);
    stats.push(['Avg. engagement', rates.reduce((a, b) => a + b, 0) / rates.length, percent]);
  }
  $('summary').replaceChildren(
    ...stats.map(([name, value, format]) => {
      const cell = node('div');
      cell.append(node('span', name), node('strong', display(value, format)));
      return cell;
    }),
  );
}
const optional = [
  '15m gain',
  '6h gain',
  '24h gain',
  'First hour',
  'First day',
  'Likes / view',
  'Replies / view',
  'Reposts / view',
  'Quotes / view',
  'Bookmarks / view',
  'Engagements',
];
let available = [];
const hidden = new Set(JSON.parse(localStorage.getItem('report-hidden') || 'null') || optional);
function chooseColumns() {
  $('choices').replaceChildren(
    ...available.slice(1).map(([key]) => {
      const label = node('label');
      const box = node('input');
      box.type = 'checkbox';
      box.checked = !hidden.has(key);
      box.onchange = () => {
        if (box.checked) hidden.delete(key);
        else hidden.add(key);
        localStorage.setItem('report-hidden', JSON.stringify([...hidden]));
        render();
      };
      label.append(box, key);
      return label;
    }),
  );
}
$('customize').onclick = () => {
  chooseColumns();
  $('choose').showModal();
};
$('reset').onclick = () => {
  hidden.clear();
  for (const key of optional) hidden.add(key);
  localStorage.removeItem('report-hidden');
  chooseColumns();
  render();
};
function render(reset = false) {
  const cutoff = Number($('range').value);
  const query = $('search').value.trim().toLowerCase();
  const active = data.settings.analytics;
  const filtered = active
    ? data.posts.filter((p) => p.last && (!cutoff || p.createdAt >= Date.now() - cutoff * 24 * hour))
    : [];
  rows = filtered.filter((p) => text(p).toLowerCase().includes(query));
  $('notice').textContent = !active
    ? 'Turn on analytics in the Parallax popup to compare your posts.'
    : !data.posts.length
      ? 'Open your X profile to collect your first readings.'
      : !filtered.length
        ? 'No saved posts in this period. Try a longer date range.'
        : '';
  $('results').hidden = !filtered.length;
  $('export').disabled = !rows.length;
  if (!filtered.length) {
    document.querySelector('tbody').replaceChildren();
    selected = [];
    return;
  }
  columns = [
    ['Posted', (p) => p.createdAt],
    ['Views', views],
    ['Avg / h', (p) => p.lifetime?.rate],
    ['Latest / h', (p) => (p.stale ? null : p.pace?.rate)],
    ['1h gain', (p) => p.gains?.h1],
    ['Peak / h', (p) => p.peak?.rate],
  ];
  if (data.settings.showInteractions)
    columns.push(
      ['Engagement', (p) => p.engagementRate, percent],
      ...['Likes', 'Replies', 'Reposts', 'Quotes', 'Bookmarks'].map((k) => [
        k,
        (p) => p.engagement?.[k.toLowerCase()],
      ]),
    );
  if (data.settings.showForecast) columns.push(['24h est.', (p) => (p.stale ? null : p.projection?.views)]);
  columns.push(
    ['15m gain', (p) => p.gains?.m15],
    ['6h gain', (p) => p.gains?.h6],
    ['24h gain', (p) => p.gains?.h24],
    ['First hour', (p) => p.firstHour],
    ['First day', (p) => p.firstDay],
  );
  if (data.settings.showInteractions)
    columns.push(
      ['Engagements', (p) => p.engagements],
      ...['Likes', 'Replies', 'Reposts', 'Quotes', 'Bookmarks'].map((k) => [
        k + ' / view',
        (p) => p.rates?.[k.toLowerCase()],
        percent,
      ]),
    );
  available = columns;
  columns = available.filter(([key]) => !hidden.has(key));
  const sort = columns.find((col) => col[0] === order) || columns[0];
  order = sort[0];
  rows.sort((a, b) => {
    const x = sort[1](a),
      y = sort[1](b);
    return x == null ? Number(y != null) : y == null ? -1 : (x - y) * direction;
  });
  selected = selected.filter((id) => rows.some((p) => p.id === id));
  if (reset || !selected.length) selected = rows.slice(0, 3).map((p) => p.id);
  $('count').textContent = rows.length + ' ' + (rows.length === 1 ? 'post' : 'posts');
  $('hint').textContent = rows.length
    ? 'Select up to three posts to compare.'
    : 'No matching posts. Try another search.';
  summarize();
  $('columns').replaceChildren(
    ...columns.map(([key]) => {
      const cell = node('th');
      const button = node('button', key + (key === order ? (direction === 1 ? ' ↑' : ' ↓') : ''));
      if (key === order) cell.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      button.onclick = () => {
        direction = key === order ? -direction : -1;
        order = key;
        render();
        $('columns').querySelector('[aria-sort] button').focus();
      };
      cell.append(button);
      return cell;
    }),
  );
  const body = document.querySelector('tbody');
  body.replaceChildren(
    ...rows.map((post) => {
      const row = node('tr');
      const first = row.insertCell();
      const group = node('div');
      const check = node('input');
      check.type = 'checkbox';
      check.setAttribute('aria-label', 'Compare ' + text(post));
      check.onchange = () => {
        selected = check.checked ? [...selected, post.id] : selected.filter((id) => id !== post.id);
        updateSelection();
      };
      const link = node('a', text(post));
      link.href = url(post);
      link.title = text(post);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const meta = node('span');
      const when = node('span', date.format(post.createdAt));
      when.className = 'time';
      when.title = 'Last reading ' + date.format(post.last.t);
      meta.append(link, when);
      group.append(check, meta);
      first.append(group);
      for (const [key, get, format] of columns.slice(1)) {
        const cell = row.insertCell();
        const value = get(post);
        cell.textContent = (key === 'Views' && post.last.spread ? '≈' : '') + display(value, format);
        if (key === 'Latest / h' && post.stale) cell.title = 'Last reading is out of date';
      }
      return row;
    }),
  );
  updateSelection();
}
function updateSelection() {
  document.querySelectorAll('tbody input').forEach((check, i) => {
    const index = selected.indexOf(rows[i].id);
    check.checked = index >= 0;
    check.disabled = check.checked ? selected.length === 1 : selected.length >= 3;
    check.style.accentColor = colors[index] || '';
  });
  $('legend').replaceChildren(
    ...selected.map((id, i) => {
      const label = node('div');
      const p = rows.find((p) => p.id === id);
      const title = node('span', text(p));
      label.append(dot(i), title);
      if (selected.length > 1) {
        const remove = node('button', '×');
        remove.setAttribute('aria-label', 'Remove from chart: ' + text(p));
        remove.onclick = () => {
          selected = selected.filter((item) => item !== id);
          updateSelection();
        };
        label.append(remove);
      }
      label.title = text(p);
      return label;
    }),
  );
  draw();
}
function age(ms) {
  if (ms === 0) return '0';
  if (ms < 60000) return Math.round(ms / 1000) + 's';
  if (ms < hour) return Math.round(ms / 60000) + 'm';
  return +(ms / hour).toFixed(1) + 'h';
}
let cursor = -1,
  points = [];
const guide = node('div');
guide.id = 'guide';
guide.hidden = true;
$('plot').prepend(guide);
function hideCursor() {
  cursor = -1;
  guide.hidden = $('tip').hidden = true;
}
function draw() {
  hideCursor();
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = devicePixelRatio || 1;
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  ctx.scale(ratio, ratio);
  const limit = Number($('window').value) * hour;
  const series = selected.map((id, i) => {
    const post = rows.find((p) => p.id === id);
    return post.samples
      .map((s) => ({ i, t: s.t - post.createdAt, v: s.views, spread: s.spread }))
      .filter((s) => s.t >= 0 && (!limit || s.t <= limit));
  });
  points = series.flat().sort((a, b) => a.t - b.t);
  $('missing').hidden = !!points.length;
  $('tip').hidden = true;
  if (!points.length) return;
  const maxT = limit || Math.max(60000, points.at(-1).t);
  const top = points.reduce((n, p) => Math.max(n, p.v), 1);
  const step = 10 ** Math.floor(Math.log10(top / 4));
  const maxV = Math.max(1, Math.ceil(top / 4 / step) * step) * 4;
  const x = (t) => 54 + (t / maxT) * (w - 79),
    y = (v) => h - 30 - (v / maxV) * (h - 47);
  ctx.font = '12px Segoe UI, sans-serif';
  ctx.fillStyle = '#a0acaf';
  ctx.textAlign = 'right';
  for (let j = 0; j <= 4; j++) {
    const v = (maxV * j) / 4;
    ctx.fillText(compact.format(v), 44, y(v) + 4);
    ctx.fillStyle = '#293032';
    ctx.fillRect(54, y(v), w - 79, 1);
    ctx.fillStyle = '#a0acaf';
  }
  ctx.textAlign = 'center';
  const ticks = w < 500 ? 3 : 6;
  for (let j = 0; j <= ticks; j++) ctx.fillText(age((maxT * j) / ticks), x((maxT * j) / ticks), h - 5);
  series.forEach((line, i) => {
    if (!line.length) return;
    ctx.strokeStyle = ctx.fillStyle = colors[i];
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const p of line) ctx.lineTo(x(p.t), y(p.v));
    ctx.stroke();
    const p = line.at(-1);
    ctx.beginPath();
    ctx.arc(x(p.t), y(p.v), 4, 0, 2 * Math.PI);
    ctx.fill();
  });
  for (const p of points) {
    p.x = x(p.t);
    p.y = y(p.v);
  }
}
function hover(pointer) {
  if (pointer) {
    let best = -1;
    let minDistance = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dx = points[i].x - pointer.offsetX;
      const dy = points[i].y - pointer.offsetY;
      const distance = dx * dx + dy * dy;
      if (distance < minDistance) {
        minDistance = distance;
        best = i;
      }
    }
    if (cursor === best) return;
    cursor = best;
  }
  const p = points[cursor];
  if (!p) return;
  guide.hidden = false;
  guide.style.color = colors[p.i];
  guide.style.left = p.x + 'px';
  guide.style.setProperty('--y', p.y + 'px');
  const w = canvas.clientWidth;
  const tip = $('tip');
  tip.replaceChildren(dot(p.i), age(p.t) + ' · ' + (p.spread ? '≈' : '') + display(p.v) + ' views');
  tip.hidden = false;
  tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, p.x + 10)) + 'px';
}
let pointerFrame = 0, lastPointer;
canvas.onpointermove = (event) => {
  lastPointer = event;
  if (!pointerFrame) pointerFrame = requestAnimationFrame(() => {
    pointerFrame = 0;
    hover(lastPointer);
  });
};
canvas.onpointerleave = canvas.onblur = () => {
  cancelAnimationFrame(pointerFrame);
  pointerFrame = 0;
  hideCursor();
};
canvas.onkeydown = (e) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  cursor = Math.max(0, Math.min(points.length - 1, cursor + (e.key === 'ArrowLeft' ? -1 : 1)));
  hover();
};
new ResizeObserver(() => draw()).observe(canvas);
$('window').onchange = () => draw();
$('range').onchange = $('search').oninput = () => render(true);
$('export').onclick = () => {
  const quote = (value) => {
    const s = String(value ?? '');
    return '"' + (/^\s*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  };
  const table = [
    [
      'Post',
      'URL',
      'Last reading',
      'Approximate views',
      ...columns.map(([k]) => (k === 'Engagement' ? 'Engagement fraction' : k)),
    ],
  ];
  for (const p of rows)
    table.push([
      text(p),
      url(p),
      new Date(p.last.t).toISOString(),
      !!p.last.spread,
      new Date(p.createdAt).toISOString(),
      ...columns.slice(1).map(([, get]) => get(p)),
    ]);
  const csv = table.map((row) => row.map(quote).join(',')).join('\r\n');
  const a = node('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'parallax-' + data.handle + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
async function load() {
  const seq = ++request;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'pulse:dashboard', compact: true });
    if (seq !== request) return;
    if (!result?.ok) throw new Error(result?.error);
    data = result;
    const account = $('account');
    account.textContent = data.handle ? '@' + data.handle : '';
    if (data.handle) account.href = 'https://x.com/' + data.handle;
    else account.removeAttribute('href');
    render();
  } catch {
    $('notice').textContent = 'Unable to read local history. Reload this page to try again.';
    $('results').hidden = true;
    $('export').disabled = true;
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (!document.hidden && area === 'local' && changes.viewPulse) load();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) load();
});
load();

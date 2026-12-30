(() => {
  const version = chrome.runtime.getManifest().version;
  if (globalThis.viewPulseListening === version) return;
  globalThis.viewPulseListening = version;

  const {
    DEFAULT_SETTINGS, count, engagement, formatDuration, formatRate, handle, labeledCount,
    metrics, postLink, profileLink, snowflakeTime, xUrl
  } = ViewPulse;
  const ARTICLES = '[data-testid="tweet"], article[data-post-id], article[role="article"]';
  const BADGE = 'x-view-pulse-average';
  const LEGACY_BADGE = 'x-view-pulse-rate';
  const ACTIONS = ['likes', 'replies', 'reposts', 'quotes', 'bookmarks'];
  const COUNTERS = '[data-testid="views"], [data-testid="impressions"], [data-engagement-action="views"], [data-engagement-action="view-count"]';
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let stored;
  let storageChanged = false;
  let seen = new Map();
  let lastHandle = '';
  let lastAccount = '';
  let lastPath = '';
  let scheduled = 0;

  function accountHandle() {
    for (const link of document.querySelectorAll('a[data-testid="AppTabBar_Profile_Link"], nav a[href$="/profile"], nav a[aria-label="Profile"]')) {
      const name = profileLink(link.href, location.href);
      if (name && !['profile', 'home', 'explore', 'i'].includes(name)) return name;
    }
    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const account = switcher?.textContent.match(/@([a-z0-9_]{1,15})(?![a-z0-9_])/i);
    return handle(account?.[1]);
  }

  function localNodes(article, selector) {
    return [...article.querySelectorAll(selector)].filter(node => {
      if (node.closest(ARTICLES) !== article || node.closest('[data-testid="quoteTweet"]')) return false;
      const link = node.closest('div[role="link"][tabindex="0"]');
      return !link || !article.contains(link) || !!link.querySelector('[data-testid="reply"]');
    });
  }

  function detailCounter(article) {
    // X's expanded post puts the count in a separate date row, often outside a link.
    for (const node of localNodes(article, 'a, div, span')) {
      if (node.closest('[data-testid="tweetText"], [data-testid="card.wrapper"], [role="group"]')) continue;
      const label = node.textContent.trim();
      if (label.length > 40 || !/(?:views?|impressions?)$/i.test(label)) continue;
      const measurement = count(label.replace(/^[·•\s]+/u, '').replace(/(?:views?|impressions?)$/i, ''));
      if (measurement) return { node, measurement };
    }
    return null;
  }

  const totals = new Map();
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
  document.addEventListener('pulse:totals', event => {
    if (typeof event.detail !== 'string' || event.detail.length > 150000) return;
    let rows;
    try { rows = JSON.parse(event.detail); } catch { return; }
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const [id, views, raw] = row;
      if (typeof id !== 'string' || !/^\d{5,25}$/.test(id) || !Number.isSafeInteger(views) || views < 0) continue;
      const actions = { ...totals.get(id)?.actions };
      for (const key of ACTIONS) {
        if (Number.isSafeInteger(raw?.[key]) && raw[key] >= 0) actions[key] = raw[key];
      }
      totals.delete(id);
      totals.set(id, { views, actions });
      if (totals.size > 2000) totals.delete(totals.keys().next().value);
    }
    schedule();
  });
  // X's analytics page repeats its live request every 10 seconds. Saving twice a minute is plenty.
  const nativeSent = new Map();
  document.addEventListener('pulse:native', async event => {
    if (typeof event.detail !== 'string' || event.detail.length > 100000) return;
    try {
      const { id, kind, points } = JSON.parse(event.detail);
      await ready;
      if (globalThis.viewPulseListening !== version || !chrome.runtime?.id || !stored?.settings?.analytics) return;
      const key = `${id}:${kind}:${kind === 'hourly' ? points[0]?.[0] : ''}`;
      if (Date.now() - (nativeSent.get(key) || 0) < 30_000) return;
      nativeSent.set(key, Date.now());
      await chrome.runtime.sendMessage({ type: 'pulse:native', id, kind, points });
    } catch { /* The next refresh of the page tries again. */ }
  });
  document.dispatchEvent(new Event('pulse:ready'));

  function lookup(article, id) {
    if (!totals.has(id)) {
      article.dispatchEvent(new CustomEvent('pulse:lookup', { bubbles: true, detail: id }));
    }
    return totals.get(id);
  }

  function restore(article, post, detail) {
    if (!post || post.id === detail?.id) return;
    const like = localNodes(article, '[data-testid="like"], [data-testid="unlike"]')[0];
    const group = like?.closest('[role="group"]');
    if (!group || !article.contains(group)) return;
    const native = group.querySelector(`a[href*="/analytics"], ${COUNTERS}`);
    if (native?.getClientRects().length && /\d/.test(native.textContent)) return;
    const total = lookup(article, post.id);
    const measurement = total ? { views: total.views, spread: 0 }
      : labeledCount(group.getAttribute('aria-label')) || labeledCount(native?.getAttribute('aria-label'));
    if (!measurement) return;
    let slot = like;
    while (slot.parentElement !== group) slot = slot.parentElement;
    let wrap = group.querySelector(':scope > .x-view-pulse-total');
    if (!wrap) {
      wrap = document.createElement('span');
      wrap.className = 'x-view-pulse-total';
      const label = document.createElement('span');
      label.setAttribute('role', 'note');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', 'M4 21V11 M9 21V3 M14 21V8 M19 21V13');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '2.5');
      svg.append(path);
      label.append(svg, document.createElement('span'));
      wrap.append(label);
    }
    const anchor = wrap.firstElementChild;
    const text = compact.format(measurement.views);
    const title = (measurement.spread ? 'About ' : '') + measurement.views.toLocaleString() + (measurement.views === 1 ? ' view' : ' views');
    if (anchor.lastElementChild.textContent !== text) anchor.lastElementChild.textContent = text;
    if (anchor.title !== title) {
      anchor.title = title;
      anchor.setAttribute('aria-label', title);
    }
    const color = getComputedStyle(group.querySelector('[data-testid="reply"]') || group).color;
    if (wrap.style.color !== color) wrap.style.color = color;
    if (slot.nextElementSibling !== wrap) slot.after(wrap);
    return { id: post.id, measurement, anchor, wrap };
  }

  function readPost(article, name, detail, first, restored, time, timedPost) {
    let post = timedPost;
    let detailViews = null;
    if (detail?.handle === name) {
      const user = localNodes(article, '[data-testid="User-Name"] a[href], [data-testid="UserName"] a[href]')[0];
      const matchesUrl = timedPost?.id === detail.id;
      const matchesAuthor = profileLink(user?.href, location.href) === name;
      if (matchesUrl || matchesAuthor) {
        detailViews = detailCounter(article);
        // The expanded post's date row belongs to the current URL, even if a quote has a linked time.
        if (matchesUrl || detailViews || (!timedPost && first)) post = detail;
      }
    }
    if (post?.handle !== name) return null;
    // Outside the expanded post, the block must be written by you, not just contain one of your posts.
    if (!detailViews) {
      const author = localNodes(article, '[data-testid="User-Name"] a[href], [data-testid="UserName"] a[href]').map(link => profileLink(link.href, location.href)).find(Boolean);
      if (author && author !== name) return null;
    }

    const links = localNodes(article, 'a[href*="/analytics"]').filter(link => {
      const href = xUrl(link.href, location.href);
      return href?.pathname.endsWith(`/status/${post.id}/analytics`);
    });
    const counters = [detailViews?.node, ...links, ...localNodes(article, COUNTERS)].filter(Boolean);
    const candidates = [detailViews?.measurement];
    for (const node of counters) {
      const label = node.getAttribute('aria-label');
      candidates.push(labeledCount(label), count(label), count(node.getAttribute('title')), count(node.textContent), labeledCount(node.textContent));
      for (const child of node.querySelectorAll('[aria-label], [title]')) {
        candidates.push(count(child.getAttribute('title')), labeledCount(child.getAttribute('aria-label')));
      }
    }
    let viewsGroup;
    const actions = {};
    for (const group of localNodes(article, '[role="group"]')) {
      // A detail page may include a quoted post's engagement controls.
      const linked = group.querySelector('a[href*="/analytics"]');
      const measurement = labeledCount(group.getAttribute('aria-label'));
      if ((measurement || group.querySelector('[data-testid="like"], [data-testid="unlike"]')) && (!linked || links.includes(linked))) {
        candidates.push(measurement);
        viewsGroup ||= group;
        for (const button of group.querySelectorAll('button[aria-label], [role="button"][aria-label]')) {
          Object.assign(actions, engagement(button.getAttribute('aria-label')));
        }
        Object.assign(actions, engagement(group.getAttribute('aria-label')));
      }
    }
    // Prefer exact payload counts over compact text, including when restored totals are hidden.
    const total = lookup(article, post.id);
    Object.assign(actions, total?.actions);
    if (total) candidates.unshift({ views: total.views, spread: 0 });
    const fallback = restored?.id === post.id ? restored : null;
    const measurement = candidates.filter(Boolean).sort((a, b) => a.spread - b.spread)[0] || fallback?.measurement;
    if (!measurement) return null;
    const body = localNodes(article, '[data-testid="tweetText"]')[0];
    const postTime = timedPost?.id === post.id ? time : null;
    const created = snowflakeTime(post.id);
    const timestamp = Date.parse(postTime?.dateTime);
    const sample = {
      ...post,
      ...measurement,
      engagement: Object.keys(actions).length ? actions : null,
      text: body?.textContent.trim().replace(/\s+/g, ' ').slice(0, 220) || '',
      // The ID carries the exact creation time; the <time> element is only a fallback.
      createdAt: created > 0 && created <= Date.now() ? created : timestamp > 0 && timestamp <= Date.now() ? timestamp : NaN
    };
    const counter = counters[0];
    const control = counter?.closest('a, button');
    const anchor = fallback?.anchor || (control && article.contains(control) ? control : counter) || postTime?.closest('a') || viewsGroup;
    return { sample, anchor };
  }

  const ARROWS = { Surging: '▲', Rising: '↗', Cooling: '↘', Quiet: '·' };

  function badgeLabel(stats, createdAt, settings) {
    const lines = [];
    if (settings.showPace && stats.lifetime) {
      const approx = stats.last.spread ? '≈' : '';
      lines.push(`${approx}${stats.last.views.toLocaleString()} views in ${formatDuration(stats.ageAtLast)} (posted ${dateTime.format(createdAt)})`);
      if (stats.pace) {
        lines.push(`${stats.pace.rounded ? '≈' : ''}${formatRate(stats.pace.rate)} views/hr over the last ${formatDuration(stats.pace.span)}${stats.pace.source ? ' (X analytics)' : ''}`);
      } else {
        lines.push('Recent pace needs two readings at least 10 minutes apart.');
      }
      if (stats.trend) lines.push(`${stats.trend.change >= 0 ? '+' : ''}${Math.round(stats.trend.change * 100)}% vs the ${stats.trend.source ? '15 minutes' : 'hour'} before`);
      lines.push(`Lifetime average of ${formatRate(stats.lifetime.rate)} views/hr`);
      if (stats.peak) lines.push(`Peak of ${formatRate(stats.peak.rate)} views/hr at ${formatDuration(stats.peak.age)} old`);
      if (stats.stale) lines.push(`Last reading ${formatDuration(Date.now() - stats.last.t)} ago`);
    }
    if (settings.showEngagement && Number.isFinite(stats.engagementRate)) {
      lines.push(`${percentage.format(stats.engagementRate)} engagement · ${stats.engagements.toLocaleString()} actions / ${stats.last.views.toLocaleString()} views`);
      lines.push(ACTIONS.filter(key => Number.isFinite(stats.engagement[key]))
        .map(key => `${key[0].toUpperCase()}${key.slice(1)} ${stats.engagement[key].toLocaleString()}`).join(' · '));
    }
    lines.push("Click to open X's chart for this post");
    return lines.join('\n') || 'Waiting for the first pace reading.';
  }

  function showBadge(article, anchor, post, settings) {
    const history = stored?.posts?.[post.id];
    const now = Date.now();
    const saved = history?.handle === post.handle ? history : null;
    // A cached tab must not turn an old count into a new reading every time a DOM node changes.
    const samples = saved?.samples?.length ? saved.samples : [{ t: now, views: post.views, spread: post.spread }];
    const createdAt = saved?.createdAt || post.createdAt;
    const stats = metrics({ createdAt, samples, native: stored?.native?.[post.id], engagement: saved?.engagement || post.engagement }, now, settings);
    const labels = [];
    if (settings.showPace) {
      if (stats.pace) labels.push(`${ARROWS[stats.signal] || ''}${formatRate(stats.pace.rate)}/hr`);
      else if (stats.lifetime) labels.push(`avg ${formatRate(stats.lifetime.rate)}/hr`);
      else labels.push('—/hr');
    }
    if (settings.showEngagement && Number.isFinite(stats.engagementRate)) labels.push(percentage.format(stats.engagementRate));
    if (!labels.length) return;
    const badge = localNodes(article, `.${BADGE}`)[0] || document.createElement('span');
    badge.className = BADGE;
    badge.setAttribute('role', 'link');
    badge.tabIndex = 0;
    badge.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      window.open(`https://x.com/i/account_analytics/content/${post.id}`, '_blank', 'noopener');
    };
    badge.onkeydown = event => { if (event.key === 'Enter') badge.onclick(event); };
    badge.dataset.signal = settings.showPace ? stats.signal : '';
    badge.dataset.kind = !settings.showPace ? 'engagement' : stats.pace ? 'now' : 'avg';
    badge.dataset.combined = String(labels.length > 1);
    const title = badgeLabel(stats, createdAt, settings);
    if (badge.children.length !== labels.length || labels.some((text, i) => badge.children[i]?.textContent !== text)) {
      badge.replaceChildren(...labels.map(text => {
        const segment = document.createElement('span');
        segment.textContent = text;
        return segment;
      }));
    }
    if (badge.title !== title) badge.title = title;
    if (badge.getAttribute('aria-label') !== title) badge.setAttribute('aria-label', title);
    // An older script can still move its hidden badge after the views counter until the page closes.
    const next = anchor.nextElementSibling;
    const placement = next?.classList.contains(LEGACY_BADGE) ? next : anchor;
    if (placement.nextElementSibling !== badge) placement.after(badge);
    return badge;
  }

  async function scan(force = false) {
    await ready;
    if (globalThis.viewPulseListening !== version || !chrome.runtime?.id) return 0;
    const settings = { ...DEFAULT_SETTINGS, ...stored?.settings };
    const detected = settings.analytics ? accountHandle() : '';
    const name = settings.analytics ? settings.handle || detected || stored?.detected || '' : '';
    if (lastPath !== location.pathname || lastAccount !== name) {
      seen = new Map();
      lastPath = location.pathname;
      lastAccount = name;
    }
    const current = new Map();
    const badges = new Set();
    const visible = new Set();
    if (settings.showViews || name) {
      const detail = postLink(location.href);
      const articles = [...document.querySelectorAll(ARTICLES)];
      for (const [index, article] of articles.entries()) {
        try {
          const time = localNodes(article, 'a[href*="/status/"] time')[0];
          const post = time && postLink(time.closest('a').href, location.href);
          const restored = settings.showViews && restore(article, post, detail);
          if (restored) visible.add(restored.wrap);
          if (!name) continue;
          const result = readPost(article, name, detail, index === 0, restored, time, post);
          if (!result) continue;
          const { sample, anchor } = result;
          if (!current.has(sample.id) || sample.spread < current.get(sample.id).spread) current.set(sample.id, sample);
          if (anchor && (settings.showPace || settings.showEngagement)) badges.add(showBadge(article, anchor, sample, settings));
        } catch (error) {
          console.warn('Parallax for X skipped a post', error);
        }
      }
    }
    for (const wrap of document.querySelectorAll('.x-view-pulse-total')) {
      if (!visible.has(wrap)) wrap.remove();
    }
    for (const badge of document.querySelectorAll(`.${BADGE}`)) {
      if (!badges.has(badge)) badge.remove();
    }
    if (!settings.analytics) return 0;
    const changed = [...current.values()].filter(post => {
      const previous = seen.get(post.id);
      return force || !previous || previous.views !== post.views || previous.spread !== post.spread || previous.text !== post.text
        || ACTIONS.some(key => previous.engagement?.[key] !== post.engagement?.[key]);
    });
    if (!force && !changed.length && (!detected || detected === lastHandle)) return 0;

    const result = await chrome.runtime.sendMessage({ type: 'pulse:samples', detected, posts: changed.slice(0, 80) });
    if (!result?.ok) throw new Error(result?.error || 'Parallax for X did not save the sample.');
    if (detected) lastHandle = detected;
    for (const post of changed.slice(0, 80)) seen.set(post.id, post);
    if (seen.size > 300) seen = current;
    return result.accepted;
  }

  function shouldScan() {
    // Tracking intentionally loads a profile in a pinned background tab.
    return !document.hidden || (location.hash === '#view-pulse-monitor' &&
      stored?.settings?.analytics && stored.monitor?.handle === profileLink(location.href));
  }

  function schedule() {
    if (!shouldScan()) return;
    if (scheduled) return;
    scheduled = window.setTimeout(() => {
      scheduled = 0;
      if (shouldScan()) scan().catch(() => {});
    }, 350);
  }

  const OWN = '.x-view-pulse-total, .x-view-pulse-average';
  const ACCOUNTS = '[data-testid="AppTabBar_Profile_Link"], [data-testid="SideNav_AccountSwitcher_Button"]';
  function relevant(records) {
    if (!shouldScan() || (stored?.settings?.showViews === false && !stored?.settings?.analytics)) return;
    const watched = stored?.settings?.analytics ? ARTICLES + ', ' + ACCOUNTS : ARTICLES;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target || target.closest(OWN + ', [data-testid="videoPlayer"], [data-testid="videoComponent"]')) continue;
      if (record.type === 'childList') {
        const changed = [...record.addedNodes, ...record.removedNodes];
        if (changed.length && changed.every(node => node.nodeType === 1 && node.matches(OWN))) continue;
      }
      if (target.closest(watched)) return schedule();
      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && !node.matches(OWN) &&
              (node.matches(watched) || node.querySelector(watched))) return schedule();
        }
      }
    }
  }
  new MutationObserver(relevant).observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['aria-label', 'href', 'title', 'data-testid']
  });
  window.addEventListener('pageshow', schedule);
  document.addEventListener('visibilitychange', schedule);
  // Samples from the monitoring tab also update badges in other open X tabs.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.viewPulse) return;
    storageChanged = true;
    stored = changes.viewPulse.newValue;
    if (stored?.settings?.analytics !== changes.viewPulse.oldValue?.settings?.analytics) {
      seen.clear();
      lastHandle = '';
      scan().catch(() => {});
      return;
    }
    schedule();
  });
  const ready = chrome.storage.local.get('viewPulse').then(data => {
    if (!storageChanged) stored = data.viewPulse;
    schedule();
  }).catch(() => {});
  window.setInterval(() => {
    if (stored?.settings?.analytics && stored.settings.showPace !== false) schedule();
  }, 30_000);
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type !== 'pulse:scan') return;
    scan(true).then(accepted => respond({ ok: true, accepted }), error => respond({ ok: false, error: error.message }));
    return true;
  });
  schedule();
})();

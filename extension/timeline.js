(() => {
  const key = Symbol.for('viewPulse.timeline.v4');
  if (window[key]) return;
  window[key] = true;
  const counts = new Map();
  function publish(entries) {
    // A full cache can exceed the isolated script's per-message size limit.
    const rows = [...entries.values()];
    for (let i = 0; i < rows.length; i += 250) {
      document.dispatchEvent(new CustomEvent('pulse:totals', { detail: JSON.stringify(rows.slice(i, i + 250)) }));
    }
  }
  function numeric(raw) {
    const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  function reading(item) {
    if (!item || typeof item !== 'object') return;
    const legacy = item.legacy;
    const id = item.rest_id || item.id_str || legacy?.id_str || item.id;
    if (typeof id !== 'string' || !/^\d{5,25}$/.test(id)) return;
    const raw = item.views?.count ?? item.view_count_info?.count ?? item.viewCountInfo?.count
      ?? legacy?.views?.count ?? legacy?.view_count_info?.count;
    const views = numeric(raw);
    if (views === undefined) return;
    // Whitelist only public aggregate counters. Missing data is distinct from zero.
    return [id, views, {
      likes: numeric(legacy?.favorite_count ?? item.favorite_count ?? item.like_count),
      replies: numeric(legacy?.reply_count ?? item.reply_count),
      reposts: numeric(legacy?.retweet_count ?? item.retweet_count ?? item.repost_count),
      quotes: numeric(legacy?.quote_count ?? item.quote_count),
      bookmarks: numeric(legacy?.bookmark_count ?? item.bookmark_count)
    }];
  }
  function remember(batch, row) {
    const id = row[0];
    counts.delete(id);
    counts.set(id, row);
    batch.set(id, row);
    if (counts.size > 2000) counts.delete(counts.keys().next().value);
  }
  document.addEventListener('pulse:ready', () => {
    const tweets = window.__INITIAL_STATE__?.entities?.tweets?.entities;
    for (const tweet of Object.values(tweets || {})) {
      const row = reading(tweet);
      if (row && !counts.has(row[0])) remember(counts, row);
    }
    publish(counts);
  });
  // A cached timeline can render without any new request. Only accept a
  // rendered tweet whose own ID matches the outer post's timestamp link.
  document.addEventListener('pulse:lookup', event => {
    const article = event.target;
    const id = event.detail;
    if (!(article instanceof HTMLElement) || typeof id !== 'string' || !/^\d{5,25}$/.test(id)) return;
    if (counts.has(id)) {
      publish([counts.get(id)]);
      return;
    }
    const batch = new Map();
    for (const node of [article, article.querySelector('[data-testid="User-Name"]'), article.querySelector('time')]) {
      if (!node) continue;
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
      let fiber = node[key];
      for (let i = 0; fiber && i < 45; i++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props) continue;
        for (const tweet of [props.tweet, props.tweet?.result, props.post, props.content?.tweet,
          props.tweet_results?.result, props.tweet?.tweet, props.tweet?.result?.tweet, props]) {
          const row = reading(tweet);
          if (row?.[0] === id) {
            remember(batch, row);
            publish(batch);
            return;
          }
        }
      }
    }
  });
  function inspect(root) {
    const batch = new Map();
    const stack = [root];
    while (stack.length) {
      const item = stack.pop();
      if (!item || typeof item !== 'object') continue;
      const row = reading(item);
      // A legacy child can repeat its parent's ID and views with fewer counters.
      if (row && !batch.has(row[0])) remember(batch, row);
      for (const value of Object.values(item)) if (value && typeof value === 'object') stack.push(value);
    }
    publish(batch);
  }
  // X's own post analytics page loads impressions per minute and per hour. Copy only what that page
  // already received. Parallax never sends these requests itself.
  const NATIVE = {
    postDetailsProviderRealtimeDataQuery: 'minute',
    postDetailsProviderFirst48HoursDataQuery: 'hourly',
    postDetailsProviderLast48HoursOrganicDataQuery: 'hourly'
  };
  function native(address, body) {
    const url = new URL(address);
    const kind = NATIVE[url.pathname.split('/').pop()];
    if (!kind) return;
    const variables = JSON.parse(url.searchParams.get('variables') || '{}');
    const id = variables.restId || variables.rest_id;
    const result = body?.data?.tweet_result_by_rest_id?.result;
    if (!/^\d{5,25}$/.test(id) || !result) return;
    if (kind === 'minute' && variables.granularity !== 'OneMinute') return;
    if (kind === 'hourly' && variables.granularity !== 'Hourly') return;
    const points = kind === 'minute'
      ? (result.uec_instant_refresh?.items || []).filter(item => item.engagement_type === 'Displayed')
        .map(item => [Number(item.timestamp), Number(item.count)])
      : (result.organic_metrics_time_series || []).map(item => [Date.parse(item.timestamp?.iso8601_time),
        Number(item.metric_values?.find(metric => metric.metric_type === 'Impressions')?.metric_value ?? 0)]);
    if (!points.length) return;
    document.dispatchEvent(new CustomEvent('pulse:native', { detail: JSON.stringify({ id, kind, points }) }));
  }
  function receive(url, body) {
    try { native(url, body); } catch { /* X changed this response. View counts still work. */ }
    inspect(body);
  }
  function graphql(url) {
    return /^https:\/\/(?:api\.)?(?:x|twitter)\.com\/(?:i\/api\/)?graphql\//i.test(url);
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('loadend', function () {
      if (!graphql(this.responseURL) || this.status !== 200) return;
      try {
        receive(this.responseURL, this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
      } catch { /* Ignore non-JSON responses. */ }
    }, { once: true });
    return send.apply(this, args);
  };
  const fetch = window.fetch;
  window.fetch = function (...args) {
    const pending = fetch.apply(this, args);
    pending.then(response => {
      if (response.ok && graphql(response.url)) return response.clone().json().then(body => receive(response.url, body));
    }).catch(() => {});
    return pending;
  };
})();

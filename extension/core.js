globalThis.ViewPulse = (() => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const DEFAULT_SETTINGS = {
    handle: '', interval: 2, breakout: 1000,
    showViews: true, analytics: true, showPace: true, showEngagement: false,
    showForecast: true, showInteractions: true
  };
  const HANDLES = /^[a-z0-9_]{1,15}$/i;
  const POST_PATH = /^\/([a-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
  const NUMBER = "[0-9]+(?:[.,’'\\s][0-9]+)*(?:\\s*[kmb](?![a-z]))?";
  const VIEW_LABEL = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${NUMBER})\\s+(?:views?|impressions?)\\b`, 'iu');
  const ENGAGEMENT_LABEL = new RegExp(`(${NUMBER})\\s+(\\p{L}+)`, 'giu');
  const ENGAGEMENT_WORDS = {
    replies: /^repl(?:y|ies)$/i,
    reposts: /^(?:reposts?|retweets?)$/i,
    quotes: /^quotes?$/i,
    likes: /^likes?$/i,
    bookmarks: /^bookmarks?$/i
  };
  // A rate needs at least this much elapsed time between readings to mean anything.
  const MIN_SPAN = 10 * MINUTE;
  const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

  function handle(value) {
    const name = String(value ?? '').trim().replace(/^@/, '').toLowerCase();
    return HANDLES.test(name) ? name : '';
  }

  function xUrl(value, base) {
    if (!value) return null;
    try {
      const url = new URL(value, base);
      return url.protocol === 'https:' && ['x.com', 'twitter.com'].includes(url.hostname) ? url : null;
    } catch {
      return null;
    }
  }

  function postLink(value, base) {
    const url = xUrl(value, base);
    const match = url?.pathname.match(POST_PATH);
    return match ? { handle: handle(match[1]), id: match[2] } : null;
  }

  function profileLink(value, base) {
    const match = xUrl(value, base)?.pathname.match(/^\/([^/]+)\/?$/);
    return match ? handle(match[1]) : '';
  }

  // Post IDs are snowflakes: the top bits are the creation time in ms, exact to the millisecond.
  function snowflakeTime(id) {
    try {
      const time = Number(BigInt(id) >> 22n) + 1288834974657;
      return time > 1288834974657 ? time : NaN;
    } catch {
      return NaN;
    }
  }

  function count(value) {
    const text = String(value ?? '').normalize('NFKC').trim();
    const compact = text.match(/^([0-9]+)(?:[.,]([0-9]{1,3}))?\s*([kmb])$/i);
    if (compact) {
      const [, whole, fraction = '', unit] = compact;
      const multiplier = { k: 1e3, m: 1e6, b: 1e9 }[unit.toLowerCase()];
      const views = Math.round(Number(`${whole}.${fraction || 0}`) * multiplier);
      return Number.isSafeInteger(views) ? { views, spread: multiplier / 10 ** fraction.length / 2 } : null;
    }
    if (!/^\d+$|^\d{1,3}([.,’'\s])\d{3}(?:\1\d{3})*$/.test(text)) return null;
    const views = Number(text.replace(/\D/g, ''));
    return Number.isSafeInteger(views) ? { views, spread: 0 } : null;
  }

  function labeledCount(value) {
    const match = String(value ?? '').normalize('NFKC').match(VIEW_LABEL);
    return match ? count(match[1]) : null;
  }

  // Reads X's action-bar label, e.g. "3 replies, 12 reposts, 40 likes, 2 bookmarks, 1,234 views".
  function engagement(label) {
    const found = {};
    for (const [, number, word] of String(label ?? '').normalize('NFKC').matchAll(ENGAGEMENT_LABEL)) {
      const key = Object.keys(ENGAGEMENT_WORDS).find(name => ENGAGEMENT_WORDS[name].test(word));
      const value = key && count(number);
      if (value) found[key] = value.views;
    }
    return Object.keys(found).length ? found : null;
  }

  // Only sum actions X actually supplied. Missing counts and a measured zero are distinct.
  // Ratios are actions per view. One viewer can take more than one action.
  function engagementStats(value, views) {
    const counts = {};
    const rates = {};
    const perView = n => n !== null && Number.isSafeInteger(views) && views > 0 ? n / views : null;
    let interactions = null;
    let engagements = null;
    for (const key of Object.keys(ENGAGEMENT_WORDS)) {
      const n = value?.[key];
      rates[key] = null;
      if (!Number.isSafeInteger(n) || n < 0) continue;
      counts[key] = n;
      rates[key] = perView(n);
      engagements = (engagements ?? 0) + n;
      if (key !== 'bookmarks') interactions = (interactions ?? 0) + n;
    }
    return {
      engagement: engagements === null ? null : counts, rates,
      interactions, interactionRate: perView(interactions),
      engagements, engagementRate: perView(engagements)
    };
  }

  const lower = sample => sample.views - (sample.spread || 0);
  const upper = sample => sample.views + (sample.spread || 0);

  // A rounded reading in between two exact ones must not hide a genuine drop.
  function floorFor(samples, point) {
    let floor = point.views;
    for (let i = samples.length - 1; i >= 0 && samples[i].views > floor; i--) {
      floor = Math.max(floor, lower(samples[i]));
    }
    return Math.ceil(floor);
  }

  function recordSample(samples, point) {
    const previous = samples.at(-1);
    const floor = floorFor(samples, point);
    if (point.t <= previous?.t || floor > upper(point)) return samples;
    // Preserve exact totals when switching between an abbreviated count and an exact one.
    if (floor > point.views) point = { ...point, views: floor };
    if (previous && point.t - previous.t < MINUTE && point.views === previous.views && point.spread === previous.spread) {
      return samples;
    }
    // Every reading from the last 3 hours, one per 10 minutes for 2 days, then one per hour up to 14 days.
    const recent = [];
    const bins = new Map();
    for (let sample of samples) {
      const age = point.t - sample.t;
      if (age > 14 * DAY) continue;
      if (sample.views > point.views) sample = { ...sample, views: point.views };
      if (age <= 3 * HOUR) {
        recent.push(sample);
        continue;
      }
      const size = age <= 2 * DAY ? 10 * MINUTE : HOUR;
      const key = `${size}:${Math.floor(sample.t / size)}`;
      if (!bins.has(key)) bins.set(key, sample);
    }
    return [...bins.values(), ...recent, point].slice(-1000);
  }

  // A jump this steep from one reading to the next is far more likely a misread than real growth.
  function suspicious(previous, point) {
    if (!previous) return false;
    const jump = lower(point) - upper(previous);
    const hours = Math.max(point.t - previous.t, 1000) / HOUR;
    return point.views > 3 * previous.views + 500 && jump / hours > 20_000;
  }

  // Adds a reading, holding back any that contradict the history until a second reading agrees.
  // Views never fall, so two agreeing lower readings mean the higher stored ones were misreads.
  function addReading(samples, pending, point) {
    const previous = samples.at(-1);
    if (point.t <= previous?.t || point.t <= pending?.t) return { samples, pending };
    const drop = floorFor(samples, point) > upper(point);
    const odd = drop || suspicious(previous, point);
    if (!odd) return { samples: recordSample(samples, point), pending: null };
    const agrees = pending && drop === (floorFor(samples, pending) > upper(pending))
      && upper(point) >= lower(pending)
      && !suspicious(pending, point);
    if (!agrees) return { samples, pending: point };
    const kept = samples.filter(sample => sample.t < pending.t && lower(sample) <= upper(pending));
    return { samples: recordSample(recordSample(kept, pending), point), pending: null };
  }

  // Drops readings that jumped impossibly fast, and everything after them.
  function repair(samples) {
    for (let i = 1; i < samples.length; i++) {
      if (suspicious(samples[i - 1], samples[i])) return samples.slice(0, i);
    }
    return samples;
  }

  // Least-squares slope in views per hour. Smooths over the steps in rounded counts.
  function fit(list) {
    if (list.length < 2) return null;
    const span = list.at(-1).t - list[0].t;
    if (span < MIN_SPAN) return null;
    const meanT = list.reduce((sum, p) => sum + p.t, 0) / list.length;
    const meanV = list.reduce((sum, p) => sum + p.v, 0) / list.length;
    let top = 0;
    let bottom = 0;
    let uncertainty = 0;
    for (const p of list) {
      top += (p.t - meanT) * (p.v - meanV);
      bottom += (p.t - meanT) ** 2;
      // Every rounded count contributes to the slope in proportion to its time offset.
      uncertainty += Math.abs(p.t - meanT) * p.e;
    }
    const rate = Math.max(0, (top / bottom) * HOUR);
    const err = (uncertainty / bottom) * HOUR;
    return { rate, err, span, from: list[0].t, to: list.at(-1).t, rounded: list.some(p => p.e > 0) };
  }

  function between(list, from, to) {
    return fit(list.filter(p => p.t >= from && p.t <= to));
  }

  // Current pace: the tightest recent window that gives a trustworthy rate.
  function velocity(list, end) {
    let fallback = null;
    for (const window of [30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR]) {
      const result = between(list, end - window, end);
      if (!result) continue;
      if (!fallback || result.err < fallback.err) fallback = result;
      const precise = result.err <= Math.max(0.35 * result.rate, 20);
      if (result.span >= 15 * MINUTE && precise) return result;
    }
    return fallback;
  }

  function trend(list, end) {
    const recent = between(list, end - 30 * MINUTE, end);
    const prior = between(list, end - 90 * MINUTE, end - 30 * MINUTE);
    if (!recent || !prior || recent.span < 15 * MINUTE || prior.span < 20 * MINUTE) return null;
    const scale = Math.max(recent.rate, prior.rate);
    if (prior.rate <= prior.err || scale < 6 || recent.err + prior.err > 0.6 * scale) return null;
    return { change: (recent.rate - prior.rate) / prior.rate, recent: recent.rate, prior: prior.rate };
  }

  // Pace over time for the chart: each reading compared with one about 20+ minutes earlier.
  function series(list) {
    const out = [];
    let j = 0;
    for (let i = 1; i < list.length; i++) {
      while (j + 1 < i && list[i].t - list[j + 1].t >= 20 * MINUTE) j++;
      const dt = list[i].t - list[j].t;
      if (dt < MIN_SPAN || dt > 3 * HOUR) continue;
      const dv = Math.max(0, list[i].v - list[j].v);
      const err = list[i].e + list[j].e;
      out.push({ t: list[i].t, rate: (dv / dt) * HOUR, firm: err <= 0.5 * dv, span: dt });
    }
    return out;
  }

  // Exact readings always win. Interpolate only when the requested time is closely bracketed.
  function viewsAt(list, time, maxGap = 45 * MINUTE) {
    const i = list.findIndex(point => point.t >= time);
    if (i < 0) return null;
    const b = list[i];
    if (b.t === time) return b.v;
    const a = list[i - 1];
    if (!a || b.t - a.t > maxGap) return null;
    return Math.round(a.v + (b.v - a.v) * (time - a.t) / (b.t - a.t));
  }

  // Cleans one series from X's analytics page into sorted [bucket start, views] pairs.
  function cleanNative(kind, points, now) {
    if (!['minute', 'hourly'].includes(kind) || !Array.isArray(points)) return null;
    const size = kind === 'minute' ? MINUTE : HOUR;
    const totals = new Map();
    for (const point of points.slice(0, 500)) {
      const [t, views] = Array.isArray(point) ? point : [];
      if (!Number.isSafeInteger(t) || t <= 0 || t > now || !Number.isSafeInteger(views) || views < 0) continue;
      const bucket = Math.floor(t / size) * size;
      totals.set(bucket, (totals.get(bucket) || 0) + views);
    }
    return totals.size ? [...totals].sort((a, b) => a[0] - b[0]) : null;
  }

  // X's per-minute views answer "up or down?" at once: the last 15 minutes against the 15 before.
  function nativePace(native, createdAt, now) {
    const minute = native?.minute;
    if (!minute?.points?.length || now - minute.at > 20 * MINUTE || minute.at > now) return null;
    // The newest minutes may be incomplete, and a short run of empty ones is likely reporting delay.
    const latest = minute.points.at(-1)[0];
    let end = Math.floor(minute.at / MINUTE) * MINUTE - MINUTE;
    if (latest < end && end - latest <= 10 * MINUTE) end = latest;
    const WINDOW = 15 * MINUTE;
    const sum = (from, to) => minute.points.reduce((n, [t, v]) => t >= from && t < to ? n + v : n, 0);
    const born = createdAt > 0 ? createdAt : 0;
    const span = Math.min(WINDOW, end - born);
    if (span < 5 * MINUTE) return null;
    const recent = sum(end - span, end);
    const perHour = HOUR / span;
    const pace = {
      rate: recent * perHour, err: Math.sqrt(recent) * perHour, span,
      from: end - span, to: end, rounded: false, source: 'x'
    };
    let trend = null;
    if (born <= end - 2 * WINDOW) {
      const prior = sum(end - 2 * WINDOW, end - WINDOW);
      if (recent + prior >= 10) trend = {
        change: (recent - prior) / Math.max(prior, 1), recent: recent * 4, prior: prior * 4,
        // Small counts bounce around. Only call a direction when the gap is beyond that noise.
        clear: Math.abs(recent - prior) > 2 * Math.sqrt(recent + prior), source: 'x'
      };
    }
    return { pace, trend };
  }

  // Chart points in views per hour. X's hourly history first, then Parallax's own later readings.
  function paceChart(post, now = Date.now()) {
    const own = series((post.samples || []).map(asPoint));
    const hourly = post.native?.hourly;
    const live = nativePace(post.native, post.createdAt, now);
    const points = (hourly?.points || [])
      .filter(([t]) => t + HOUR > (post.createdAt || 0) && t + HOUR <= hourly.at)
      .map(([t, views]) => ({ t: t + HOUR, rate: views }));
    if (points.length) {
      const last = points.at(-1).t;
      points.push(...own.filter(point => point.t > last && (!live || point.t < live.pace.to)));
      if (live && live.pace.to > last) points.push({ t: live.pace.to, rate: live.pace.rate });
      return { points, native: true };
    }
    if (live) {
      const { points: minutes } = post.native.minute;
      const step = 5 * MINUTE;
      const start = Math.max(post.createdAt || 0, minutes[0][0]);
      for (let to = live.pace.to; to - step >= start; to -= step) {
        const views = minutes.reduce((n, [t, v]) => t >= to - step && t < to ? n + v : n, 0);
        points.unshift({ t: to, rate: views * HOUR / step });
      }
      if (points.length > 1) return { points, native: true };
    }
    return { points: own, native: false };
  }

  // The toolbar only needs current pace. Skip stale posts before touching their history.
  function isSurging(post, now, settings = DEFAULT_SETTINGS) {
    const native = nativePace(post.native, post.createdAt, now)?.pace;
    if (native) return native.rate - native.err >= (settings.breakout ?? DEFAULT_SETTINGS.breakout);
    const samples = post.samples;
    const last = samples?.at(-1);
    if (!last || !(post.createdAt > 0) || last.t - post.createdAt < 15 * MINUTE ||
        now - last.t > Math.max(7, (settings.interval ?? DEFAULT_SETTINGS.interval) * 3) * MINUTE) return false;
    let first = samples.length - 1;
    while (first > 0 && samples[first - 1].t >= last.t - 12 * HOUR) first--;
    const pace = velocity(samples.slice(first).map(asPoint), last.t);
    return !!pace && pace.err <= 0.5 * pace.rate &&
      pace.rate - pace.err >= (settings.breakout ?? DEFAULT_SETTINGS.breakout);
  }

  const asPoint = sample => ({ t: sample.t, v: sample.views, e: sample.spread || 0 });

  function metrics(post, now = Date.now(), settings = DEFAULT_SETTINGS) {
    const { createdAt, samples = [] } = post;
    const last = samples.at(-1) ?? null;
    const age = Number.isFinite(createdAt) && createdAt > 0 && createdAt <= now ? now - createdAt : null;
    const ageAtLast = age !== null && last?.t > createdAt ? last.t - createdAt : null;
    const native = nativePace(post.native, createdAt, now);
    const stale = !native && !!last && now - last.t > Math.max(7, (settings.interval ?? DEFAULT_SETTINGS.interval) * 3) * MINUTE;
    const base = {
      last, age, ageAtLast, stale, ...engagementStats(post.engagement, last?.views),
      gains: { m15: null, h1: null, h6: null, h24: null }
    };
    if (!last) return {
      ...base, signal: 'Collecting', lifetime: null, pace: null, vsAverage: null,
      trend: null, peak: null, firstHour: null, firstDay: null, projection: null, series: []
    };

    // Creation time gives a lifetime average. Live pace and gains need actual observations.
    const list = samples.map(asPoint);
    const lifetime = ageAtLast === null ? null : { rate: (last.views / ageAtLast) * HOUR, rounded: Boolean(last.spread) };
    const pace = native ? native.pace : velocity(list, last.t);
    const vsAverage = pace && lifetime?.rate > 0 ? pace.rate / lifetime.rate : null;
    const change = native ? native.trend : trend(list, last.t);
    const history = series(list);
    const firm = history.filter(point => point.firm && point.span <= 2 * HOUR);
    const peakPoint = firm.reduce((best, point) => (!best || point.rate > best.rate ? point : best), null);
    const peak = peakPoint && { rate: peakPoint.rate, t: peakPoint.t, age: ageAtLast === null ? null : peakPoint.t - createdAt };
    const firstHour = ageAtLast >= HOUR ? viewsAt(list, createdAt + HOUR) : null;
    const firstDay = ageAtLast >= DAY ? viewsAt(list, createdAt + DAY) : null;
    for (const [key, span] of Object.entries({ m15: 15 * MINUTE, h1: HOUR, h6: 6 * HOUR, h24: DAY })) {
      const start = viewsAt(list, last.t - span, Math.min(span, 45 * MINUTE));
      if (start !== null) base.gains[key] = Math.max(0, last.views - start);
    }

    // Rough 24h landing spot: current pace fading with a half-life read from the trend (1h–12h).
    let projection = null;
    if (!stale && pace && pace.err <= 0.5 * pace.rate && ageAtLast !== null && ageAtLast < DAY) {
      let halfLife = 6;
      const usable = change && change.clear !== false;
      if (usable && change.recent > 0 && change.recent < change.prior) {
        halfLife = Math.log(2) / (Math.log(change.prior / change.recent) / (native ? 0.25 : 0.75));
      } else if (usable && change.change > 0) {
        halfLife = 12;
      }
      halfLife = Math.min(12, Math.max(1, halfLife));
      const k = Math.log(2) / halfLife;
      const remaining = (24 * HOUR - ageAtLast) / HOUR;
      projection = { views: last.views + pace.rate * (1 - Math.exp(-k * remaining)) / k, halfLife };
    }

    let signal = 'Collecting';
    if (stale) signal = 'Stale';
    else if (ageAtLast !== null && ageAtLast < 15 * MINUTE) signal = 'New';
    else if (pace && (native || pace.err <= 0.5 * pace.rate)) {
      const low = Math.max(0, pace.rate - pace.err);
      if (low >= (settings.breakout ?? DEFAULT_SETTINGS.breakout)) signal = 'Surging';
      else if (change && change.clear !== false && change.change >= 0.2) signal = 'Rising';
      else if (change && change.clear !== false && change.change <= -0.25) signal = 'Cooling';
      else if (pace.rate + pace.err < Math.max(3, (lifetime?.rate || 0) * 0.05)) signal = 'Quiet';
      else signal = 'Steady';
    }

    return {
      ...base, signal, lifetime, pace, vsAverage, trend: change, peak,
      firstHour, firstDay, projection, series: history
    };
  }

  function formatRate(value) {
    if (!Number.isFinite(value)) return '—';
    return value >= 10_000 ? compactNumber.format(value) : wholeNumber.format(value);
  }

  function formatCount(value) {
    if (!Number.isFinite(value)) return '—';
    return value >= 100_000 ? compactNumber.format(value) : wholeNumber.format(value);
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms)) return '—';
    const minutes = Math.max(0, Math.round(ms / MINUTE));
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return minutes % 60 && hours < 10 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    return hours % 24 && days < 3 ? `${days}d ${hours % 24}h` : `${days}d`;
  }

  return {
    MINUTE, HOUR, DAY, DEFAULT_SETTINGS,
    handle, xUrl, postLink, profileLink, snowflakeTime, count, labeledCount, engagement, engagementStats,
    recordSample, addReading, repair, metrics, isSurging, cleanNative, paceChart, formatRate, formatCount, formatDuration
  };
})();

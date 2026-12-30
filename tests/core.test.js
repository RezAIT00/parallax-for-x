const test = require('node:test');
const assert = require('node:assert/strict');
require('../extension/core.js');

const {
  MINUTE, HOUR, DAY, DEFAULT_SETTINGS, count, labeledCount, engagement, engagementStats,
  addReading, recordSample, metrics, handle, snowflakeTime, postLink
} = globalThis.ViewPulse;
const createdAt = Date.UTC(2026, 9, 1);
const sample = (minute, views, spread = 0) => ({ t: createdAt + minute * MINUTE, views, spread });
const measure = (samples, options = {}) => metrics(
  { samples, createdAt, engagement: options.engagement },
  samples.at(-1).t + (options.delay || 0), options.settings
);

test('defaults show view counts and turn analytics on', () => {
  assert.equal(DEFAULT_SETTINGS.showViews, true);
  assert.equal(DEFAULT_SETTINGS.analytics, true);
  assert.equal(DEFAULT_SETTINGS.showEngagement, false);
});

test('identifies X status URLs and recovers the original timestamp without losing ID precision', () => {
  const id = String((BigInt(createdAt - 1288834974657) << 22n) + 129n);
  assert.equal(snowflakeTime(id), createdAt);
  assert.equal(handle('  @An_Account '), 'an_account');
  assert.deepEqual(postLink('/User/status/' + id + '/photo/1', 'https://x.com/'), { handle: 'user', id });
  assert.equal(postLink('https://example.com/User/status/' + id), null);
  assert.equal(postLink('https://x.com.example.com/User/status/' + id), null);
});

test('reads exact and rounded quantities and their displayed precision', () => {
  for (const value of ['1,234,567', '1.234.567', '1\u202f234\u202f567', "1'234'567"]) {
    assert.deepEqual(count(value), { views: 1234567, spread: 0 });
  }
  assert.deepEqual(count('1,2 K'), { views: 1200, spread: 50 });
  assert.deepEqual(count('2.54M'), { views: 2540000, spread: 5000 });
  assert.deepEqual(labeledCount('4 likes, 0 views'), { views: 0, spread: 0 });
  assert.deepEqual(labeledCount('7 replies, 1.1B impressions'), { views: 1100000000, spread: 50000000 });
  for (const bad of ['-1', '', '1.1', '1.234,567', '1e5', '9007199254740992']) assert.equal(count(bad), null);
  assert.equal(labeledCount('4 likes'), null);
});

test('computes action counts, rates and totals from an action bar label', () => {
  const label = '1 reply, 2 Reposts, 3 quotes, 1.2K likes, 4 bookmarks, 10,000 views';
  const actions = engagement(label);
  const result = measure([sample(50, 10000)], { engagement: actions });
  assert.deepEqual(result.engagement, { replies: 1, reposts: 2, quotes: 3, likes: 1200, bookmarks: 4 });
  assert.equal(result.interactions, 1206);
  assert.equal(result.interactionRate, 0.1206);
  assert.equal(result.engagements, 1210);
  assert.equal(result.engagementRate, 0.121);
  assert.equal(result.rates.likes, 0.12);
  assert.equal(result.rates.bookmarks, 0.0004);
});

test('distinguishes missing actions, genuine zeros, invalid inputs and zero denominators', () => {
  assert.equal(engagement('100 views'), null);
  const missing = engagementStats({ likes: -2, shares: 10, replies: '7' }, 100);
  assert.equal(missing.engagements, null);
  assert.equal(missing.engagementRate, null);
  assert.equal(missing.rates.likes, null);
  const zero = engagementStats({ likes: 0 }, 50);
  assert.equal(zero.engagementRate, 0);
  assert.equal(zero.rates.likes, 0);
  assert.equal(zero.rates.replies, null);
  const saved = engagementStats({ bookmarks: 2 }, 0);
  assert.equal(saved.interactions, null);
  assert.equal(saved.engagements, 2);
  assert.equal(saved.engagementRate, null);
  assert.equal(saved.rates.bookmarks, null);
});

test('a first observation supplies lifetime speed, never live speed, surge or projection', () => {
  const one = measure([sample(60, 8000)]);
  assert.equal(one.firstHour, 8000);
  assert.equal(one.lifetime.rate, 8000);
  assert.equal(one.pace, null);
  assert.equal(one.signal, 'Collecting');
  assert.equal(one.peak, null);
  assert.equal(one.projection, null);
  assert.equal(one.gains.h1, null);
  assert.equal(measure([sample(60, 8000), sample(69, 9000)]).pace, null);
  assert.equal(measure([sample(60, 8000), sample(70, 9000)]).pace.rate, 6000);
});

test('tracks cumulative gains, first-hour and first-day milestones and lifetime comparisons', () => {
  const result = measure([
    sample(60, 100), sample(360, 500), sample(1140, 1000), sample(1440, 1500),
    sample(1470, 1600), sample(1485, 1650), sample(1500, 1700)
  ]);
  assert.deepEqual(result.gains, { m15: 50, h1: 200, h6: 700, h24: 1600 });
  assert.equal(result.firstHour, 100);
  assert.equal(result.firstDay, 1500);
  assert.equal(result.pace.rate, 200);
  assert.equal(result.vsAverage, 200 / (1700 / 25));
  assert.equal(result.projection, null);
});

test('interpolates close observations without filling in long unobserved gaps', () => {
  const result = measure([sample(50, 100), sample(70, 140), sample(110, 240), sample(120, 260)]);
  assert.equal(result.firstHour, 120);
  assert.equal(result.gains.h1, 140);
  assert.equal(result.gains.m15, null);
  assert.equal(result.gains.h6, null);
  assert.equal(measure([sample(5, 2), sample(120, 200)]).firstHour, null);
});

test('uses the recent half hour against the prior hour and avoids comparing against zero', () => {
  const rising = measure([sample(10, 10), sample(70, 110), sample(100, 210)]);
  assert.equal(rising.trend.change, 1);
  assert.equal(rising.signal, 'Rising');
  assert.equal(rising.peak.rate, 200);
  assert.ok(rising.projection.views > 210 && rising.projection.views < 210 + 200 * 24);
  assert.equal(measure([sample(10, 10), sample(70, 110), sample(100, 120)]).signal, 'Cooling');
  assert.equal(measure([sample(10, 10), sample(70, 10), sample(100, 120)]).trend, null);
});

test('stale readings retain history without triggering live surge alerts or forecasts', () => {
  const samples = [sample(10, 10), sample(30, 1010)];
  assert.equal(measure(samples).signal, 'Surging');
  const stale = measure(samples, { delay: 8 * MINUTE });
  assert.equal(stale.signal, 'Stale');
  assert.equal(stale.stale, true);
  assert.equal(stale.projection, null);
  assert.equal(stale.pace.rate, 3000);
  assert.equal(measure(samples, { delay: 8 * MINUTE, settings: { interval: 5 } }).stale, false);
});

test('rounded readings contribute uncertainty even between exact observations', () => {
  const middle = measure([sample(10, 980), sample(15, 1000, 50), sample(40, 1100)]);
  assert.ok(middle.pace.err > 0);
  const rounded = measure([sample(10, 10000, 500), sample(30, 11000, 500)]);
  assert.equal(rounded.pace.err, 3000);
  assert.equal(rounded.signal, 'Collecting');
  assert.equal(rounded.projection, null);
  assert.equal(rounded.peak, null);
});

test('overlapping rounded readings do not replace exact counts or mask a real drop', () => {
  const first = sample(1, 1200, 50);
  const exact = recordSample([first], sample(3, 1180));
  assert.equal(exact.at(-1).views, 1180);
  assert.equal(first.views, 1200);
  const next = recordSample([sample(1, 1230)], sample(3, 1200, 50));
  assert.equal(next.at(-1).views, 1230);
  assert.equal(addReading(next, null, sample(5, 1220)).pending.views, 1220);
  const finer = recordSample([sample(1, 2000, 500)], sample(3, 1600, 50));
  assert.equal(finer.at(-1).views, 1600);
});

test('requires independent confirmation of large jumps and drops, and ignores late samples', () => {
  const samples = [sample(1, 10), sample(5, 100)];
  const spike = addReading(samples, null, sample(6, 5000));
  assert.equal(spike.samples, samples);
  assert.equal(spike.pending.views, 5000);
  assert.deepEqual(addReading(samples, spike.pending, sample(4, 80)), spike);
  assert.equal(addReading(samples, spike.pending, sample(7, 5010)).samples.at(-1).views, 5010);
  const low = addReading(samples, null, sample(6, 40));
  const fixed = addReading(samples, low.pending, sample(7, 45));
  assert.deepEqual(fixed.samples.map(s => s.views), [10, 40, 45]);
  assert.equal(fixed.pending, null);
});

test('bounds retained history while preserving the latest observations', () => {
  const history = Array.from({ length: 1200 }, (_, i) => sample(i * 20, i));
  const retained = recordSample(history, sample(24000, 1200));
  assert.ok(retained.length <= 1000);
  assert.ok(retained.at(-1).t - retained[0].t <= 14 * DAY);
  assert.equal(retained.at(-1).views, 1200);
  assert.equal(retained.at(-1).t - retained.at(-2).t, HOUR / 3);
});

test('fast toolbar signal and lazy chart match the full dashboard', () => {
  for (const age of [5, 15, 90, 900]) {
    for (const delay of [0, 10]) {
      for (const spread of [0, 500, 10000]) {
        const samples = Array.from({ length: age }, (_, i) => sample(i + 1, (i+1)*50, spread));
        const post = { samples, createdAt };
        const now = createdAt + (age + delay) * MINUTE;
        const result = metrics(post, now);
        assert.equal(ViewPulse.isSurging(post, now), result.signal === 'Surging');
        assert.deepEqual(ViewPulse.paceChart(post, now).points, result.series);
      }
    }
  }
});

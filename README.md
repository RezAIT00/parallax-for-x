# Parallax for X

Parallax restores missing view counts on X and tracks how your own posts are doing, stored only in your browser. Independent project, unaffiliated with X. This build is for desktop Chrome and Opera GX.

## Install or update

For the existing Opera GX installation, open `opera://extensions`, reload the unpacked extension, and refresh any open X tabs. Existing X View Pulse history stays in the same extension. Version 3.1 turns personal analytics on, once, even if it was off before. Switch it off in Settings and it stays off. Start tracking separately if you want timed refreshes.

For a new installation, extract the release ZIP to a permanent folder and open **START HERE.html**. Or by hand: visit `chrome://extensions` or `opera://extensions`, enable Developer mode, select **Load unpacked** and choose the directory containing manifest.json. Pin Parallax and refresh X. Loading a different folder creates a separate installation with separate storage.

## Use

- Hover over a restored total for the full count when available. If X only exposes a rounded count, treat it as approximate. Posts without accessible counts are skipped.
- Analytics is on from the start. Sign into X and visit your profile.
- For an instant up or down answer, click the views/hr badge on your post, or the wave icon in the popup. That opens X's own chart for the post, which needs X Premium. Parallax copies the numbers that page loads and never requests them itself. The answer covers that post and lasts about 20 minutes after the page last updated. If automatic account detection fails, enter the handle in Settings.
- Use **Start tracking** to open a pinned profile tab. It periodically reloads while the browser runs. Only posts visible to the extension can be measured. Scrolling through your timeline can add more. Pausing stops timed refreshes. Disable analytics to stop collecting while browsing.
- Open the comparison report from the popup to compare up to three posts by age. Deselect a post before replacing it. The date filter uses publication time. Search filters the whole table, summary and CSV. Columns controls both table and export. The chart time window only changes the graph.
- The JSON export includes all saved accounts. CSV includes the filtered rows for the selected account. Keep both files private. Clear history affects every handle. Disable analytics before clearing to prevent new readings as you browse.

## Reading the numbers

Views count impressions, which can include repeat views. They do not measure unique people. Lifetime average divides views by hours since publication. Live pace needs observations at least ten minutes apart, or X's chart, where it covers the last 15 minutes and the trend compares the 15 before. Older readings can become stale. Gains use the last saved reading and interpolate nearby observations when possible. Missing coverage produces a dash. Peak is the strongest measured pace within retained history. A 24-hour forecast extrapolates recent pace with decay and can change substantially.

Engagement rate divides available likes, replies, reposts, quotes and bookmarks by views. Missing counters can lower the reported total. The summary averages available post rates equally. A single person can perform several actions. These are local estimates and can differ from X's own analytics.

## Verification

Run from the project root with Node, Python, Playwright for Python and Playwright Chromium installed.

    node --test tests/core.test.js tests/worker.test.js tests/native.test.mjs tests/default-on.test.mjs
    python test.py
    python smoke.py
    python package_release.py

Tests create isolated browser profiles and synthetic X data. Screenshots under screens use fictional data. No production credentials are needed. The release script writes the ZIP for friends to `dist`.

Before submitting to either store, verify signed-in timelines, account switching, settings, and pinned refreshes on desktop Chrome and Opera GX. Review the listing, host the privacy notice with a publisher contact, and complete each store's submission disclosures. X can change its rendering and data formats independently of this extension.

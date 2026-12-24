'use strict';
// "Is there a newer version?" The answer comes from the latest GitHub release's tag (v0.1.9).
// Only the number is used: nothing is downloaded or run.
const REPO = 'aapatre/cinegones-watchparty';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE_URL = `https://github.com/${REPO}/releases/latest`;

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());
  return m ? m.slice(1).map(Number) : null;
}

function isNewer(latest, current) {
  const a = parse(latest);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

async function check(current, fetchFn = fetch) {
  try {
    const res = await fetchFn(API_URL, {
      headers: { 'User-Agent': 'CineGones', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) return { ok: true, current, newer: false }; // no release published yet
    if (!res.ok) return { ok: false, current };
    const tag = String((await res.json()).tag_name || '');
    if (!parse(tag)) return { ok: false, current };
    return { ok: true, current, latest: tag.replace(/^v/, ''), newer: isNewer(tag, current) };
  } catch {
    return { ok: false, current }; // offline, blocked or an odd answer: never bother the user
  }
}

module.exports = { check, isNewer, API_URL, PAGE_URL };

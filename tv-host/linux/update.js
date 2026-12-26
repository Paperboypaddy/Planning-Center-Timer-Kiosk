'use strict';

// Offers newer GitHub releases in Settings. A systemd unit installs them; this
// module only compares versions.
const IDLE = { state: 'idle', progress: null, message: '', version: null, updatedAt: null };
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function parseVersion(text) {
  const match = VERSION.exec(String(text || '').trim());
  return match && { numbers: match.slice(1, 4).map(Number), prerelease: match[4]?.split('.') || null };
}

// SemVer order. Versions are dates, for example 2026.8.5-beta.2. A release
// ranks above its own betas. Unreadable versions compare as equal.
function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i += 1) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] < b.numbers[i] ? -1 : 1;
  if (!a.prerelease || !b.prerelease) return (a.prerelease ? 0 : 1) - (b.prerelease ? 0 : 1);
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const x = a.prerelease[i], y = b.prerelease[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const numeric = [x, y].map(part => /^\d+$/.test(part));
    if (numeric[0] && numeric[1]) return Number(x) < Number(y) ? -1 : 1;
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

const releasesUrl = repo => `https://github.com/${repo}/releases`;

// Betas are offered only when Settings asks for them.
async function getUpdateInfo({ repo, version, includePrereleases = false, fetch = globalThis.fetch }) {
  const none = { version, latestVersion: null, updateAvailable: false, releaseUrl: null, publishedAt: null };
  const response = await fetch(`https://api.github.com/repos/${repo}/releases` + (includePrereleases ? '?per_page=20' : '/latest'),
    { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'planningcenter-timer-kiosk' } });
  if (response.status === 404) return none;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  const json = await response.json();
  // The first entry may be an unrelated app tag or an older maintenance
  // release. Only offer versions the Linux updater accepts.
  let best = none;
  for (const release of Array.isArray(json) ? json : [json]) {
    const tag = release?.tag_name;
    if (release?.draft || typeof tag !== 'string' || tag.trim() !== tag) continue;
    const latest = tag.replace(/^v/, '');
    const parsed = parseVersion(tag);
    if (!parsed || latest.length > 64 || parsed.prerelease?.some(part => !/^[0-9A-Za-z]+$/.test(part))) continue;
    const prerelease = !!(release.prerelease || parsed.prerelease);
    if (prerelease && !includePrereleases) continue;
    if (best.latestVersion && compareVersions(latest, best.latestVersion) <= 0) continue;
    best = { version, latestVersion: latest, updateAvailable: compareVersions(latest, version) > 0,
      releaseUrl: `${releasesUrl(repo)}/tag/${tag}`, publishedAt: release.published_at || null, prerelease };
  }
  return best;
}

// The updater runs as root and writes its progress where the app can only read.
function readProgress(text) {
  try { return { ...IDLE, ...JSON.parse(text) }; } catch { return { ...IDLE }; }
}

module.exports = { compareVersions, getUpdateInfo, readProgress, releasesUrl };

// Picks the Bioconductor release that goes with the user's R. Mirrors the
// build-time rule, without pkgcache, for apps that choose at first launch.
const { compareVersions } = require('./utils');

const CONFIG_URL = 'https://bioconductor.org/config.yaml';

function scalar(yamlText, key) {
  const m = yamlText.match(new RegExp(`^${key}:\\s*"?([\\d.]+)"?\\s*$`, 'm'));
  return m ? m[1] : null;
}

function parseBiocConfig(yamlText) {
  const text = String(yamlText || '').replace(/\r/g, '');
  const release = scalar(text, 'release_version');
  const devel = scalar(text, 'devel_version');
  const block = text.match(/^r_ver_for_bioc_ver:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m);
  if (!block) return [];

  const rows = [];
  for (const line of block[1].split('\n')) {
    const m = line.match(/^\s+"?(\d+\.\d+)"?\s*:\s*"?(\d+\.\d+)"?\s*(?:#.*)?$/);
    if (m) rows.push({ release: m[1], r_version: m[2] });
  }
  return rows
    .map((row) => {
      let status = 'out-of-date';
      if (release && row.release === release) status = 'release';
      else if (devel && row.release === devel) status = 'devel';
      else if (devel && compareVersions(row.release, devel) > 0) status = 'future';
      return { ...row, status };
    })
    .sort((a, b) => compareVersions(a.release, b.release));
}

function pickBiocRelease(rVersion, table, installedBiocVersion) {
  if (!rVersion) return null;
  const rMinor = String(rVersion).split('.').slice(0, 2).join('.');
  const fits = (table || []).filter((r) => r.r_version === rMinor && r.status !== 'future');

  const installed = installedBiocVersion
    ? String(installedBiocVersion).split('.').slice(0, 2).join('.')
    : null;
  const kept = installed && fits.find((r) => r.release === installed);
  if (kept) return { release: kept.release, devel: kept.status === 'devel' };

  for (const status of ['release', 'out-of-date', 'devel']) {
    const found = fits
      .filter((r) => r.status === status)
      .sort((a, b) => compareVersions(b.release, a.release))[0];
    if (found) return { release: found.release, devel: status === 'devel' };
  }
  return null;
}

// The error for an app that needs Bioconductor when pickBiocRelease() found
// no release for the user's R, or when that R's version could not be read.
function noBiocReleaseMessage(rVersion) {
  if (!rVersion) {
    return 'This app needs Bioconductor packages, but it could not read the version of R, so it cannot tell which Bioconductor release to install from. Check that R starts on this computer, or ask the developer.';
  }
  return `This app needs Bioconductor packages, but Bioconductor has no release for R ${rVersion}. Install an R version that Bioconductor supports, or ask the developer.`;
}

// The release in a bioconductor.org repository address, or null for other
// addresses. Matches is_bioc_repo_url() on the R side.
function biocRepoRelease(url) {
  const m = String(url).match(/^https?:\/\/(www\.)?bioconductor\.org\/packages\/(\d+\.\d+)\//);
  return m ? m[2] : null;
}

// The release in a list of repository addresses: that of the first
// bioconductor.org address, or null when there is none.
function reposBiocRelease(repos) {
  return repos.map(biocRepoRelease).find(Boolean) || null;
}

// The packages to install: the missing ones, with BiocVersion first when
// they come from a Bioconductor `release` that the library's BiocVersion
// (`installed`, null for none) is not from, and it is not among them yet.
// BiocVersion records the release in the library, so one library does not
// mix releases.
function withBiocVersion(missing, release, installed) {
  return release && installed !== release && !missing.includes('BiocVersion')
    ? ['BiocVersion', ...missing]
    : missing;
}

function biocRepoUrls(release) {
  const base = `https://bioconductor.org/packages/${release}`;
  return [`${base}/bioc`, `${base}/data/annotation`, `${base}/data/experiment`];
}

async function fetchBiocTable(fallback, { timeoutMs = 10000 } = {}) {
  try {
    const res = await fetch(CONFIG_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return fallback;
    const table = parseBiocConfig(await res.text());
    return table.length > 0 ? table : fallback;
  } catch (err) {
    return fallback;
  }
}

module.exports = {
  parseBiocConfig, pickBiocRelease, biocRepoUrls, biocRepoRelease, reposBiocRelease,
  withBiocVersion, fetchBiocTable, noBiocReleaseMessage
};

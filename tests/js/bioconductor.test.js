// tests/js/bioconductor.test.js
const test = require('node:test');
const assert = require('node:assert');
const {
  parseBiocConfig, pickBiocRelease, biocRepoUrls, biocRepoRelease, fetchBiocTable,
  noBiocReleaseMessage
} = require('../../inst/electron/backends/bioconductor');

const YAML = `
release_version: "3.24"
devel_version: "3.25"
r_ver_for_bioc_ver:
  "3.22": "4.5"
  "3.23": "4.6"
  "3.24": "4.6"
  "3.25": "4.7"
  "3.26": "4.7"
other_key:
  "9.9": "9.9"
`;

const TABLE = [
  { release: '3.22', r_version: '4.5', status: 'out-of-date' },
  { release: '3.23', r_version: '4.6', status: 'out-of-date' },
  { release: '3.24', r_version: '4.6', status: 'release' },
  { release: '3.25', r_version: '4.7', status: 'devel' }
];

test('parseBiocConfig reads releases and their R versions', () => {
  assert.deepStrictEqual(parseBiocConfig(YAML), [
    { release: '3.22', r_version: '4.5', status: 'out-of-date' },
    { release: '3.23', r_version: '4.6', status: 'out-of-date' },
    { release: '3.24', r_version: '4.6', status: 'release' },
    { release: '3.25', r_version: '4.7', status: 'devel' },
    { release: '3.26', r_version: '4.7', status: 'future' }
  ]);
  assert.deepStrictEqual(parseBiocConfig('nothing useful'), []);
});

test("pickBiocRelease prefers the release for the user's R", () => {
  assert.deepStrictEqual(pickBiocRelease('4.6.2', TABLE, null), { release: '3.24', devel: false });
});

test("pickBiocRelease keeps the release already installed when it suits the user's R", () => {
  assert.strictEqual(pickBiocRelease('4.6.2', TABLE, '3.23').release, '3.23');
  assert.strictEqual(pickBiocRelease('4.6.2', TABLE, '3.22').release, '3.24');
});

test('pickBiocRelease uses the newest out-of-date release when there is no current one', () => {
  const table = [
    { release: '3.22', r_version: '4.5', status: 'out-of-date' },
    { release: '3.21', r_version: '4.5', status: 'out-of-date' }
  ];
  assert.strictEqual(pickBiocRelease('4.5.0', table, null).release, '3.22');
});

test('pickBiocRelease uses devel when that is all there is', () => {
  assert.deepStrictEqual(pickBiocRelease('4.7.0', TABLE, null), { release: '3.25', devel: true });
});

test('pickBiocRelease returns null for an R without a release', () => {
  assert.strictEqual(pickBiocRelease('5.0.0', TABLE, null), null);
  assert.strictEqual(pickBiocRelease('4.6.2', [], null), null);
});

test('biocRepoUrls gives the three repositories of a release', () => {
  assert.deepStrictEqual(biocRepoUrls('3.24'), [
    'https://bioconductor.org/packages/3.24/bioc',
    'https://bioconductor.org/packages/3.24/data/annotation',
    'https://bioconductor.org/packages/3.24/data/experiment'
  ]);
});

test('biocRepoRelease reads the release of a bioconductor.org address', () => {
  assert.strictEqual(biocRepoRelease('https://bioconductor.org/packages/3.24/data/annotation'), '3.24');
  assert.strictEqual(biocRepoRelease('http://www.bioconductor.org/packages/3.22/bioc'), '3.22');
  assert.strictEqual(biocRepoRelease('https://cloud.r-project.org'), null);
  assert.strictEqual(biocRepoRelease('https://mirror.example/packages/3.24/bioc'), null);
});

test('fetchBiocTable reads the live table', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.strictEqual(url, 'https://bioconductor.org/config.yaml');
    return { ok: true, text: async () => YAML };
  });
  const table = await fetchBiocTable(TABLE);
  assert.strictEqual(table.length, 5);
});

test('fetchBiocTable falls back to the saved table', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.deepStrictEqual(await fetchBiocTable(TABLE), TABLE);
});

test('fetchBiocTable falls back when the answer has no table', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<html>' }));
  assert.deepStrictEqual(await fetchBiocTable(TABLE), TABLE);
});

test('noBiocReleaseMessage says when the version of R could not be read', () => {
  assert.match(noBiocReleaseMessage('5.0.0'), /no release for R 5\.0\.0/);
  for (const unread of [null, undefined]) {
    assert.match(noBiocReleaseMessage(unread), /could not read the version of R/);
    assert.doesNotMatch(noBiocReleaseMessage(unread), /R (null|undefined)/);
  }
  assert.strictEqual(pickBiocRelease(null, TABLE, null), null);
});

test('fetchBiocTable falls back to the saved table when bioconductor.org does not answer in time', async (t) => {
  // A server that never answers: the request ends only when its signal aborts.
  // Like a real request's open connection, a timer keeps Node running until
  // then, since the signal's own timer does not.
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve, reject) => {
    const open = setTimeout(() => {}, 60000);
    signal.addEventListener('abort', () => {
      clearTimeout(open);
      reject(signal.reason);
    });
  }));
  const started = Date.now();
  assert.deepStrictEqual(await fetchBiocTable(TABLE, { timeoutMs: 50 }), TABLE);
  assert.ok(Date.now() - started < 5000);
});

// tests/js/native-r.test.js
const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const NativeRBackend = require('../../inst/electron/backends/native-r').constructor;
const checker = require('../../inst/electron/backends/dependency-checker');

// Let pending callbacks and timers run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function until(condition) {
  for (let i = 0; i < 200 && !condition(); i++) await settle();
  assert.ok(condition(), 'waited too long');
}

const superseded = { code: 'START_SUPERSEDED' };

// A backend whose start() reaches the first-launch install without R: R
// answers the version check with `rVersion` (or fails when it is null), the
// dependency file is `manifest`, and each check of the library reports the
// next entry of `missing`, and records how many installs had finished. Each
// package install is recorded and waits until the test finishes it, or
// finishes on its own once `auto` is set.
function fakeStart(t, { manifest, missing, rVersion = '4.6.2' }) {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'native-r-lib-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));

  const fake = { installs: [], finished: 0, checks: [], statuses: [], auto: false };
  t.mock.method(checker, 'readPreferences', () => null);
  t.mock.method(checker, 'readManifest', () => manifest);
  t.mock.method(checker, 'checkMissingR', async () => {
    fake.checks.push(fake.finished);
    return missing[Math.min(fake.checks.length, missing.length) - 1];
  });
  t.mock.method(childProcess, 'execFileSync', (file, args) => {
    if (/BiocVersion/.test(args[1])) return '';
    if (rVersion === null) throw new Error('R did not start');
    return rVersion;
  });
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    const install = {
      pkg: (args[1].match(/loadNamespace\("([^"]+)"/) || [])[1],
      finish: () => {
        fake.finished++;
        callback(null, '', '');
      }
    };
    fake.installs.push(install);
    if (fake.auto) setImmediate(install.finish);
    return {};
  });

  const backend = new NativeRBackend();
  backend.findRscript = () => 'Rscript';
  backend.on('status', (status) => fake.statuses.push(status));
  fake.backend = backend;
  fake.lib = lib;
  fake.start = (config = {}) => backend.start({
    appPath: lib, port: 0, config: { app_slug: 'native-r-test', lib_path: lib, ...config }
  });
  fake.progress = (from = 0) => fake.statuses.slice(from)
    .filter((s) => s.phase === 'installing_packages')
    .map((s) => s.message);
  return fake;
}

const cranApp = {
  language: 'r', packages: ['a', 'b', 'c'], repos: ['https://cloud.r-project.org']
};

test('a stopped start installs no more packages and reports nothing more', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a', 'b', 'c']] });
  const started = fake.start();
  await until(() => fake.installs.length === 1);
  assert.deepStrictEqual(fake.progress(), ['Installing a...']);

  fake.backend.stop();
  const after = fake.statuses.length;
  fake.auto = true;
  fake.installs[0].finish();

  await assert.rejects(started, superseded);
  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['a']);
  assert.deepStrictEqual(fake.progress(after), []);
});

test('a start stopped during an install the user confirmed installs no more packages', async (t) => {
  const saved = t.mock.method(checker, 'savePreferences', () => {});
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a', 'b', 'c']] });
  const started = fake.start({ prompt_before_install: true });
  await until(() => fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  fake.backend.emit('install-packages', { libPath: fake.lib });
  await until(() => fake.installs.length === 1);
  assert.strictEqual(saved.mock.callCount(), 1);

  fake.backend.stop();
  await assert.rejects(started, superseded);
  const after = fake.statuses.length;
  fake.auto = true;
  fake.installs[0].finish();
  await settle();

  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['a']);
  assert.deepStrictEqual(fake.progress(after), []);
});

test('a start waits for the install another start is running into its library', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a', 'b', 'c'], ['b', 'c']] });
  const first = fake.start();
  await until(() => fake.installs.length === 1);

  // Back to the launcher, then an app that shares the library.
  fake.backend.stop();
  const second = fake.start();
  await settle();
  assert.deepStrictEqual(fake.checks, [0]);
  assert.strictEqual(fake.installs.length, 1);

  fake.installs[0].finish();
  await assert.rejects(first, superseded);
  await until(() => fake.installs.length === 2);
  // The second start checked the library once the first install had ended.
  assert.deepStrictEqual(fake.checks, [0, 1]);
  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['a', 'b']);

  fake.backend.stop();
  fake.auto = true;
  fake.installs[1].finish();
  await assert.rejects(second, superseded);
});

test('an R whose version cannot be read gets a Bioconductor error that says so', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const fake = fakeStart(t, {
    rVersion: null,
    missing: [['Biostrings']],
    manifest: {
      language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org'],
      bioconductor: {
        per_user: true,
        releases: [{ release: '3.24', r_version: '4.6', status: 'release' }]
      }
    }
  });

  await assert.rejects(fake.start(), (err) => {
    assert.match(err.message, /could not read the version of R/);
    assert.doesNotMatch(err.message, /R (null|undefined)/);
    return true;
  });
  const shown = fake.statuses.find((s) => s.phase === 'install_error');
  assert.match(shown.message, /could not read the version of R/);
  assert.strictEqual(fake.installs.length, 0);
});

test('readBiocVersion gives R 30 seconds and treats a timeout as no BiocVersion', (t) => {
  let options;
  t.mock.method(childProcess, 'execFileSync', (file, args, opts) => {
    options = opts;
    const err = new Error('spawnSync Rscript ETIMEDOUT');
    err.code = 'ETIMEDOUT';
    throw err;
  });
  const warn = t.mock.method(console, 'warn', () => {});

  assert.strictEqual(new NativeRBackend().readBiocVersion('Rscript', '/tmp/lib'), null);
  assert.strictEqual(options.timeout, 30000);
  assert.strictEqual(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /BiocVersion.*30 seconds/);
});

test('readBiocVersion reads the release of the installed BiocVersion', (t) => {
  t.mock.method(childProcess, 'execFileSync', () => '3.24');
  assert.strictEqual(new NativeRBackend().readBiocVersion('Rscript', null), '3.24');
});

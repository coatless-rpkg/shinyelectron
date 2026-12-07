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

// Mock a method for test `t`, or give the mock already made for `t` a new
// implementation. Mocking one method twice in a test would leave the first
// mock in place after the test: node:test restores mocks in the order they
// were made.
const testMocks = new WeakMap();
function mockMethod(t, object, name, implementation) {
  if (!testMocks.has(t)) testMocks.set(t, []);
  const made = testMocks.get(t).find((m) => m.object === object && m.name === name);
  if (made) {
    made.mock.mock.mockImplementation(implementation);
    return made.mock;
  }
  const mock = t.mock.method(object, name, implementation);
  testMocks.get(t).push({ object, name, mock });
  return mock;
}

// A backend whose start() reaches the first-launch install without R: R
// answers the version check with `rVersion` (or fails when it is null), and
// the BiocVersion read with `biocVersion`, the dependency file is
// `manifest`, and each check of the library reports the next entry of
// `missing`, and records how many installs had finished. Each package
// install is recorded and waits until the test finishes it, or finishes on
// its own once `auto` is set.
function fakeStart(t, { manifest, missing, rVersion = '4.6.2', biocVersion = null }) {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'native-r-lib-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));

  const fake = {
    installs: [], finished: 0, checks: [], statuses: [], auto: false, biocReads: 0
  };
  mockMethod(t, checker, 'readPreferences', () => null);
  mockMethod(t, checker, 'readManifest', () => manifest);
  mockMethod(t, checker, 'checkMissingR', async () => {
    fake.checks.push(fake.finished);
    return missing[Math.min(fake.checks.length, missing.length) - 1];
  });
  mockMethod(t, childProcess, 'execFileSync', () => {
    if (rVersion === null) throw new Error('R did not start');
    return rVersion;
  });
  mockMethod(t, childProcess, 'execFile', (file, args, options, callback) => {
    if (args[0] === '-e' && /BiocVersion/.test(args[1])) {
      fake.biocReads++;
      setImmediate(() => callback(null, biocVersion || '', ''));
      return {};
    }
    const code = fs.readFileSync(args[0], 'utf8');
    const install = {
      rscript: file,
      pkg: (code.match(/loadNamespace\("([^"]+)"/) || [])[1],
      repos: (code.match(/r <- c\(([^)]*)\)/) || [])[1],
      done: false,
      finish: () => {
        if (install.done) return;
        install.done = true;
        fake.finished++;
        callback(null, '', '');
      }
    };
    fake.installs.push(install);
    if (fake.auto) setImmediate(install.finish);
    return {};
  });

  // An Rscript that does not exist, so a start that gets as far as starting
  // the server fails there instead of starting R.
  const backend = new NativeRBackend();
  backend.findRscript = () => path.join(lib, 'no-Rscript-here');
  backend.on('status', (status) => fake.statuses.push(status));
  fake.backend = backend;
  fake.lib = lib;
  // A test that fails part way leaves nothing waiting or installing.
  t.after(() => {
    backend.stop();
    fake.auto = true;
    for (const install of fake.installs) install.finish();
  });
  fake.start = (config = {}) => backend.start({
    appPath: lib, port: 0, config: { app_slug: 'native-r-test', lib_path: lib, ...config }
  });
  fake.progress = (from = 0) => fake.statuses.slice(from)
    .filter((s) => s.phase === 'installing_packages')
    .map((s) => s.message);
  fake.waiting = () => fake.statuses
    .filter((s) => s.message === 'Waiting for another install into this library to finish...');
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
  // The progress screen says what the start is waiting for.
  assert.strictEqual(fake.waiting().length, 1);
  assert.strictEqual(fake.waiting()[0].phase, 'checking_packages');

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

const bioc324 = [
  'https://bioconductor.org/packages/3.24/bioc',
  'https://bioconductor.org/packages/3.24/data/annotation',
  'https://bioconductor.org/packages/3.24/data/experiment'
];
const systemBiocApp = {
  language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org'],
  bioconductor: {
    per_user: true,
    releases: [
      { release: '3.23', r_version: '4.6', status: 'out-of-date' },
      { release: '3.24', r_version: '4.6', status: 'release' }
    ]
  }
};

// The packages a start installs, finishing each install at once. The start
// then fails to start the server, since its Rscript does not exist.
async function installsOf(fake) {
  fake.auto = true;
  await assert.rejects(fake.start());
  assert.ok(!fake.statuses.some((s) => s.phase === 'install_error'));
  return fake.installs;
}

test('a system app that installs Bioconductor packages installs BiocVersion first, from the same release', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const fake = fakeStart(t, { manifest: systemBiocApp, missing: [['Biostrings']] });
  const installs = await installsOf(fake);
  assert.deepStrictEqual(installs.map((i) => i.pkg), ['BiocVersion', 'Biostrings']);
  for (const install of installs) {
    assert.ok(install.repos.includes(`"${bioc324[0]}"`), install.repos);
  }
});

test('a system app keeps the BiocVersion its library has and installs only what is missing', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const fake = fakeStart(t, {
    manifest: systemBiocApp, missing: [['Biostrings']], biocVersion: '3.23'
  });
  const installs = await installsOf(fake);
  assert.deepStrictEqual(installs.map((i) => i.pkg), ['Biostrings']);
  assert.ok(installs[0].repos.includes('/packages/3.23/bioc'), installs[0].repos);
});

test('an auto-download app with Bioconductor addresses installs BiocVersion from their release', async (t) => {
  const manifest = {
    language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org', ...bioc324]
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']] });
  assert.deepStrictEqual((await installsOf(fake)).map((i) => i.pkg), ['BiocVersion', 'Biostrings']);

  const again = fakeStart(t, { manifest, missing: [['Biostrings']], biocVersion: '3.24' });
  assert.deepStrictEqual((await installsOf(again)).map((i) => i.pkg), ['Biostrings']);
});

test('a CRAN-only app does not look for BiocVersion', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a']] });
  assert.deepStrictEqual((await installsOf(fake)).map((i) => i.pkg), ['a']);
  assert.strictEqual(fake.biocReads, 0);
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

test('readBiocVersion gives R 30 seconds and treats a timeout as no BiocVersion', async (t) => {
  let options;
  t.mock.method(childProcess, 'execFile', (file, args, opts, callback) => {
    options = opts;
    // How execFile reports an R it stopped at the time limit.
    const err = Object.assign(new Error('Command failed: Rscript'), { killed: true, signal: 'SIGTERM', code: null });
    setImmediate(() => callback(err, '', ''));
    return {};
  });
  const warn = t.mock.method(console, 'warn', () => {});

  assert.strictEqual(await new NativeRBackend().readBiocVersion('Rscript', '/tmp/lib'), null);
  assert.strictEqual(options.timeout, 30000);
  assert.strictEqual(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /BiocVersion.*30 seconds/);
});

test('readBiocVersion gives no timeout warning for an R that writes more than it may', {
  skip: process.platform === 'win32' ? 'the stand-in for R is a shell script' : false
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioc-loud-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in R that writes 2 MB, past what execFile keeps.
  const rscript = path.join(dir, 'Rscript');
  fs.writeFileSync(rscript, '#!/bin/sh\nhead -c 2097152 /dev/zero | tr "\\0" x\necho 3.24\n', { mode: 0o755 });
  const warn = t.mock.method(console, 'warn', () => {});
  assert.strictEqual(await new NativeRBackend().readBiocVersion(rscript, null), null);
  assert.strictEqual(warn.mock.callCount(), 0);
});

test('readBiocVersion gives R no input to wait for', {
  skip: process.platform === 'win32' ? 'the stand-in for R is a shell script' : false
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioc-stdin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in R that reads all its input before it answers.
  const rscript = path.join(dir, 'Rscript');
  fs.writeFileSync(rscript, '#!/bin/sh\ncat > /dev/null\necho 3.24\n', { mode: 0o755 });
  t.mock.method(console, 'warn', () => {});
  assert.strictEqual(await new NativeRBackend().readBiocVersion(rscript, null, { timeoutMs: 5000 }), '3.24');
});

test('readBiocVersion reads the release of the installed BiocVersion', async (t) => {
  t.mock.method(childProcess, 'execFile', (file, args, opts, callback) => {
    setImmediate(() => callback(null, '3.24', ''));
    return {};
  });
  assert.strictEqual(await new NativeRBackend().readBiocVersion('Rscript', null), '3.24');
});

test('readBiocVersion leaves the main process free while R runs', {
  skip: process.platform === 'win32' ? 'the stand-in for R is a shell script' : false
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioc-slow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rscript = path.join(dir, 'Rscript');
  fs.writeFileSync(rscript, '#!/bin/sh\nsleep 1\necho 3.24\n', { mode: 0o755 });
  let ticked = false;
  setTimeout(() => { ticked = true; }, 50);
  const read = new NativeRBackend().readBiocVersion(rscript, null);
  assert.strictEqual(await read, '3.24');
  // A timer that came due while R ran has fired before the answer.
  assert.ok(ticked);
});

test('a system app reads the BiocVersion of its library while it fetches the release table', async (t) => {
  // The table is fetched until the library has been read, or for a second.
  let readWhileFetching = false;
  t.mock.method(globalThis, 'fetch', () => new Promise((resolve, reject) => {
    const started = Date.now();
    const look = () => {
      if (fake.biocReads > 0) readWhileFetching = true;
      if (readWhileFetching || Date.now() - started > 1000) reject(new Error('offline'));
      else setTimeout(look, 10);
    };
    look();
  }));
  const fake = fakeStart(t, { manifest: systemBiocApp, missing: [['Biostrings']] });
  const installs = await installsOf(fake);
  assert.ok(readWhileFetching);
  assert.deepStrictEqual(installs.map((i) => i.pkg), ['BiocVersion', 'Biostrings']);
});

test('a start waits for an install another app process is running into its library, and says so', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a']] });
  // A lock as another app process writes it; the process that started this
  // test is alive and is not this one.
  const lock = checker.installLockPath(path.join(fake.lib, 'no-Rscript-here'), fake.lib);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, rPid: null }));
  fake.auto = true;
  const started = fake.start();
  await until(() => fake.waiting().length === 1);
  await settle();
  assert.deepStrictEqual(fake.checks, []);

  // The other install ends.
  fs.rmSync(lock);
  await assert.rejects(started);
  assert.deepStrictEqual(fake.checks, [0]);
  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['a']);
  assert.strictEqual(fake.waiting().length, 1);
});

test('a start stopped while it waits for another app process stops waiting', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a']] });
  const lock = checker.installLockPath(path.join(fake.lib, 'no-Rscript-here'), fake.lib);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, rPid: null }));
  const started = fake.start();
  await until(() => fake.waiting().length === 1);

  fake.backend.stop();
  await assert.rejects(started, superseded);
  assert.deepStrictEqual(fake.checks, []);
  assert.strictEqual(fake.installs.length, 0);
});

test('readBiocVersion gives R the library path as an argument, not in its code', async (t) => {
  let seen;
  t.mock.method(childProcess, 'execFile', (file, args, opts, callback) => {
    seen = args;
    setImmediate(() => callback(null, '3.24', ''));
    return {};
  });
  const lib = 'C:\\Users\\me\\R lib';
  assert.strictEqual(await new NativeRBackend().readBiocVersion('Rscript', lib), '3.24');
  assert.strictEqual(seen[seen.length - 1], lib);
  assert.ok(!seen.slice(0, -1).some((arg) => arg.includes('Users')), seen.join(' '));
});

const hasRscript = (() => {
  try {
    childProcess.execFileSync('Rscript', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('readBiocVersion reads a library whose path holds a backslash', {
  skip: !hasRscript ? 'needs R' : process.platform === 'win32' ? 'a backslash separates folders on Windows' : false
}, async (t) => {
  // R's front end on macOS and Linux turns each pair of backslashes in -e
  // code into one.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioc-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, 'a\\b');
  fs.mkdirSync(path.join(lib, 'BiocVersion'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'BiocVersion', 'DESCRIPTION'),
    'Package: BiocVersion\nVersion: 3.22.0\nTitle: x\nDescription: x\nLicense: x\n');
  assert.strictEqual(await new NativeRBackend().readBiocVersion('Rscript', lib), '3.22');
});

test('readBiocVersion keeps what R writes to stderr off the console', {
  skip: process.platform === 'win32' ? 'the stand-in for R is a shell script' : false
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioc-stderr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // An R whose profile prints on stderr. What it prints would reach this
  // process's own stderr if R shared it; a child Node runs shows that.
  const rscript = path.join(dir, 'Rscript');
  fs.writeFileSync(rscript, '#!/bin/sh\necho "R says something" >&2\necho 3.24\n', { mode: 0o755 });
  const nativeR = require.resolve('../../inst/electron/backends/native-r');
  const run = childProcess.spawnSync(process.execPath, ['-e',
    `Promise.resolve(require(${JSON.stringify(nativeR)}).readBiocVersion(${JSON.stringify(rscript)}, null))` +
    '.then((v) => process.stdout.write(String(v)))'
  ], { encoding: 'utf8' });
  assert.strictEqual(run.stdout, '3.24');
  assert.doesNotMatch(run.stderr, /R says something/);
});

const otherRs = [
  { version: '4.5.2', path: '/opt/R/4.5.2/bin/Rscript' },
  { version: '4.4.3', path: '/opt/R/4.4.3/bin/Rscript' }
];

test('an auto-download app with Bioconductor addresses keeps the R it downloaded, without the version picker', async (t) => {
  const manifest = {
    language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org', ...bioc324]
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']] });
  fake.backend.findRscriptInCommonLocations = () => otherRs;
  fake.auto = true;
  await assert.rejects(fake.start({ runtime_strategy: 'auto-download', prompt_runtime_version: true }));

  assert.ok(!fake.statuses.some((s) => s.phase === 'runtime_versions_found'));
  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['BiocVersion', 'Biostrings']);
  for (const install of fake.installs) {
    assert.strictEqual(install.rscript, path.join(fake.lib, 'no-Rscript-here'));
  }

  // An R picked before, as by an earlier version of the app, is not used either.
  const again = fakeStart(t, { manifest, missing: [['Biostrings']] });
  mockMethod(t, checker, 'readPreferences', () => ({ runtime_path: process.execPath }));
  again.auto = true;
  await assert.rejects(again.start({ runtime_strategy: 'auto-download', prompt_runtime_version: true }));
  assert.ok(again.installs.length > 0);
  for (const install of again.installs) {
    assert.strictEqual(install.rscript, path.join(again.lib, 'no-Rscript-here'));
  }
});

test('an auto-download app without Bioconductor addresses still offers the version picker', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a']] });
  fake.backend.findRscriptInCommonLocations = () => otherRs;
  const started = fake.start({ runtime_strategy: 'auto-download', prompt_runtime_version: true });
  await until(() => fake.statuses.some((s) => s.phase === 'runtime_versions_found'));
  fake.backend.stop();
  await assert.rejects(started, superseded);
});

test('the install prompt counts the BiocVersion that a Bioconductor install adds', async (t) => {
  t.mock.method(checker, 'savePreferences', () => {});
  const manifest = {
    language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org', ...bioc324]
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']] });
  const started = fake.start({ prompt_before_install: true });
  await until(() => fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  const prompt = fake.statuses.find((s) => s.phase === 'awaiting_install_confirmation');
  assert.strictEqual(prompt.message, '2 packages need to be installed');
  assert.deepStrictEqual(prompt.detail.missing, ['BiocVersion', 'Biostrings']);

  fake.auto = true;
  fake.backend.emit('install-packages', { libPath: fake.lib });
  await assert.rejects(started);
  assert.deepStrictEqual(fake.installs.map((i) => i.pkg), ['BiocVersion', 'Biostrings']);
});

test('the install prompt counts one package as one', async (t) => {
  const fake = fakeStart(t, { manifest: cranApp, missing: [['a']] });
  const started = fake.start({ prompt_before_install: true });
  await until(() => fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  const prompt = fake.statuses.find((s) => s.phase === 'awaiting_install_confirmation');
  assert.strictEqual(prompt.message, '1 package needs to be installed');
  assert.deepStrictEqual(prompt.detail.missing, ['a']);
  fake.backend.stop();
  await assert.rejects(started, superseded);
});

// The prompt of a start that asks before installing, and the packages it
// installs once the user agrees, into the library the check used.
async function promptAndInstalls(t, fake) {
  mockMethod(t, checker, 'savePreferences', () => {});
  const started = fake.start({ prompt_before_install: true });
  await until(() => fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  const prompt = fake.statuses.find((s) => s.phase === 'awaiting_install_confirmation');
  fake.auto = true;
  fake.backend.emit('install-packages', { libPath: fake.lib });
  await assert.rejects(started);
  return { prompt, installs: fake.installs.map((i) => i.pkg) };
}

test('the install prompt leaves out the BiocVersion the library already has', async (t) => {
  const manifest = {
    language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org', ...bioc324]
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']], biocVersion: '3.24' });
  const { prompt, installs } = await promptAndInstalls(t, fake);
  assert.strictEqual(prompt.message, '1 package needs to be installed');
  assert.deepStrictEqual(prompt.detail.missing, ['Biostrings']);
  assert.deepStrictEqual(installs, ['Biostrings']);
});

test('the install prompt of a system app reads the release from the saved table, with no network', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  // The library has a release that suits this R: it is kept.
  const kept = fakeStart(t, { manifest: systemBiocApp, missing: [['Biostrings']], biocVersion: '3.23' });
  const first = await promptAndInstalls(t, kept);
  assert.strictEqual(first.prompt.message, '1 package needs to be installed');
  assert.deepStrictEqual(first.prompt.detail.missing, ['Biostrings']);
  assert.deepStrictEqual(first.installs, ['Biostrings']);

  // The library has none: BiocVersion is installed, whatever the release.
  const none = fakeStart(t, { manifest: systemBiocApp, missing: [['Biostrings']] });
  const second = await promptAndInstalls(t, none);
  assert.strictEqual(second.prompt.message, '2 packages need to be installed');
  assert.deepStrictEqual(second.prompt.detail.missing, ['BiocVersion', 'Biostrings']);
  assert.deepStrictEqual(second.installs, ['BiocVersion', 'Biostrings']);
});

test('a start stopped while it reads BiocVersion for the install prompt shows no prompt', async (t) => {
  const manifest = {
    language: 'r', packages: ['Biostrings'], repos: ['https://cloud.r-project.org', ...bioc324]
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']] });
  // R answers the BiocVersion read only when the test says so.
  let answer = null;
  mockMethod(t, childProcess, 'execFile', (file, args, options, callback) => {
    fake.biocReads++;
    answer = () => callback(null, '', '');
    return {};
  });
  const started = fake.start({ prompt_before_install: true });
  const ended = started.catch((err) => err);
  await until(() => fake.biocReads === 1);

  fake.backend.stop();
  answer();
  await settle();
  assert.ok(!fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  assert.strictEqual((await ended).code, 'START_SUPERSEDED');
});

test('the install prompt says when it cannot tell whether BiocVersion is needed', async (t) => {
  // No saved table, and the library has a release: only the network can tell
  // whether it is kept.
  const manifest = {
    ...systemBiocApp, bioconductor: { per_user: true, releases: [] }
  };
  const fake = fakeStart(t, { manifest, missing: [['Biostrings']], biocVersion: '3.23' });
  t.mock.method(checker, 'savePreferences', () => {});
  const started = fake.start({ prompt_before_install: true });
  await until(() => fake.statuses.some((s) => s.phase === 'awaiting_install_confirmation'));
  const prompt = fake.statuses.find((s) => s.phase === 'awaiting_install_confirmation');
  assert.strictEqual(prompt.message,
    '1 package needs to be installed, plus BiocVersion if the library does not have it');
  assert.deepStrictEqual(prompt.detail.missing, ['Biostrings']);
  assert.deepStrictEqual(prompt.detail.maybe, ['BiocVersion']);
  fake.backend.stop();
  await assert.rejects(started, superseded);
});

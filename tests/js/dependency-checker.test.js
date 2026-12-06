// tests/js/dependency-checker.test.js
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  requirementsFor, pipInstallArgs, asList, checkMissingPy,
  rInstallCode, lastLines, installR
} = require('../../inst/electron/backends/dependency-checker');

test('requirementsFor: the specs of the missing packages, markers and all', () => {
  const manifest = {
    packages: ['numpy', 'pandas', 'shiny'],
    requirements: [
      'pandas==2.2.3',
      "numpy==2.4.6 ; python_full_version < '3.12'",
      "numpy==2.5.4 ; python_full_version >= '3.12'",
      'shiny>=1.8'
    ]
  };
  assert.deepStrictEqual(requirementsFor(['numpy', 'shiny'], manifest), [
    "numpy==2.4.6 ; python_full_version < '3.12'",
    "numpy==2.5.4 ; python_full_version >= '3.12'",
    'shiny>=1.8'
  ]);
});

test('requirementsFor: a manifest without requirements installs the names', () => {
  assert.deepStrictEqual(requirementsFor(['pandas'], { packages: ['pandas', 'shiny'] }), ['pandas']);
});

test('pipInstallArgs: every index, then the target, then the specs', () => {
  assert.deepStrictEqual(
    pipInstallArgs(['pandas==2.2.3'], ['https://a.example/simple', 'https://b.example/simple'], '/lib'),
    ['-m', 'pip', 'install', '--only-binary', ':all:',
      '-i', 'https://a.example/simple',
      '--extra-index-url', 'https://b.example/simple',
      '--target', '/lib', 'pandas==2.2.3']
  );
});

test('pipInstallArgs: no index list leaves pip on its default index', () => {
  assert.deepStrictEqual(
    pipInstallArgs(['shiny'], [], null),
    ['-m', 'pip', 'install', '--only-binary', ':all:', 'shiny']
  );
});

test('pipInstallArgs: one index given as a string is one index', () => {
  assert.deepStrictEqual(
    pipInstallArgs(['shiny'], 'https://mirror.example/simple', null),
    ['-m', 'pip', 'install', '--only-binary', ':all:',
      '-i', 'https://mirror.example/simple', 'shiny']
  );
});

test('asList: a string becomes a one-entry list, a list stays, nothing is empty', () => {
  assert.deepStrictEqual(asList('https://a.example'), ['https://a.example']);
  assert.deepStrictEqual(asList(['a', 'b']), ['a', 'b']);
  assert.deepStrictEqual(asList(null), []);
  assert.deepStrictEqual(asList(undefined), []);
});

// The checks below ask a real Python with pip, since pip decides whether a
// requirement applies to the machine.
const python = ['python3', 'python'].find((exe) => {
  try {
    execFileSync(exe, ['-m', 'pip', '--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
const needsPython = { skip: python ? false : 'needs a Python with pip' };
const absent = 'shinyelectron-no-such-package';

test('checkMissingPy: a package that is not installed is missing', needsPython, async () => {
  assert.deepStrictEqual(await checkMissingPy([absent], python, [`${absent}==1.0`]), [absent]);
});

test('checkMissingPy: without requirement specs every name is checked', needsPython, async () => {
  assert.deepStrictEqual(await checkMissingPy([absent], python), [absent]);
});

test('checkMissingPy: a requirement for another platform is not missing here', needsPython, async () => {
  const specs = [`${absent}==1.0 ; sys_platform == 'no-such-platform'`];
  assert.deepStrictEqual(await checkMissingPy([absent], python, specs), []);
});

test('checkMissingPy: one spec that applies here is enough to check the name', needsPython, async () => {
  const specs = [
    `${absent}==1.0 ; sys_platform == 'no-such-platform'`,
    `${absent}==2.0 ; sys_platform != 'no-such-platform'`
  ];
  assert.deepStrictEqual(await checkMissingPy([absent], python, specs), [absent]);
});

const repos = ['https://cloud.r-project.org'];

test('rInstallCode installs what a package needs to run, not its suggestions', () => {
  const code = rInstallCode('DESeq2', repos, null);
  assert.ok(code.includes('which = c("Depends", "Imports", "LinkingTo")'));
  assert.ok(code.includes('recursive = TRUE'));
  assert.ok(!code.includes('Suggests'));
  assert.ok(!code.includes('dependencies = TRUE'));
});

test('rInstallCode fails when the package did not install', () => {
  const withLib = rInstallCode('DESeq2', repos, '/tmp/my lib');
  assert.ok(withLib.includes('installed.packages(lib.loc = "/tmp/my lib")'));
  assert.ok(withLib.includes('quit(status = 1)'));
  const noLib = rInstallCode('DESeq2', repos, null);
  assert.ok(noLib.includes('installed.packages()'));
  assert.ok(noLib.endsWith('quit(status = 1)'));
});

test('rInstallCode drops unsafe characters from the package name', () => {
  const code = rInstallCode('a"); system("x"); ("b', repos, null);
  assert.ok(!code.includes('system("x")'));
});

test("rInstallCode keeps R's own site libraries for the processes it starts", () => {
  const code = rInstallCode('DESeq2', repos, '/tmp/my lib');
  assert.ok(code.includes('R_LIBS_SITE'));
  assert.ok(code.includes('.Library.site'));
});

// The checks below run the install code in a real R.
const hasR = (() => {
  try {
    execFileSync('Rscript', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const needsR = { skip: hasR ? false : 'needs R' };

// A user profile that stands in for a repository and for R's package
// functions, so the install code runs in a real R without the network:
// topA (a ready-made build) imports readyB (a ready-made build), which
// imports srcOnlyC (source only), as DOSE reaches GO.db through GOSemSim.
// Like a portable R's Rprofile.site, it keeps only R's own library (and the
// site libraries) on the library path. Environment variables steer it:
// FAKE_LOG records each install.packages() call as "<type> <packages>",
// FAKE_PKG_TYPE replaces .Platform$pkgType, FAKE_SKIP names a package that
// install.packages() leaves out, and FAKE_SEEN makes install.packages()
// start an R process, as R CMD INSTALL does, that records its library path.
function fakeRProfile(dir) {
  const profile = path.join(dir, 'fake-r-profile.R');
  fs.writeFileSync(profile, [
    '.libPaths(.Library)',
    '.fake <- new.env()',
    '.fake$imports <- c(topA = "readyB", readyB = "srcOnlyC", srcOnlyC = NA)',
    '.fake$binary <- c("topA", "readyB")',
    '.fake$installed <- c("base", "methods", "utils")',
    'if (nzchar(Sys.getenv("FAKE_PKG_TYPE"))) {',
    '  .Platform <- utils::modifyList(base::.Platform, list(pkgType = Sys.getenv("FAKE_PKG_TYPE")))',
    '}',
    'available.packages <- function(repos = NULL, type = getOption("pkgType"), ...) {',
    '  pkgs <- if (identical(type, "binary")) .fake$binary else names(.fake$imports)',
    '  m <- cbind(Package = pkgs, Version = "1.0", Depends = NA,',
    '             Imports = unname(.fake$imports[pkgs]), LinkingTo = NA)',
    '  rownames(m) <- pkgs',
    '  m',
    '}',
    'installed.packages <- function(...) {',
    '  matrix(.fake$installed, ncol = 1, dimnames = list(.fake$installed, "Package"))',
    '}',
    'install.packages <- function(pkgs, ..., type = "default") {',
    '  log <- Sys.getenv("FAKE_LOG")',
    '  if (nzchar(log)) cat(sprintf("%s %s\\n", type, paste(pkgs, collapse = ",")), file = log, append = TRUE)',
    '  .fake$installed <- c(.fake$installed, setdiff(pkgs, Sys.getenv("FAKE_SKIP")))',
    '  seen <- Sys.getenv("FAKE_SEEN")',
    '  if (nzchar(seen)) {',
    '    system2(file.path(R.home("bin"), "Rscript"), c("-e", shQuote(sprintf(',
    '      "writeLines(normalizePath(.libPaths(), winslash = \'/\'), \'%s\')", seen))))',
    '  }',
    '  invisible()',
    '}',
    ''
  ].join('\n'));
  return profile;
}

// Run the install code for `pkg` in R with the fake profile; returns the exit
// status and the logged install.packages() calls.
function runWithFakeR(dir, code, env = {}) {
  const log = path.join(dir, 'install-calls.txt').replace(/\\/g, '/');
  fs.rmSync(log, { force: true });
  const result = spawnSync('Rscript', ['-e', code], {
    env: { ...process.env, R_PROFILE_USER: fakeRProfile(dir), FAKE_LOG: log, ...env },
    encoding: 'utf8'
  });
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean)
    : [];
  return { status: result.status, calls, output: `${result.stderr}${result.stdout}` };
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rinstallcode-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('rInstallCode installs every missing package it needs, ready-made builds first', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
      { FAKE_PKG_TYPE: 'mac.binary.big-sur-arm64' });
    // A portable R on macOS fixes the ready-made builds only once
    // install.packages() returns, so they come first, in a call of their own.
    // The source-only package reached through them is installed too.
    assert.deepStrictEqual(run.calls, ['binary topA,readyB', 'both srcOnlyC'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode installs from source, without a ready-made step, in an R that only builds from source', needsR, () => {
  withTempDir((dir) => {
    // Homebrew's R, for one, stops on type = "both".
    const run = runWithFakeR(dir, rInstallCode('topA', repos, null), { FAKE_PKG_TYPE: 'source' });
    assert.deepStrictEqual(run.calls, ['default topA,readyB,srcOnlyC'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode fails when any package it needs is still missing', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    for (const pkgType of ['mac.binary.big-sur-arm64', 'source']) {
      const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
        { FAKE_PKG_TYPE: pkgType, FAKE_SKIP: 'srcOnlyC' });
      assert.strictEqual(run.status, 1, `${pkgType}: ${run.output}`);
    }
  });
});

test("rInstallCode keeps the target library on the library path of R's install processes", needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const seenFile = path.join(dir, 'seen.txt').replace(/\\/g, '/');
    runWithFakeR(dir, rInstallCode('topA', repos, lib), { FAKE_SEEN: seenFile });
    // R writes both sides, so short and long forms of a Windows path agree.
    const expected = execFileSync('Rscript',
      ['-e', 'cat(normalizePath(commandArgs(TRUE)[1], winslash = "/"))', lib],
      { encoding: 'utf8' });
    const seen = fs.readFileSync(seenFile, 'utf8').split(/\r?\n/).filter(Boolean);
    assert.ok(seen.includes(expected), `library path was: ${seen.join(', ')}; expected ${expected}`);
  });
});

test('rInstallCode writes R code that parses', needsR, () => {
  for (const lib of [null, '/tmp/my lib']) {
    const code = rInstallCode('airway', repos, lib);
    execFileSync('Rscript', ['-e', 'invisible(parse(text = commandArgs(TRUE)[1]))', code],
      { stdio: 'ignore' });
  }
});

test("lastLines keeps the end of R's output", () => {
  assert.strictEqual(lastLines('a\nb\n\nc\nd\n', 2), 'c\nd');
  assert.strictEqual(lastLines('', 3), '');
});

test("installR reports R's last lines when an install fails", { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-'));
  try {
    const script = path.join(dir, 'fake-rscript');
    fs.writeFileSync(script, '#!/bin/sh\necho "ERROR: dependency not available" >&2\nexit 1\n', { mode: 0o755 });
    const result = await installR(['DESeq2'], repos, script, null, null);
    assert.strictEqual(result.success, false);
    assert.ok(result.error.includes('Failed to install DESeq2'));
    assert.ok(result.error.includes('ERROR: dependency not available'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

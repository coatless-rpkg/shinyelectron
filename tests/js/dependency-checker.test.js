// tests/js/dependency-checker.test.js
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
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
  const code = rInstallCode('DESeq2', repos, null, 'linux');
  assert.ok(code.includes('dependencies = c("Depends", "Imports", "LinkingTo")'));
  assert.ok(!code.includes('dependencies=TRUE'));
});

test('rInstallCode prefers ready-made builds and falls back to source on macOS and Windows', () => {
  for (const platform of ['darwin', 'win32']) {
    const code = rInstallCode('DESeq2', repos, null, platform);
    assert.ok(code.includes('type = "both"'), platform);
    assert.ok(code.includes('options(install.packages.compile.from.source = "never")'), platform);
  }
  const linux = rInstallCode('DESeq2', repos, null, 'linux');
  assert.ok(!linux.includes('type = "both"'));
  assert.ok(!linux.includes('compile.from.source'));
});

test('rInstallCode fails when the package did not install', () => {
  const withLib = rInstallCode('DESeq2', repos, '/tmp/my lib', 'linux');
  assert.ok(withLib.includes('installed.packages(lib.loc = "/tmp/my lib")'));
  assert.ok(withLib.includes('quit(status = 1)'));
  const noLib = rInstallCode('DESeq2', repos, null, 'linux');
  assert.ok(noLib.includes('installed.packages()'));
  assert.ok(noLib.endsWith('quit(status = 1)'));
});

test('rInstallCode drops unsafe characters from the package name', () => {
  const code = rInstallCode('a"); system("x"); ("b', repos, null, 'linux');
  assert.ok(!code.includes('system("x")'));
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

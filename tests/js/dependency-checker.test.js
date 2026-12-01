// tests/js/dependency-checker.test.js
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const {
  requirementsFor, pipInstallArgs, asList, checkMissingPy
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

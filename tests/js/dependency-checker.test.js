// tests/js/dependency-checker.test.js
const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const { execFileSync, spawnSync } = childProcess;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  requirementsFor, pipInstallArgs, asList, checkMissingPy, checkMissingR,
  rInstallCode, lastLines, installR, waitForInstall, installLockPath, installPidPath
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
  assert.ok(code.includes('w <- c("Depends", "Imports", "LinkingTo")'));
  assert.ok(code.includes('which = w, recursive = TRUE'));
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
// functions, so the install code runs in a real R without the network. Like
// a portable R's Rprofile.site, it keeps only R's own library (and the site
// libraries) on the library path. FAKE_WORLD picks the repository:
// - chain: topA (a ready-made build) imports readyB (a ready-made build),
//   which imports srcOnlyC (source only), as DOSE reaches GO.db through
//   GOSemSim.
// - outdated: topX (a ready-made build) imports oldDep (>= 2.0); oldDep 1.0
//   is installed and the repository has 2.0 (source only).
// - sourcefirst: topS (source only) imports readyB (a ready-made build),
//   which imports srcOnlyC (source only).
// - sourcechain: as sourcefirst, and srcOnlyC imports srcOnlyD (source only).
// - newer: topN imports pureP and compC. Both have a ready-made build of 1.0
//   and a source of 1.1; pureP has no compiled code, compC has.
// - compiledsource: topZ (a ready-made build) imports compS and pureS (both
//   source only); compS has compiled code, pureS has not.
// - basereq: topB imports methods (>= 99.0), newer than the R's own.
// Other environment variables: FAKE_LOG records each install.packages() call
// as "<type> <packages>", FAKE_PKG_TYPE replaces .Platform$pkgType,
// FAKE_SKIP names a package that install.packages() leaves out, FAKE_SEEN
// makes install.packages() start an R process, as R CMD INSTALL does, that
// records its library path, FAKE_PROFILE_RAN names a file each R that
// reads this profile adds a line to, and FAKE_PROFILE_FAILS makes this
// profile stop with an error in those R processes.
// install.packages() orders the source packages of one call by the
// dependencies among them, as R does, and load-tests each package it builds
// from source, as R CMD INSTALL does: one that does not load is not
// installed. loadNamespace() fails, with R's wording, when a package or a
// dependency is missing or older than required.
function fakeRProfile(dir) {
  const profile = path.join(dir, 'fake-r-profile.R');
  fs.writeFileSync(profile, String.raw`.libPaths(.Library)
if (nzchar(Sys.getenv("FAKE_PROFILE_RAN"))) cat("ran\n", file = Sys.getenv("FAKE_PROFILE_RAN"), append = TRUE)
if (nzchar(Sys.getenv("FAKE_PROFILE_FAILS")) && nzchar(Sys.getenv("FAKE_CHILD"))) stop("this profile is broken")
.fake <- new.env()
.fake$world <- list(
  chain = list(
    imports = c(topA = "readyB", readyB = "srcOnlyC", srcOnlyC = NA),
    versions = c(topA = "1.0", readyB = "1.0", srcOnlyC = "1.0"),
    binary = c("topA", "readyB"), installed = character(0)),
  outdated = list(
    imports = c(topX = "oldDep (>= 2.0)", oldDep = NA),
    versions = c(topX = "1.0", oldDep = "2.0"),
    binary = "topX", installed = c(oldDep = "1.0")),
  sourcefirst = list(
    imports = c(topS = "readyB", readyB = "srcOnlyC", srcOnlyC = NA),
    versions = c(topS = "1.0", readyB = "1.0", srcOnlyC = "1.0"),
    binary = "readyB", installed = character(0)),
  sourcechain = list(
    imports = c(topS = "readyB", readyB = "srcOnlyC", srcOnlyC = "srcOnlyD", srcOnlyD = NA),
    versions = c(topS = "1.0", readyB = "1.0", srcOnlyC = "1.0", srcOnlyD = "1.0"),
    binary = "readyB", installed = character(0)),
  newer = list(
    imports = c(topN = "pureP, compC", pureP = NA, compC = NA),
    versions = c(topN = "1.0", pureP = "1.1", compC = "1.1"),
    bversions = c(topN = "1.0", pureP = "1.0", compC = "1.0"),
    compiled = c("topN", "compC"),
    binary = c("topN", "pureP", "compC"), installed = character(0)),
  compiledsource = list(
    imports = c(topZ = "compS, pureS", compS = NA, pureS = NA),
    versions = c(topZ = "1.0", compS = "1.0", pureS = "1.0"),
    compiled = "compS",
    binary = "topZ", installed = character(0)),
  basereq = list(
    imports = c(topB = "methods (>= 99.0)"),
    versions = c(topB = "1.0"),
    binary = "topB", installed = character(0))
)[[Sys.getenv("FAKE_WORLD", "chain")]]
.fake$installed <- c(base = "4.6.0", methods = "4.6.0", utils = "4.6.0", .fake$world$installed)
.fake$bversions <- if (is.null(.fake$world$bversions)) .fake$world$versions else .fake$world$bversions
if (nzchar(Sys.getenv("FAKE_PKG_TYPE"))) {
  .Platform <- utils::modifyList(base::.Platform, list(pkgType = Sys.getenv("FAKE_PKG_TYPE")))
}
available.packages <- function(repos = NULL, type = getOption("pkgType"), ...) {
  w <- .fake$world
  binary <- identical(type, "binary")
  pkgs <- if (binary) w$binary else names(w$imports)
  versions <- if (binary) .fake$bversions else w$versions
  m <- cbind(Package = pkgs, Version = unname(versions[pkgs]), Depends = NA,
             Imports = unname(w$imports[pkgs]), LinkingTo = NA,
             NeedsCompilation = ifelse(pkgs %in% w$compiled, "yes", "no"))
  rownames(m) <- pkgs
  m
}
installed.packages <- function(...) {
  v <- .fake$installed
  m <- cbind(Package = names(v), Version = unname(v),
             Priority = ifelse(names(v) %in% c("base", "methods", "utils"), "base", NA))
  rownames(m) <- names(v)
  m
}
install.packages <- function(pkgs, ..., type = "default") {
  log <- Sys.getenv("FAKE_LOG")
  if (nzchar(log)) cat(sprintf("%s %s\n", type, paste(pkgs, collapse = ",")), file = log, append = TRUE)
  from_source <- !identical(type, "binary")
  if (from_source && length(pkgs) > 1) {
    pkgs <- utils:::.find_install_order(pkgs, utils:::.make_dependency_list(pkgs, available.packages()))
  }
  for (p in setdiff(intersect(pkgs, names(.fake$world$imports)), Sys.getenv("FAKE_SKIP"))) {
    had <- p %in% names(.fake$installed)
    before <- .fake$installed[p]
    .fake$installed[p] <- if (from_source) .fake$world$versions[[p]] else .fake$bversions[[p]]
    loaded <- if (from_source) tryCatch({ loadNamespace(p); TRUE }, error = function(e) {
      message("Error: package or namespace load failed for '", p, "': ", conditionMessage(e))
      FALSE
    }) else TRUE
    if (!loaded) {
      message("installation of package '", p, "' had non-zero exit status")
      if (had) .fake$installed[p] <- before else .fake$installed <- .fake$installed[names(.fake$installed) != p]
    }
  }
  seen <- Sys.getenv("FAKE_SEEN")
  if (nzchar(seen)) {
    Sys.setenv(FAKE_CHILD = "1")
    on.exit(Sys.unsetenv("FAKE_CHILD"))
    system2(file.path(R.home("bin"), "Rscript"), c("-e", shQuote(sprintf(
      "writeLines(normalizePath(.libPaths(), winslash = '/'), '%s')", seen))))
  }
  invisible()
}
loadNamespace <- function(package, ...) {
  if (is.na(.fake$installed[package])) {
    stop(sprintf("there is no package called '%s'", package), call. = FALSE)
  }
  spec <- .fake$world$imports[package]
  if (is.na(spec)) return(invisible())
  for (s in trimws(strsplit(spec, ",", fixed = TRUE)[[1]])) {
    parts <- strsplit(s, " (>= ", fixed = TRUE)[[1]]
    loadNamespace(parts[1])
    if (length(parts) == 2) {
      min <- sub(")", "", parts[2], fixed = TRUE)
      have <- .fake$installed[[parts[1]]]
      if (package_version(have) < min) {
        stop(sprintf("namespace '%s' %s is being loaded, but >= %s is required",
                     parts[1], have, min), call. = FALSE)
      }
    }
  }
  invisible()
}
`);
  return profile;
}

// Run install code in R with the fake profile, from a file as installR()
// does; returns the exit status, the logged install.packages() calls and R's
// output.
function runWithFakeR(dir, code, env = {}) {
  const log = path.join(dir, 'install-calls.txt').replace(/\\/g, '/');
  fs.rmSync(log, { force: true });
  const file = path.join(dir, 'install-code.R');
  fs.writeFileSync(file, code);
  const result = spawnSync('Rscript', [file], {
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

const READY = 'mac.binary.big-sur-arm64';

test('rInstallCode installs every missing package it needs, ready-made builds first', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const run = runWithFakeR(dir, rInstallCode('topA', repos, lib), { FAKE_PKG_TYPE: READY });
    // A portable R on macOS fixes the ready-made builds only once
    // install.packages() returns, so they come first, in a call of their own.
    // The source-only package reached through them is installed too.
    assert.deepStrictEqual(run.calls, ['binary readyB,topA', 'source srcOnlyC'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode installs from source, without a ready-made step, in an R that only builds from source', needsR, () => {
  withTempDir((dir) => {
    // Homebrew's R, for one, stops on type = "both".
    const run = runWithFakeR(dir, rInstallCode('topA', repos, null), { FAKE_PKG_TYPE: 'source' });
    assert.deepStrictEqual(run.calls, ['default srcOnlyC', 'default readyB', 'default topA'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode fails with R\'s message when any package it needs is still missing', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    for (const pkgType of [READY, 'source']) {
      const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
        { FAKE_PKG_TYPE: pkgType, FAKE_SKIP: 'srcOnlyC' });
      assert.strictEqual(run.status, 1, `${pkgType}: ${run.output}`);
      assert.ok(run.output.includes("there is no package called 'srcOnlyC'"), `${pkgType}: ${run.output}`);
    }
  });
});

test('rInstallCode names the packages that did not install', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    for (const pkgType of [READY, 'source']) {
      const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
        { FAKE_PKG_TYPE: pkgType, FAKE_SKIP: 'srcOnlyC' });
      assert.strictEqual(run.status, 1, `${pkgType}: ${run.output}`);
      assert.match(run.output, /Packages that did not install: .*srcOnlyC/, `${pkgType}: ${run.output}`);
    }
  });
});

test('rInstallCode updates an installed dependency that is older than a package requires', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const ready = runWithFakeR(dir, rInstallCode('topX', repos, lib),
      { FAKE_WORLD: 'outdated', FAKE_PKG_TYPE: READY });
    assert.deepStrictEqual(ready.calls, ['binary topX', 'source oldDep'], ready.output);
    assert.strictEqual(ready.status, 0, ready.output);
    const source = runWithFakeR(dir, rInstallCode('topX', repos, lib),
      { FAKE_WORLD: 'outdated', FAKE_PKG_TYPE: 'source' });
    assert.deepStrictEqual(source.calls, ['default oldDep', 'default topX'], source.output);
    assert.strictEqual(source.status, 0, source.output);
  });
});

test('rInstallCode installs a package that is there already only when it is not told it may be there', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    for (const pkgType of [READY, 'source']) {
      const env = { FAKE_WORLD: 'outdated', FAKE_PKG_TYPE: pkgType };
      // The first package of an install is installed even when it is there,
      // as a BiocVersion from another release must be.
      const first = runWithFakeR(dir, rInstallCode('oldDep', repos, lib), env);
      assert.strictEqual(first.calls.length, 1, `${pkgType}: ${first.output}`);
      assert.strictEqual(first.status, 0, `${pkgType}: ${first.output}`);
      // A later one that is there, as one an earlier package brought in, is
      // only checked.
      const later = runWithFakeR(dir, rInstallCode('oldDep', repos, lib, { ifStillMissing: true }), env);
      assert.deepStrictEqual(later.calls, [], `${pkgType}: ${later.output}`);
      assert.strictEqual(later.status, 0, `${pkgType}: ${later.output}`);
      // One that is missing is installed as the first one is, with what it
      // needs.
      const missing = runWithFakeR(dir, rInstallCode('topX', repos, lib, { ifStillMissing: true }), env);
      const asFirst = runWithFakeR(dir, rInstallCode('topX', repos, lib), env);
      assert.strictEqual(missing.status, 0, `${pkgType}: ${missing.output}`);
      assert.deepStrictEqual(missing.calls, asFirst.calls, `${pkgType}: ${missing.output}`);
      assert.strictEqual(missing.calls.length, 2, `${pkgType}: ${missing.output}`);
    }
  });
});

test('rInstallCode fails with R\'s message when a dependency is still too old', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const run = runWithFakeR(dir, rInstallCode('topX', repos, lib),
      { FAKE_WORLD: 'outdated', FAKE_PKG_TYPE: READY, FAKE_SKIP: 'oldDep' });
    assert.strictEqual(run.status, 1, run.output);
    assert.ok(run.output.includes("namespace 'oldDep' 1.0 is being loaded, but >= 2.0 is required"),
      run.output);
  });
});

test('rInstallCode installs the package after the source packages it reaches through ready-made builds', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    // topS's load test loads readyB, which needs srcOnlyC. install.packages()
    // orders source packages only by the dependencies it sees between them,
    // and topS reaches srcOnlyC only through readyB.
    const run = runWithFakeR(dir, rInstallCode('topS', repos, lib),
      { FAKE_WORLD: 'sourcefirst', FAKE_PKG_TYPE: READY });
    assert.deepStrictEqual(run.calls, ['binary readyB', 'source srcOnlyC', 'source topS'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode installs each source package after everything it reaches, through any package', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    // topS -> readyB -> srcOnlyC -> srcOnlyD. In one call R installs
    // srcOnlyD and topS first, since neither needs another package of the
    // call directly, and topS then fails its load test.
    const run = runWithFakeR(dir, rInstallCode('topS', repos, lib),
      { FAKE_WORLD: 'sourcechain', FAKE_PKG_TYPE: READY });
    assert.deepStrictEqual(run.calls,
      ['binary readyB', 'source srcOnlyD', 'source srcOnlyC', 'source topS'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode installs a newer source of a package without compiled code instead of its older ready-made build', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    // pureP and compC both have a newer source than ready-made build. Only
    // pureP builds without a compiler, so only pureP goes to the source step.
    const run = runWithFakeR(dir, rInstallCode('topN', repos, lib),
      { FAKE_WORLD: 'newer', FAKE_PKG_TYPE: READY });
    assert.deepStrictEqual(run.calls, ['binary compC,topN', 'source pureP'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

test('rInstallCode leaves a package with compiled code and no ready-made build to type = "both"', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    // With install.packages.compile.from.source set to "never", type = "both"
    // leaves such a package out rather than compiling it.
    const run = runWithFakeR(dir, rInstallCode('topZ', repos, lib),
      { FAKE_WORLD: 'compiledsource', FAKE_PKG_TYPE: READY });
    assert.deepStrictEqual(run.calls, ['binary topZ', 'both compS', 'source pureS'], run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});

// The R code that makes, in the folder it is given, a repository whose
// package pureP, without compiled code, has a ready-made build of 1.0 and a
// source of 1.1, for this R. It stops with status 3 in an R that installs
// only from source, and with status 4 when it cannot make the ready-made
// build, as on Windows without a zip program. It runs from a file: on
// Windows, Rscript passes its arguments on through cmd.exe, which ends the
// code of -e at its first line break.
const NEWER_SOURCE_REPO = String.raw`
dir <- commandArgs(TRUE)[1]
if (.Platform$pkgType == "source") quit(status = 3)
make <- function(version) {
  pkg <- file.path(dir, paste0("build-", version), "pureP")
  dir.create(file.path(pkg, "R"), recursive = TRUE)
  writeLines(c("Package: pureP", paste("Version:", version), "Title: A Test Package",
               "Description: A package for tests.", "Author: Test",
               "Maintainer: Test <test@example.org>", "License: MIT", "NeedsCompilation: no"),
             file.path(pkg, "DESCRIPTION"))
  writeLines("export(pureP)", file.path(pkg, "NAMESPACE"))
  writeLines(sprintf("pureP <- function() \"%s\"", version), file.path(pkg, "R", "pureP.R"))
  pkg
}
src <- file.path(dir, "repo", "src", "contrib")
bin <- file.path(dir, "repo", substring(contrib.url("", "binary"), 2))
dir.create(src, recursive = TRUE)
dir.create(bin, recursive = TRUE)
setwd(dirname(make("1.1")))
utils::tar(file.path(src, "pureP_1.1.tar.gz"), "pureP", compression = "gzip", tar = "internal")
tools::write_PACKAGES(src, type = "source")
lib <- file.path(dir, "build-lib")
dir.create(lib)
install.packages(make("1.0"), lib = lib, repos = NULL, type = "source", quiet = TRUE)
setwd(lib)
made <- if (startsWith(.Platform$pkgType, "mac.binary")) {
  utils::tar(file.path(bin, "pureP_1.0.tgz"), "pureP", compression = "gzip", tar = "internal") == 0 &&
    tools::write_PACKAGES(bin, type = "mac.binary") > 0
} else {
  suppressWarnings(utils::zip(file.path(bin, "pureP_1.0.zip"), "pureP")) == 0 &&
    tools::write_PACKAGES(bin, type = "win.binary") > 0
}
if (!isTRUE(made)) quit(status = 4)
`;

test('rInstallCode installs the newer source of a package without compiled code in a real R', needsR, (t) => {
  withTempDir((dir) => {
    const maker = path.join(dir, 'make-repo.R');
    fs.writeFileSync(maker, NEWER_SOURCE_REPO);
    const made = spawnSync('Rscript', [maker, dir], { encoding: 'utf8' });
    if (made.status === 3) return t.skip('this R installs only from source');
    if (made.status === 4) return t.skip('cannot make a ready-made build here');
    assert.strictEqual(made.status, 0, `${made.stderr}${made.stdout}`);
    const repo = path.join(dir, 'repo').replace(/\\/g, '/');
    const url = `file://${repo.startsWith('/') ? '' : '/'}${repo}`;
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const file = path.join(dir, 'install.R');
    fs.writeFileSync(file, rInstallCode('pureP', [url], lib));

    const run = spawnSync('Rscript', [file], { encoding: 'utf8' });

    assert.strictEqual(run.status, 0, `${run.stderr}${run.stdout}`);
    const description = fs.readFileSync(path.join(lib, 'pureP', 'DESCRIPTION'), 'utf8');
    assert.match(description, /^Version: 1\.1$/m, `${run.stderr}${run.stdout}`);
  });
});

test('rInstallCode never installs a base package, and fails with R\'s message when one is too old', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    for (const pkgType of [READY, 'source']) {
      const run = runWithFakeR(dir, rInstallCode('topB', repos, lib),
        { FAKE_WORLD: 'basereq', FAKE_PKG_TYPE: pkgType });
      assert.ok(!run.calls.some((call) => call.split(' ')[1].split(',').includes('methods')),
        `${pkgType}: ${run.calls.join('; ')}`);
      assert.strictEqual(run.status, 1, `${pkgType}: ${run.output}`);
      assert.ok(run.output.includes("namespace 'methods' 4.6.0 is being loaded, but >= 99.0 is required"),
        `${pkgType}: ${run.output}`);
    }
  });
});

test("rInstallCode puts the target library first in R's install processes, after the user's profile", needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const seenFile = path.join(dir, 'seen.txt').replace(/\\/g, '/');
    const ranFile = path.join(dir, 'profile-ran.txt');
    const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
      { FAKE_SEEN: seenFile, FAKE_PROFILE_RAN: ranFile });
    // R writes both sides, so short and long forms of a Windows path agree.
    const expected = execFileSync('Rscript',
      ['-e', 'cat(normalizePath(commandArgs(TRUE)[1], winslash = "/"))', lib],
      { encoding: 'utf8' });
    const seen = fs.readFileSync(seenFile, 'utf8').split(/\r?\n/).filter(Boolean);
    // The fake profile, like a portable R's Rprofile.site, puts R's own
    // library first; the target library must still come before it, so a
    // newer copy there of a package R comes with is the one loaded.
    assert.strictEqual(seen[0], expected, `library path was: ${seen.join(', ')}`);
    // The installer and each R process it started read the user's profile.
    const ran = fs.readFileSync(ranFile, 'utf8').split(/\r?\n/).filter(Boolean);
    assert.strictEqual(ran.length, 1 + run.calls.length, run.output);
  });
});

test("rInstallCode puts the target library first in R's install processes when the user's profile fails there", needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    const seenFile = path.join(dir, 'seen.txt').replace(/\\/g, '/');
    const run = runWithFakeR(dir, rInstallCode('topA', repos, lib),
      { FAKE_SEEN: seenFile, FAKE_PROFILE_FAILS: '1' });
    const expected = execFileSync('Rscript',
      ['-e', 'cat(normalizePath(commandArgs(TRUE)[1], winslash = "/"))', lib],
      { encoding: 'utf8' });
    assert.ok(fs.existsSync(seenFile), `R's install process did not start: ${run.output}`);
    const seen = fs.readFileSync(seenFile, 'utf8').split(/\r?\n/).filter(Boolean);
    assert.strictEqual(seen[0], expected, `library path was: ${seen.join(', ')}`);
    // The profile's error is still shown.
    assert.match(run.output, /this profile is broken/);
  });
});

// The checks below need a folder name that holds a backslash, which R's
// front end on macOS and Linux would change in -e code: it turns each pair
// of backslashes there into one.
const needsBackslashFolder = {
  skip: !hasR ? 'needs R' : process.platform === 'win32' ? 'a backslash separates folders on Windows' : false
};

test('checkMissingR reads a library whose path holds a backslash', needsBackslashFolder, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-missing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, 'a\\b');
  // A package as installed.packages() finds it: by its metadata.
  execFileSync('Rscript', ['-e',
    'd <- file.path(commandArgs(TRUE)[1], "present", "Meta"); dir.create(d, recursive = TRUE); ' +
    'saveRDS(list(DESCRIPTION = c(Package = "present", Version = "1.0")), file.path(d, "package.rds"))',
    lib]);
  assert.deepStrictEqual(await checkMissingR(['present', 'absent'], 'Rscript', lib), ['absent']);
});

test('rInstallCode records the id of the R process in the file it is given', needsR, () => {
  withTempDir((dir) => {
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(lib);
    // On Windows a backslash separates folders, and the path already has some.
    const name = process.platform === 'win32' ? "it's here.r-pid" : "it's \\ here.r-pid";
    const pidFile = path.join(dir, name);
    const run = runWithFakeR(dir, rInstallCode('topA', repos, lib, { pidFile }));
    assert.strictEqual(run.status, 0, run.output);
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(Number.isInteger(pid) && pid > 0 && pid !== process.pid, String(pid));
  });
});

test('rInstallCode keeps backslashes and quotes in repository addresses intact', needsR, () => {
  const addresses = ['file:///C:\\repo\\', 'https://example.org/a"b', 'https://x.example/"); system("echo pwned'];
  const lib = 'C:\\Users\\me\\R lib\\';
  withTempDir((dir) => {
    // Both go to R as files: on Windows, Rscript passes its arguments on
    // through cmd.exe, which ends code at a line break and reads quotes.
    const code = path.join(dir, 'install-code.R');
    fs.writeFileSync(code, rInstallCode('airway', addresses, lib));
    const reader = path.join(dir, 'read-code.R');
    fs.writeFileSync(reader, [
      'exprs <- parse(file = commandArgs(TRUE)[1])',
      'calls <- unlist(lapply(exprs, function(e) all.names(e)))',
      'if ("system" %in% calls) stop("the code calls system()")',
      'for (e in exprs) if (is.call(e) && identical(e[[1]], as.name("<-")) && identical(e[[2]], as.name("r"))) writeLines(eval(e[[3]]))',
      'for (e in exprs) if (is.call(e) && identical(e[[1]], as.name("<-")) && identical(e[[2]], as.name("libs"))) writeLines(eval(e[[3]][[2]]))',
      ''
    ].join('\n'));
    const read = execFileSync('Rscript', [reader, code], { encoding: 'utf8' });
    assert.deepStrictEqual(read.split(/\r?\n/).filter(Boolean), [...addresses, lib]);
  });
});

test('rInstallCode writes R code that parses', needsR, () => {
  withTempDir((dir) => {
    // The code goes to R as a file: on Windows, Rscript passes its arguments
    // on through cmd.exe, which ends code at a line break and reads quotes.
    const code = path.join(dir, 'install-code.R');
    for (const lib of [null, '/tmp/my lib']) {
      fs.writeFileSync(code, rInstallCode('airway', repos, lib));
      execFileSync('Rscript', ['-e', 'invisible(parse(file = commandArgs(TRUE)[1]))', code],
        { stdio: 'ignore' });
    }
  });
});

test("lastLines keeps the end of R's output", () => {
  assert.strictEqual(lastLines('a\nb\n\nc\nd\n', 2), 'c\nd');
  assert.strictEqual(lastLines('', 3), '');
});

// The installs into R's default library keep their lock in the user's
// shinyelectron folder: the home folder is a temporary one for the test.
function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-home-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("installR reports R's last lines when an install fails", { skip: process.platform === 'win32' }, async (t) => {
  tempHome(t);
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

// A repository on 127.0.0.1 with two small source packages, pkga, which
// imports pkgb, and pkgb, for installs by a real R. It records the path of every
// request. It has no ready-made builds, so R installs the sources. The
// temporary folder is one of the test's own, for the install code files and
// the folders installR() makes there.
async function localRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-repo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  t.mock.method(os, 'tmpdir', () => tmp);
  const contrib = path.join(dir, 'repo', 'src', 'contrib');
  fs.mkdirSync(contrib, { recursive: true });
  const index = [];
  for (const [name, imports] of [['pkga', 'pkgb'], ['pkgb', null]]) {
    const pkg = path.join(dir, 'build', name);
    fs.mkdirSync(path.join(pkg, 'R'), { recursive: true });
    const fields = [`Package: ${name}`, 'Version: 1.0', ...(imports ? [`Imports: ${imports}`] : []),
      'NeedsCompilation: no'];
    fs.writeFileSync(path.join(pkg, 'DESCRIPTION'), [...fields, 'Title: A Test Package',
      'Description: A package for tests.', 'Author: Test', 'Maintainer: Test <test@example.org>',
      'License: MIT', ''].join('\n'));
    fs.writeFileSync(path.join(pkg, 'NAMESPACE'),
      `export(${name})\n${imports ? `importFrom(${imports}, ${imports})\n` : ''}`);
    fs.writeFileSync(path.join(pkg, 'R', `${name}.R`), `${name} <- function() "${name}"\n`);
    index.push(fields.join('\n'));
  }
  execFileSync('Rscript', ['-e',
    'a <- commandArgs(TRUE); setwd(a[1]); for (p in c("pkga", "pkgb")) ' +
    'utils::tar(file.path(a[2], paste0(p, "_1.0.tar.gz")), p, compression = "gzip", tar = "internal")',
    path.join(dir, 'build'), contrib]);
  fs.writeFileSync(path.join(contrib, 'PACKAGES'), `${index.join('\n\n')}\n`);
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const file = path.join(dir, 'repo', ...req.url.split('/').filter(Boolean));
    if (!req.url.includes('..') && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.end(fs.readFileSync(file));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { dir, url: `http://127.0.0.1:${server.address().port}`, requests };
}

test('installR installs into a library whose path holds a backslash', needsBackslashFolder, async (t) => {
  const repo = await localRepo(t);
  const lib = path.join(repo.dir, 'a\\b');
  assert.deepStrictEqual(await installR(['pkgb'], [repo.url], 'Rscript', lib, null), { success: true });
  assert.ok(fs.existsSync(path.join(lib, 'pkgb', 'DESCRIPTION')));
});

test('installR lets the R process of each package reuse the repository indexes an earlier one read', needsR, async (t) => {
  const repo = await localRepo(t);
  const lib = path.join(repo.dir, 'lib');
  assert.deepStrictEqual(await installR(['pkga', 'pkgb'], [repo.url], 'Rscript', lib, null), { success: true });
  // Two R processes, one per package, and one download of the index.
  const index = repo.requests.filter((url) => url === '/src/contrib/PACKAGES');
  assert.strictEqual(index.length, 1, repo.requests.join('\n'));
  // The folder that held the indexes between them is gone.
  assert.deepStrictEqual(fs.readdirSync(os.tmpdir()), []);
});

test('installR installs a package that an earlier package of the same install brought in only once', needsR, async (t) => {
  const repo = await localRepo(t);
  const lib = path.join(repo.dir, 'lib');
  // In alphabetical order, as native-r.js passes the missing packages:
  // pkga brings in pkgb, which it imports.
  const progress = [];
  assert.deepStrictEqual(
    await installR(['pkga', 'pkgb'], [repo.url], 'Rscript', lib, (pkg) => progress.push(pkg)),
    { success: true }
  );
  assert.deepStrictEqual(progress, ['pkga', 'pkgb']);
  assert.deepStrictEqual(repo.requests.filter((url) => url.endsWith('.tar.gz')),
    ['/src/contrib/pkgb_1.0.tar.gz', '/src/contrib/pkga_1.0.tar.gz']);
  assert.ok(fs.existsSync(path.join(lib, 'pkgb', 'DESCRIPTION')));
});

test('rInstallCode has R download again an index from the shared folder that is over an hour old', needsR, async (t) => {
  const repo = await localRepo(t);
  const indexDir = path.join(repo.dir, 'indexes');
  fs.mkdirSync(indexDir);
  // Install pkgb into a new library with real R, as installR() runs the code.
  const install = (name) => new Promise((resolve) => {
    const lib = path.join(repo.dir, name);
    fs.mkdirSync(lib);
    const file = path.join(repo.dir, `${name}.R`);
    fs.writeFileSync(file, rInstallCode('pkgb', [repo.url], lib, { indexDir }));
    childProcess.execFile('Rscript', [file], { encoding: 'utf8' },
      (err, stdout, stderr) => resolve(err ? `${stderr}${stdout}` : null));
  });
  const downloads = () => repo.requests.filter((url) => url === '/src/contrib/PACKAGES').length;

  assert.strictEqual(await install('lib1'), null);
  assert.strictEqual(downloads(), 1);
  assert.ok(fs.readdirSync(indexDir).some((f) => /^repos_.*[.]rds$/.test(f)));
  // An index R read less than an hour ago is read from the folder.
  assert.strictEqual(await install('lib2'), null);
  assert.strictEqual(downloads(), 1);
  // One read longer ago is downloaded again, as R does with its own.
  const then = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const f of fs.readdirSync(indexDir)) fs.utimesSync(path.join(indexDir, f), then, then);
  assert.strictEqual(await install('lib3'), null);
  assert.strictEqual(downloads(), 2);
});

// Stand in for Rscript in installR(): each install call is recorded, and
// waits until the test finishes it, or finishes on its own once `auto` is set.
// The R process it stands for has the process id `pid`, when set.
function stubInstalls(t) {
  tempHome(t);
  const stub = { calls: [], auto: false, pid: undefined };
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    const code = fs.readFileSync(args[0], 'utf8');
    const call = {
      pkg: (code.match(/loadNamespace\("([^"]+)"/) || [])[1],
      code,
      file: args[0],
      args,
      options,
      finish: (err = null, stderr = err ? 'R said no' : '') => callback(err, '', stderr)
    };
    stub.calls.push(call);
    if (stub.auto) setImmediate(() => call.finish());
    return { pid: stub.pid };
  });
  return stub;
}

// Let pending callbacks and timers run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function until(condition) {
  for (let i = 0; i < 200 && !condition(); i++) await settle();
  assert.ok(condition(), 'waited too long');
}

test('installR installs no more packages once it is stopped, and lets the current one finish', async (t) => {
  const stub = stubInstalls(t);
  let stopped = false;
  const progress = [];
  const done = installR(['a', 'b', 'c'], repos, 'Rscript', null, (pkg) => progress.push(pkg),
    { isCancelled: () => stopped });
  await until(() => stub.calls.length === 1);

  stopped = true;
  stub.auto = true;
  stub.calls[0].finish();
  const result = await done;

  assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a']);
  assert.deepStrictEqual(progress, ['a']);
  assert.strictEqual(result.success, false);
  assert.strictEqual(result.cancelled, true);
});

test('installR runs installs into one library one after the other', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-lib-'));
  try {
    const first = installR(['a', 'b'], repos, 'Rscript', lib, null);
    const second = installR(['c'], repos, 'Rscript', lib, null);
    await until(() => stub.calls.length >= 1);
    await settle();
    assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a']);

    stub.calls[0].finish();
    await until(() => stub.calls.length >= 2);
    await settle();
    assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a', 'b']);

    stub.calls[1].finish();
    assert.deepStrictEqual(await first, { success: true });
    await until(() => stub.calls.length >= 3);
    assert.strictEqual(stub.calls[2].pkg, 'c');
    stub.calls[2].finish();
    assert.deepStrictEqual(await second, { success: true });
  } finally {
    fs.rmSync(lib, { recursive: true, force: true });
  }
});

test('installR runs installs into different libraries at once', async (t) => {
  const stub = stubInstalls(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-libs-'));
  try {
    const first = installR(['a'], repos, 'Rscript', path.join(dir, 'one'), null);
    const second = installR(['c'], repos, 'Rscript', path.join(dir, 'two'), null);
    await until(() => stub.calls.length >= 2);
    assert.deepStrictEqual(stub.calls.map((c) => c.pkg).sort(), ['a', 'c']);
    stub.calls.forEach((c) => c.finish());
    await Promise.all([first, second]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('waitForInstall waits for the install running into a library', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-wait-'));
  try {
    await waitForInstall('Rscript', lib);

    const install = installR(['a'], repos, 'Rscript', lib, null);
    let waited = false;
    const wait = waitForInstall('Rscript', lib).then(() => { waited = true; });
    await until(() => stub.calls.length === 1);
    await settle();
    assert.strictEqual(waited, false);

    stub.calls[0].finish();
    await install;
    await wait;
    assert.strictEqual(waited, true);
  } finally {
    fs.rmSync(lib, { recursive: true, force: true });
  }
});

test('installR says when a package did not finish installing within 30 minutes', async (t) => {
  // The 30 minutes by default, and a limit of one minute, said in the singular.
  for (const [timeoutMs, words] of [[undefined, '30 minutes'], [60 * 1000, '1 minute']]) {
    const stub = stubInstalls(t);
    // The time limit's timer only; the waits below take turns of the event loop.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const done = installR(['DESeq2', 'airway'], repos, 'Rscript', null, null, { timeoutMs });
    for (let i = 0; i < 200 && stub.calls.length === 0; i++) await new Promise(setImmediate);
    assert.strictEqual(stub.calls.length, 1);

    // At the limit R is stopped, and then ends with an error.
    t.mock.timers.tick(timeoutMs ?? 30 * 60 * 1000);
    const err = Object.assign(new Error('Command failed'), { killed: false, signal: 'SIGTERM', code: null });
    stub.calls[0].finish(err);
    const result = await done;

    assert.strictEqual(result.success, false);
    assert.ok(result.error.startsWith(`The install of DESeq2 did not finish within ${words}.`), result.error);
    assert.strictEqual(stub.calls.length, 1);
    t.mock.reset();
  }
});

// Whether a process is still there.
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('installR ends R and every process R started when the time runs out',
  { skip: process.platform === 'win32' ? 'the stand-in for Rscript is a shell script' : false }, async (t) => {
    tempHome(t);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-timeout-'));
    const pids = () => ['r', 'child'].map((name) => readPid(path.join(dir, `${name}.pid`)));
    t.after(() => {
      // End what the stand-in started if the install left it running.
      for (const pid of pids()) {
        if (Number.isInteger(pid) && alive(pid)) process.kill(pid, 'SIGKILL');
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
    // A stand-in for Rscript that starts a process of its own, as R starts R
    // CMD INSTALL for a source package, and waits for it.
    const script = path.join(dir, 'fake-rscript');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      'sleep 60 >/dev/null 2>&1 &',
      `echo $! > "${dir}/child.pid"`,
      `echo $$ > "${dir}/r.pid"`,
      'wait',
      ''
    ].join('\n'), { mode: 0o755 });

    const result = await installR(['DESeq2'], repos, script, path.join(dir, 'lib'), null,
      { timeoutMs: 1000 });

    assert.strictEqual(result.success, false);
    assert.match(result.error, /^The install of DESeq2 did not finish within 1 second\./);
    const [rPid, childPid] = pids();
    assert.ok(Number.isInteger(rPid) && Number.isInteger(childPid), `ids: ${rPid}, ${childPid}`);
    await until(() => !alive(rPid) && !alive(childPid));
  });

// R can end with status 0 after the time limit: install.packages() only
// warns when the R CMD INSTALL it started is stopped, and R may see that
// before its own SIGTERM arrives.
test('installR says an install stopped at its time limit did not finish, though R then ends with status 0',
  { skip: process.platform === 'win32' ? 'the stand-in for Rscript is a shell script' : false }, async (t) => {
    tempHome(t);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-timeout-ok-'));
    t.after(() => {
      const pid = readPid(path.join(dir, 'r.pid'));
      if (Number.isInteger(pid) && alive(pid)) process.kill(pid, 'SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const script = path.join(dir, 'fake-rscript');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      "trap 'exit 0' TERM",
      `echo $$ > "${dir}/r.pid"`,
      'while :; do sleep 0.1; done',
      ''
    ].join('\n'), { mode: 0o755 });

    const result = await installR(['DESeq2'], repos, script, path.join(dir, 'lib'), null,
      { timeoutMs: 1000 });

    assert.strictEqual(result.success, false);
    assert.match(result.error, /^The install of DESeq2 did not finish within 1 second\./);
  });

function readPid(file) {
  try {
    return Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
  } catch {
    return null;
  }
}

// Run installR() with a stand-in for Rscript, a shell script whose lines are
// `lines`, written in a folder of the test's own, `dir` in the lines. The
// processes it records in `names`.pid there are ended when the test ends.
async function installWithStandIn(t, lines, names) {
  tempHome(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-stop-'));
  const pids = () => names.map((name) => readPid(path.join(dir, `${name}.pid`)));
  t.after(() => {
    for (const pid of pids()) {
      if (Number.isInteger(pid) && alive(pid)) process.kill(pid, 'SIGKILL');
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const script = path.join(dir, 'fake-rscript');
  fs.writeFileSync(script, ['#!/bin/sh', ...lines(dir), ''].join('\n'), { mode: 0o755 });
  const lib = path.join(dir, 'lib');
  const began = Date.now();
  const result = await installR(['DESeq2'], repos, script, lib, null, { timeoutMs: 1000 });
  return { result, took: Date.now() - began, lock: installLockPath(script, lib), pids };
}

test('installR ends within a few seconds of the time limit when a process R started ignores SIGTERM',
  { skip: process.platform === 'win32' ? 'the stand-in for Rscript is a shell script' : false }, async (t) => {
    // A process R started, like a build stuck in R CMD INSTALL, ignores
    // SIGTERM and holds R's output open for 30 seconds.
    const { result, took, lock, pids } = await installWithStandIn(t, (dir) => [
      'echo "building DESeq2"',
      `sh -c 'trap "" TERM; echo $$ > "${dir}/child.pid"; exec sleep 30' &`,
      'wait'
    ], ['child']);

    assert.strictEqual(result.success, false);
    assert.match(result.error, /^The install of DESeq2 did not finish within 1 second\.\n.*building DESeq2/s);
    // The time limit, a grace period of 3 seconds, and 3 seconds to spare.
    assert.ok(took < 7000, `the install took ${took} ms`);
    assert.ok(!fs.existsSync(lock), 'the lock is released');
    const [childPid] = pids();
    assert.ok(Number.isInteger(childPid), `id: ${childPid}`);
    await until(() => !alive(childPid));
  });

test('installR frees the library only once a process R started that ignores SIGTERM has ended, though it does not hold R\'s output',
  { skip: process.platform === 'win32' ? 'the stand-in for Rscript is a shell script' : false }, async (t) => {
    // R CMD INSTALL's output goes to /dev/null, as with install.packages(quiet
    // = TRUE), so R's output closes as soon as R ends, while the build it
    // started ignores SIGTERM and runs on.
    const { result, took, lock, pids } = await installWithStandIn(t, (dir) => [
      'echo "building DESeq2"',
      `sh -c 'trap "" TERM; echo $$ > "${dir}/child.pid"; exec sleep 30' >/dev/null 2>&1 &`,
      'wait'
    ], ['child']);

    const [childPid] = pids();
    assert.ok(Number.isInteger(childPid), `id: ${childPid}`);
    assert.ok(!alive(childPid), 'the build has ended when installR returns');
    assert.ok(!fs.existsSync(lock), 'the lock is released');
    assert.strictEqual(result.success, false);
    assert.match(result.error, /^The install of DESeq2 did not finish within 1 second\.\n.*building DESeq2/s);
    // The time limit, a grace period of 3 seconds, and 3 seconds to spare.
    assert.ok(took < 7000, `the install took ${took} ms`);
  });

test('installR ends with the time-limit message, and frees the library, when a process outside R\'s tree holds its output open',
  { skip: process.platform === 'win32' ? 'the stand-in for Rscript is a shell script' : false }, async (t) => {
    // A process R started that left R's tree, so that it is not stopped with
    // R, holds R's output open for 30 seconds.
    const warn = t.mock.method(console, 'warn', () => {});
    const { result, took, lock } = await installWithStandIn(t, (dir) => [
      'echo "building DESeq2"',
      `( sh -c 'echo $$ > "${dir}/stray.pid"; exec sleep 30' & )`,
      'exec sleep 60'
    ], ['stray']);

    assert.strictEqual(result.success, false);
    assert.match(result.error, /^The install of DESeq2 did not finish within 1 second\.\n.*building DESeq2/s);
    // The time limit, 5 seconds of waiting for R's output, and 4 seconds to spare.
    assert.ok(took < 10000, `the install took ${took} ms`);
    assert.ok(!fs.existsSync(lock), 'the lock is released');
    const said = warn.mock.calls.map((c) => c.arguments.join(' '));
    assert.ok(said.some((m) => /still held R's output 5 seconds after the install time limit/.test(m)), said.join('\n'));
  });

test('installR says in plain words when R writes more output than it can hold', async (t) => {
  const stub = stubInstalls(t);
  const done = installR(['DESeq2'], repos, 'Rscript', null, null);
  await until(() => stub.calls.length === 1);

  // execFile stops R when its output passes maxBuffer.
  const err = Object.assign(new Error('stdout maxBuffer length exceeded'),
    { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true, signal: 'SIGTERM' });
  stub.calls[0].finish(err, 'last line from R');
  const result = await done;

  assert.strictEqual(result.success, false);
  assert.match(result.error,
    /^R wrote more than 64 MB of output while installing DESeq2, so the install was stopped\.\nlast line from R$/);
});

test('installR fails, and frees the library, when reporting progress throws', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-throw-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const progress = (pkg) => {
    if (pkg === 'b') throw new Error('the window is gone');
  };
  const done = installR(['a', 'b'], repos, 'Rscript', lib, progress);
  await until(() => stub.calls.length === 1);

  stub.calls[0].finish();
  const result = await done;

  assert.strictEqual(result.success, false);
  assert.match(result.error, /the window is gone/);
  assert.strictEqual(stub.calls.length, 1);
  // The next install into the library does not wait for the failed one.
  await waitForInstall('Rscript', lib);
  assert.ok(!fs.existsSync(installLockPath('Rscript', lib)));
});

test('installR holds a lock in the library while it installs, naming the R process, and removes it when the install ends', async (t) => {
  const stub = stubInstalls(t);
  stub.pid = 424242;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-lock-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = installLockPath('Rscript', lib);
  assert.strictEqual(path.dirname(lock), path.resolve(lib));

  const done = installR(['a'], repos, 'Rscript', lib, null);
  await until(() => stub.calls.length === 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(lock, 'utf8')), { pid: process.pid, rPid: 424242 });
  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(lock));

  // A failed install removes it too.
  const failed = installR(['b'], repos, 'Rscript', lib, null);
  await until(() => stub.calls.length === 2);
  assert.ok(fs.existsSync(lock));
  stub.calls[1].finish(new Error('Command failed'));
  assert.strictEqual((await failed).success, false);
  assert.ok(!fs.existsSync(lock));
});

test("installR keeps the lock for R's default library in the user's shinyelectron folder", async (t) => {
  const stub = stubInstalls(t);
  const lock = installLockPath('/opt/R/bin/Rscript', null);
  assert.strictEqual(path.dirname(lock), path.join(os.homedir(), '.shinyelectron', 'install-locks'));
  assert.notStrictEqual(lock, installLockPath('/usr/bin/Rscript', null));

  const done = installR(['a'], repos, '/opt/R/bin/Rscript', null, null);
  await until(() => stub.calls.length === 1);
  assert.ok(fs.existsSync(lock));
  stub.calls[0].finish();
  await done;
  assert.ok(!fs.existsSync(lock));
});

// A lock as another app process writes it, `pid` being that process.
function writeLock(lib, info, { ageMs = 0 } = {}) {
  const lock = installLockPath('Rscript', lib);
  fs.writeFileSync(lock, JSON.stringify(info));
  if (ageMs) {
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(lock, then, then);
  }
  return lock;
}

// The id of a process that has ended.
function endedPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

test('installR waits while another app process installs into the library, and says so', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-other-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  // The process that started this test is alive and is not this one.
  const lock = writeLock(lib, { pid: process.ppid, rPid: null });
  let waits = 0;

  const done = installR(['a'], repos, 'Rscript', lib, null, { onWait: () => waits++, pollMs: 10 });
  await settle();
  await settle();
  assert.strictEqual(stub.calls.length, 0);
  assert.strictEqual(waits, 1);

  // The other install ends and removes its lock.
  fs.rmSync(lock);
  await until(() => stub.calls.length === 1);
  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.strictEqual(waits, 1);
});

test('installR waits while an R process another app process left behind still installs', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-orphan-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  // The app process quit; the R process it started is still installing.
  const lock = writeLock(lib, { pid: endedPid(), rPid: process.ppid });

  const done = installR(['a'], repos, 'Rscript', lib, null, { pollMs: 10 });
  await settle();
  await settle();
  assert.strictEqual(stub.calls.length, 0);

  fs.rmSync(lock);
  await until(() => stub.calls.length === 1);
  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
});

test('installR removes a lock whose processes have ended, or that is older than an install may take', async (t) => {
  const stub = stubInstalls(t);
  stub.auto = true;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-stale-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));

  writeLock(lib, { pid: endedPid(), rPid: endedPid() });
  assert.deepStrictEqual(await installR(['a'], repos, 'Rscript', lib, null, { pollMs: 10 }), { success: true });

  // A process id can be given to a new process, so a lock that has not
  // changed for longer than one package may take is left over too.
  writeLock(lib, { pid: process.ppid, rPid: process.ppid }, { ageMs: 32 * 60 * 1000 });
  assert.deepStrictEqual(await installR(['b'], repos, 'Rscript', lib, null, { pollMs: 10 }), { success: true });

  // So is one left by this process's id, as after a restart that got the same id.
  writeLock(lib, { pid: process.pid, rPid: endedPid() });
  assert.deepStrictEqual(await installR(['c'], repos, 'Rscript', lib, null, { pollMs: 10 }), { success: true });

  assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a', 'b', 'c']);
  assert.ok(!fs.existsSync(installLockPath('Rscript', lib)));
});

test("waitForInstall waits for another app process's install, says so once, and stops when cancelled", async (t) => {
  tempHome(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-waitlock-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  assert.strictEqual(await waitForInstall('Rscript', lib, { pollMs: 10 }), false);

  const lock = writeLock(lib, { pid: process.ppid, rPid: null });
  let waits = 0;
  let ended = false;
  const wait = waitForInstall('Rscript', lib, { onWait: () => waits++, pollMs: 10 })
    .then((waited) => { ended = true; return waited; });
  await settle();
  await settle();
  assert.strictEqual(ended, false);
  fs.rmSync(lock);
  assert.strictEqual(await wait, true);
  assert.strictEqual(waits, 1);

  writeLock(lib, { pid: process.ppid, rPid: null });
  let stopped = false;
  const cancelled = waitForInstall('Rscript', lib, { isCancelled: () => stopped, pollMs: 10 });
  await settle();
  stopped = true;
  assert.strictEqual(await cancelled, true);
});

test('installR tells R where to record its process id, and removes that record when the install ends', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-rpid-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const pidFile = installPidPath('Rscript', lib);
  assert.strictEqual(path.dirname(pidFile), path.resolve(lib));
  // One left by an earlier install goes when the lock is taken.
  fs.writeFileSync(pidFile, String(endedPid()));

  const done = installR(['a'], repos, 'Rscript', lib, null);
  await until(() => stub.calls.length === 1);
  assert.ok(!fs.existsSync(pidFile));
  assert.ok(stub.calls[0].code.includes(`writeLines(as.character(Sys.getpid()), ${JSON.stringify(pidFile)})`),
    stub.calls[0].code);
  // R records its id.
  fs.writeFileSync(pidFile, '4242');
  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(pidFile));
});

test('installR waits while the R process that recorded its id still installs, after Rscript has ended', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-rterm-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  // On Windows, R_HOME\bin\Rscript.exe runs R as a separate
  // R_HOME\bin\x64\Rscript.exe, which keeps installing when the app quits and
  // the first one is stopped: both ids in the lock have ended, and only the
  // id R recorded is still running.
  const lock = writeLock(lib, { pid: endedPid(), rPid: endedPid() });
  fs.writeFileSync(installPidPath('Rscript', lib), `${process.ppid}\n`);

  const done = installR(['a'], repos, 'Rscript', lib, null, { pollMs: 10 });
  await settle();
  await settle();
  assert.strictEqual(stub.calls.length, 0);
  assert.strictEqual(await waitForInstall('Rscript', lib, { isCancelled: () => true }), false);

  // R ends; the lock is left over and is removed.
  fs.writeFileSync(installPidPath('Rscript', lib), String(endedPid()));
  await until(() => stub.calls.length === 1);
  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(lock));
});

test('a lock not touched for a minute no longer counts its app process, and still counts its R process', async (t) => {
  tempHome(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-fresh-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  // An app process touches its lock while it installs, so a lock not
  // touched for two minutes names an app process that has ended; the
  // running process with that id is another one.
  writeLock(lib, { pid: process.ppid, rPid: null }, { ageMs: 2 * 60 * 1000 });
  assert.strictEqual(await waitForInstall('Rscript', lib, { pollMs: 10 }), false);

  // The R process it started keeps installing up to the install time limit.
  writeLock(lib, { pid: endedPid(), rPid: process.ppid }, { ageMs: 20 * 60 * 1000 });
  let stopped = false;
  const wait = waitForInstall('Rscript', lib, { isCancelled: () => stopped, pollMs: 10 });
  await settle();
  stopped = true;
  assert.strictEqual(await wait, true);

  // A fresh lock counts its app process.
  writeLock(lib, { pid: process.ppid, rPid: null }, { ageMs: 30 * 1000 });
  stopped = false;
  const fresh = waitForInstall('Rscript', lib, { isCancelled: () => stopped, pollMs: 10 });
  await settle();
  stopped = true;
  assert.strictEqual(await fresh, true);
});

test('installR touches its lock while it installs, and stops when the install ends', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-touch-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = installLockPath('Rscript', lib);
  const age = () => Date.now() - fs.statSync(lock).mtimeMs;

  const done = installR(['a'], repos, 'Rscript', lib, null, { touchMs: 20 });
  await until(() => stub.calls.length === 1);
  const then = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(lock, then, then);
  assert.ok(age() > 60 * 1000);
  await until(() => age() < 5000);

  stub.calls[0].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(lock));
  await settle();
  await settle();
  assert.ok(!fs.existsSync(lock));
});

const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0;

test('installR names the packages and the folder when it cannot write to the library', { skip: !canChmod }, async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-readonly-'));
  fs.chmodSync(lib, 0o555);
  t.after(() => {
    fs.chmodSync(lib, 0o755);
    fs.rmSync(lib, { recursive: true, force: true });
  });

  const result = await installR(['a', 'b'], repos, 'Rscript', lib, null);
  assert.deepStrictEqual(result, {
    success: false,
    error: `Could not install a, b: this app cannot write to the folder ${path.resolve(lib)}.`
  });
  assert.strictEqual(stub.calls.length, 0);
});

test('an install lock that cannot be read counts as held while it is fresh, and as no lock after a minute', { skip: !canChmod }, async (t) => {
  const stub = stubInstalls(t);
  stub.auto = true;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-unreadable-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = writeLock(lib, { pid: process.ppid, rPid: null });
  fs.chmodSync(lock, 0o000);

  // A read can fail for a moment while another process writes the lock, so
  // a fresh lock that cannot be read is still held.
  let stopped = false;
  const wait = waitForInstall('Rscript', lib, { isCancelled: () => stopped, pollMs: 10 });
  await settle();
  stopped = true;
  assert.strictEqual(await wait, true);
  assert.ok(fs.existsSync(lock));

  // Not touched for two minutes, it counts as no lock, and an install takes it.
  const then = new Date(Date.now() - 2 * 60 * 1000);
  fs.utimesSync(lock, then, then);
  assert.strictEqual(await waitForInstall('Rscript', lib, { pollMs: 10 }), false);
  assert.deepStrictEqual(await installR(['a'], repos, 'Rscript', lib, null, { pollMs: 10 }), { success: true });
  assert.ok(!fs.existsSync(lock));
});

test('installR gives R its code in a file, and removes the file when R ends', async (t) => {
  // R's front end on macOS and Linux passes -e code through echo, which
  // turns each pair of backslashes into one.
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-file-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const addresses = ['file:///C:\\repo\\'];

  const done = installR(['a'], addresses, 'Rscript', lib, null);
  await until(() => stub.calls.length === 1);
  const call = stub.calls[0];
  assert.strictEqual(call.args.length, 1);
  assert.ok(call.code.includes(rInstallCode('a', addresses, lib).slice(-200)), call.code);
  call.finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(call.file));
});

test('installR ends the install when its code file cannot be removed, as when R still has it open', async (t) => {
  const stub = stubInstalls(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-busy-'));
  // A temporary folder of its own, so that no install code file another run
  // left in the real one is removed, and counted, here.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-busy-tmp-'));
  t.after(() => {
    fs.rmSync(lib, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  t.mock.method(os, 'tmpdir', () => tmp);
  // On Windows, Node stops R_HOME\bin\Rscript.exe when R writes more than it
  // keeps, while R_HOME\bin\x64\Rscript.exe runs on with the code file open,
  // and Windows refuses to remove it.
  const rmSync = fs.rmSync;
  const kept = [];
  t.mock.method(fs, 'rmSync', (file, ...rest) => {
    if (/shinyelectron-install-[^/\\]*\.R$/.test(String(file))) {
      kept.push(file);
      throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${file}'`), { code: 'EBUSY' });
    }
    return rmSync.call(fs, file, ...rest);
  });
  t.after(() => kept.forEach((file) => rmSync.call(fs, file, { force: true })));

  const done = installR(['a'], repos, 'Rscript', lib, null);
  await until(() => stub.calls.length === 1);
  stub.calls[0].finish(Object.assign(new Error('stdout maxBuffer length exceeded'),
    { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true }));
  const result = await done;
  assert.strictEqual(result.success, false);
  assert.match(result.error, /^R wrote more than 64 MB of output while installing a/);
  assert.strictEqual(kept.length, 1);
  assert.ok(!fs.existsSync(installLockPath('Rscript', lib)));
});

test('installR installs without sharing the repository indexes when it cannot make a folder for them', async (t) => {
  const stub = stubInstalls(t);
  stub.auto = true;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-noindex-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  t.mock.method(fs, 'mkdtempSync', () => {
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  assert.deepStrictEqual(await installR(['a', 'b'], repos, 'Rscript', lib, null), { success: true });
  assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a', 'b']);
  assert.ok(stub.calls.every((c) => !c.code.includes('repos_')), stub.calls[0].code);
});

test('installR leaves alone a lock another process took after this one lost it, and installs no more packages', async (t) => {
  const stub = stubInstalls(t);
  stub.pid = 424242;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-lost-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = installLockPath('Rscript', lib);
  const warn = t.mock.method(console, 'warn', () => {});
  const progress = [];

  const done = installR(['a', 'b', 'c'], repos, 'Rscript', lib, (pkg) => progress.push(pkg), { touchMs: 20 });
  await until(() => stub.calls.length === 1);
  // The computer slept past the time limit: another process removed the
  // lock as left over and took it.
  const other = JSON.stringify({ pid: process.ppid, rPid: null });
  fs.writeFileSync(lock, other);
  const then = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(lock, then, then);
  await settle();
  await settle();
  // This process does not touch it,
  assert.ok(Date.now() - fs.statSync(lock).mtimeMs > 60 * 1000);
  // lets the package R is installing finish, and installs no more,
  stub.auto = true;
  stub.calls[0].finish();
  const result = await done;
  await settle();
  assert.deepStrictEqual(stub.calls.map((c) => c.pkg), ['a']);
  assert.deepStrictEqual(progress, ['a']);
  assert.deepStrictEqual(result, {
    success: false,
    error: `Another install took over the library ${path.resolve(lib)}, so this one stopped before installing b, c.`
  });
  // nor removes the lock when its install ends.
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), other);
  // It says once that it lost the lock.
  const said = warn.mock.calls.map((c) => c.arguments.join(' '));
  assert.strictEqual(said.filter((m) => /Lost the install lock/.test(m)).length, 1, said.join('\n'));
});

test('installR does not name its R process in a lock another install took as R started', async (t) => {
  tempHome(t);
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-lostatstart-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = installLockPath('Rscript', lib);
  const other = JSON.stringify({ pid: process.ppid, rPid: null });
  t.mock.method(console, 'warn', () => {});
  // Another process takes the lock while R starts, before installR() names
  // R's process id in it.
  const finishes = [];
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    fs.writeFileSync(lock, other);
    finishes.push(() => callback(null, '', ''));
    return { pid: 424242 };
  });
  // A check that fails leaves no install waiting for R.
  t.after(() => finishes.forEach((finish) => finish()));

  const done = installR(['a', 'b'], repos, 'Rscript', lib, null);
  await until(() => finishes.length === 1);
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), other);
  finishes[0]();
  const result = await done;
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), other);
  assert.strictEqual(finishes.length, 1);
  assert.deepStrictEqual(result, {
    success: false,
    error: `Another install took over the library ${path.resolve(lib)}, so this one stopped before installing b.`
  });
});

test('installR keeps its lock when the lock cannot be read for a moment', async (t) => {
  const stub = stubInstalls(t);
  stub.pid = 424242;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-busylock-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  const lock = installLockPath('Rscript', lib);
  const warn = t.mock.method(console, 'warn', () => {});
  // On Windows, a read fails with EBUSY or EPERM while another process, such
  // as a virus scanner, has the file open.
  const readFileSync = fs.readFileSync;
  const refusals = [];
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (refusals.length > 0 && path.resolve(String(file)) === path.resolve(lock)) {
      const code = refusals.shift();
      throw Object.assign(new Error(`${code}: cannot read '${file}'`), { code });
    }
    return readFileSync.call(fs, file, ...rest);
  });

  const done = installR(['a', 'b'], repos, 'Rscript', lib, null, { touchMs: 20 });
  await until(() => stub.calls.length === 1);
  refusals.push('EBUSY', 'EPERM');
  await until(() => refusals.length === 0);
  // It still touches the lock,
  const then = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(lock, then, then);
  await until(() => Date.now() - fs.statSync(lock).mtimeMs < 60 * 1000);
  // names its next R process in it,
  stub.pid = 434343;
  stub.calls[0].finish();
  await until(() => stub.calls.length === 2);
  assert.deepStrictEqual(JSON.parse(readFileSync.call(fs, lock, 'utf8')), { pid: process.pid, rPid: 434343 });
  // and removes it when its install ends,
  stub.calls[1].finish();
  assert.deepStrictEqual(await done, { success: true });
  assert.ok(!fs.existsSync(lock));
  // without saying it lost the lock.
  const said = warn.mock.calls.map((c) => c.arguments.join(' '));
  assert.ok(!said.some((m) => /Lost the install lock/.test(m)), said.join('\n'));
});

test('installR counts its lock as lost when the lock is gone or cannot be parsed', async (t) => {
  // In a library folder, and in R's default library, whose lock is in the
  // user's shinyelectron folder.
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-lostlock-'));
  t.after(() => fs.rmSync(lib, { recursive: true, force: true }));
  for (const [what, change, libPath, library] of [
    ['gone', (lock) => fs.rmSync(lock), lib, `the library ${path.resolve(lib)}`],
    ['unparsable', (lock) => fs.writeFileSync(lock, '{"pid":'), null, "R's default library"]
  ]) {
    const stub = stubInstalls(t);
    stub.pid = 424242;
    const lock = installLockPath('Rscript', libPath);
    const warn = t.mock.method(console, 'warn', () => {});

    const done = installR(['a', 'b'], repos, 'Rscript', libPath, null, { touchMs: 20 });
    await until(() => stub.calls.length === 1);
    change(lock);
    const before = fs.existsSync(lock) ? fs.readFileSync(lock, 'utf8') : null;
    await until(() => warn.mock.calls.some((c) => /Lost the install lock/.test(c.arguments.join(' '))));
    stub.auto = true;
    stub.calls[0].finish();
    assert.deepStrictEqual(await done, {
      success: false,
      error: `Another install took over ${library}, so this one stopped before installing b.`
    }, what);
    await settle();
    assert.strictEqual(stub.calls.length, 1, what);
    // It leaves the lock as it found it.
    assert.strictEqual(fs.existsSync(lock) ? fs.readFileSync(lock, 'utf8') : null, before, what);
    warn.mock.restore();
  }
});

test('installR removes repository index folders earlier runs left, once an hour old and not in use', async (t) => {
  const stub = stubInstalls(t);
  stub.auto = true;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-leftover-index-lib-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-leftover-index-'));
  t.after(() => {
    fs.rmSync(lib, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  t.mock.method(os, 'tmpdir', () => tmp);
  const make = (name, ageMs) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'repos_https%3A%2F%2Fexample.org%2Fsrc%2Fcontrib.rds'), '');
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(dir, then, then);
    return dir;
  };
  const hour = 60 * 60 * 1000;
  const ended = endedPid();
  // Each name holds the id of the app process that made it.
  const left = make(`shinyelectron-index-${ended}-AbC123`, 2 * hour);
  const inUse = make(`shinyelectron-index-${process.ppid}-AbC123`, 2 * hour);
  const recent = make(`shinyelectron-index-${ended}-XyZ789`, 10 * 60 * 1000);
  const other = make('shinyelectron-index-notes', 2 * hour);

  assert.deepStrictEqual(await installR(['a'], repos, 'Rscript', lib, null), { success: true });
  assert.ok(!fs.existsSync(left));
  assert.ok(fs.existsSync(inUse));
  assert.ok(fs.existsSync(recent));
  assert.ok(fs.existsSync(other));
  // The install's own folder names this process, and is gone once it ends.
  assert.match(stub.calls[0].code, new RegExp(`shinyelectron-index-${process.pid}-[A-Za-z0-9]{6}`));
  assert.deepStrictEqual(fs.readdirSync(tmp).sort(),
    [path.basename(inUse), path.basename(recent), path.basename(other)].sort());
});

test('installR removes install code files earlier runs left, once an hour old and not in use', async (t) => {
  const stub = stubInstalls(t);
  stub.auto = true;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-leftover-lib-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installr-leftover-'));
  t.after(() => {
    fs.rmSync(lib, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  t.mock.method(os, 'tmpdir', () => tmp);
  const make = (name, ageMs) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, '');
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(file, then, then);
    return file;
  };
  const hour = 60 * 60 * 1000;
  const ended = endedPid();
  // Each name holds the id of the app process that wrote it.
  const left = make(`shinyelectron-install-${ended}-0123456789abcdef.R`, 2 * hour);
  const unnamed = make('shinyelectron-install-0123456789abcdef.R', 2 * hour);
  const inUse = make(`shinyelectron-install-${process.ppid}-0123456789abcdef.R`, 2 * hour);
  const recent = make(`shinyelectron-install-${ended}-fedcba9876543210.R`, 10 * 60 * 1000);
  const other = make('notes.R', 2 * hour);

  assert.deepStrictEqual(await installR(['a'], repos, 'Rscript', lib, null), { success: true });
  assert.ok(!fs.existsSync(left));
  assert.ok(!fs.existsSync(unnamed));
  assert.ok(fs.existsSync(inUse));
  assert.ok(fs.existsSync(recent));
  assert.ok(fs.existsSync(other));
  // The install's own file names this process, and is gone once R ends.
  assert.match(path.basename(stub.calls[0].file), new RegExp(`^shinyelectron-install-${process.pid}-[0-9a-f]+\\.R$`));
  assert.deepStrictEqual(fs.readdirSync(tmp).sort(), [path.basename(inUse), path.basename(recent), 'notes.R'].sort());

  // A temporary folder that cannot be read does not stop the install.
  t.mock.method(fs, 'readdirSync', () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  });
  assert.deepStrictEqual(await installR(['b'], repos, 'Rscript', lib, null), { success: true });
});

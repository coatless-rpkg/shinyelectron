// Dependency checker -- checks and installs missing R/Python packages at launch
const childProcess = require('child_process');
const { execFileSync } = childProcess;
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  checkManifestSchema, logDebug, lastLines, delay, formatSeconds, killProcessTree
} = require('./utils');

/**
 * Read the dependencies manifest from the app directory.
 * @param {string} appPath - Path to the app directory.
 * @returns {object|null} Parsed manifest or null if not found.
 */
function readManifest(appPath) {
  const manifestPath = path.join(appPath, 'dependencies.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    checkManifestSchema(manifest, 'dependencies');
    return manifest;
  } catch (err) {
    console.warn('Failed to read dependencies.json:', err.message);
    return null;
  }
}

/**
 * Check which R packages are missing.
 * @param {string[]} packages - Package names to check.
 * @param {string} rscript - Path to Rscript executable.
 * @param {string|null} libPath - Library path to check (null = R default).
 * @returns {Promise<string[]>} List of missing package names.
 */
async function checkMissingR(packages, rscript, libPath) {
  if (packages.length === 0) return [];

  // Sanitize package names -- strip anything that isn't alphanumeric, dot, or dash
  const pkgList = packages.map(p => `"${p.replace(/[^a-zA-Z0-9._-]/g, '')}"`).join(',');
  // Use base R only -- no jsonlite required -- so this works with a bare R
  // (e.g. system strategy with minimal packages).  cat() prints one package
  // name per line; JS splits on newlines to get the missing list. The
  // library reaches R as an argument, as given: R's front end on macOS and
  // Linux turns each pair of backslashes in -e code into one. Without one,
  // R looks in all of its libraries.
  const rCode = 'lib <- commandArgs(TRUE)[1]; if (is.na(lib)) lib <- NULL; ' +
    `cat(setdiff(c(${pkgList}), rownames(installed.packages(lib.loc = lib))), sep="\\n")`;

  try {
    const result = execFileSync(rscript, ['-e', rCode, ...(libPath ? [libPath] : [])], {
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    // Split on newlines; filter empty strings produced by a trailing newline
    const lines = result.trim().split(/\r?\n/).filter(l => l.length > 0);
    return lines;
  } catch (err) {
    console.warn('Failed to check R packages:', err.message);
    return packages;
  }
}

/**
 * A manifest value that should be a list, as a list. A manifest written by
 * hand, or by a build that recorded a single entry as a string, may hold one.
 * @param {string[]|string|null|undefined} value - The manifest value.
 * @returns {string[]} The entries.
 */
function asList(value) {
  if (value === null || value === undefined) return [];
  return [].concat(value);
}

/**
 * Check which Python packages are missing.
 *
 * A package whose every requirement spec carries an environment marker that
 * is false on this machine (a Windows-only package on macOS, say) is not
 * missing: pip skips it, so it would be reported and "installed" again on
 * every start.
 * @param {string[]} packages - Package names to check.
 * @param {string} python - Path to Python executable.
 * @param {string[]} [requirements] - The requirement specs behind the names,
 *   with their environment markers. Without them every name is checked.
 * @returns {Promise<string[]>} List of missing package names.
 */
async function checkMissingPy(packages, python, requirements) {
  if (packages.length === 0) return [];

  // Use pip show to check installed packages (handles module-name mismatches
  // like opencv-python→cv2 and scikit-learn→sklearn, which importlib can't).
  // Markers are read with the packaging library, which pip carries a copy of;
  // a Python without either checks every name, as before.
  const tmpFile = path.join(os.tmpdir(), `shinyelectron-check-${crypto.randomBytes(8).toString('hex')}.py`);
  const pyScript = `import json, re, subprocess, sys
pkgs = ${JSON.stringify(packages)}
reqs = ${JSON.stringify(asList(requirements))}

def norm(name):
    return re.sub(r'[-_.]+', '-', name).lower()

applies = {}
try:
    try:
        from packaging.requirements import Requirement
    except ImportError:
        from pip._vendor.packaging.requirements import Requirement
    for spec in reqs:
        try:
            req = Requirement(spec)
            here = req.marker is None or req.marker.evaluate()
        except Exception:
            continue
        applies[norm(req.name)] = applies.get(norm(req.name), False) or here
except ImportError:
    pass

missing = []
for p in pkgs:
    if applies.get(norm(p)) is False:
        continue
    result = subprocess.run(
        [sys.executable, '-m', 'pip', 'show', p],
        capture_output=True, timeout=10
    )
    if result.returncode != 0:
        missing.append(p)
print(json.dumps(missing))
`;
  fs.writeFileSync(tmpFile, pyScript);

  try {
    const result = execFileSync(python, [tmpFile], {
      encoding: 'utf8',
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    fs.unlinkSync(tmpFile);
    return JSON.parse(result.trim());
  } catch (err) {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    console.warn('Failed to check Python packages:', err.message);
    return packages;
  }
}

/**
 * A string as an R string literal, with backslashes, double quotes and line
 * breaks escaped, so the value reaches R intact and cannot end the literal.
 * @param {string} value - The string.
 * @returns {string} R code for the string.
 */
function rString(value) {
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `"${escaped}"`;
}

/**
 * The R code that installs one package and everything it needs to run, and
 * fails unless the package loads, it is in the target library, and every
 * package it needs is installed. It installs what the package needs to run
 * (Depends, Imports, LinkingTo, followed to the end), not its suggestions.
 * The code works out the whole set itself and names every package to
 * install, since install.packages() does not look past a dependency that is
 * already installed, and a source-only package reached only through
 * ready-made builds would otherwise be missed with nothing load-testing it.
 * The set includes every installed package whose version, in the first
 * library that has it (the one R loads), does not meet a version requirement
 * that a package in the set states in the repository index. Base packages
 * come with R and are never installed; the closing load check reports one
 * that is too old. When a package is missing at the end, the code names it
 * before it fails, and the load check reports any other gap in R's own words.
 *
 * In an R that installs ready-made builds (.Platform$pkgType is not
 * "source", as on macOS and Windows), it takes a ready-made build when there
 * is one and the source otherwise, since some repositories (Bioconductor
 * annotation and experiment data) only offer source. A package without
 * compiled code whose source is newer than its ready-made build is installed
 * from source rather than as the older build. The packages without compiled
 * code that are installed from source go with type = "source": on macOS,
 * type = "both" installs the older ready-made build when every package of
 * the call has one. A package with compiled code and no ready-made build goes
 * with type = "both", which with install.packages.compile.from.source set to
 * "never" leaves it out rather than compiling it, and the closing check names
 * it. The ready-made builds are installed first, in a call of their own: a
 * portable R on macOS fixes their references to R's shared library only once
 * install.packages() returns, and a source package's load test loads its
 * dependencies. An R that only builds from source (Linux, Homebrew's R) stops
 * on type = "both", so there everything is installed with R's default type.
 *
 * The packages installed from source go one per call, each after every
 * package it reaches through any path, the package itself last. In one call
 * install.packages() orders them only by the dependencies it sees between
 * them, and a package may reach a source-only one only through a ready-made
 * build, so it could be installed, and load-tested, first. A package reaches
 * every package that each package it reaches does, so it reaches more of them
 * than any of those, and ordering by that count gives the order.
 *
 * With a target library, the code first adds it to R_LIBS_SITE, keeping R's
 * own site libraries. R CMD INSTALL builds and load-tests a source package in
 * R processes of its own, and a portable R's Rprofile.site resets the library
 * path of each to its own library plus the site libraries, dropping the
 * R_LIBS that names the target library. Without this, a source package whose
 * dependencies are in the target library fails its load test. Those processes
 * then read the user profile, so the code points R_PROFILE_USER at a profile
 * of its own: it runs the profile R would have read, then puts the target
 * library first, so a newer copy there of a package that comes with R (such
 * as Matrix) is the one the load test loads, as the app will. An error in the
 * user's profile is shown and does not stop the library from coming first.
 * Without a target library, R installs into its default library, which it
 * keeps first.
 *
 * With `pidFile`, R first writes its process id there. On Windows,
 * R_HOME\bin\Rscript.exe only starts R_HOME\bin\x64\Rscript.exe, which runs
 * R and keeps installing when the app quits and the first one is stopped, so
 * the id Node knows is not enough to tell whether an install is still running
 * (see readLock()).
 *
 * With `indexDir`, R shares the repository indexes it reads through that
 * folder: R keeps each index it downloads in its temporary folder and reads
 * it from there for an hour, so the code first copies the indexes in the
 * folder there, with their dates, and copies those it has back once it has
 * read them all. The R process of the next package then downloads none of
 * them again. A copy that fails only means downloading again.
 *
 * With `ifStillMissing`, the package itself is installed only when it is not
 * in the library, or older than a package in the set requires: a package an
 * earlier one of the same install brought in is not installed again. It is
 * still load-checked, as is every package.
 * @param {string} pkg - Package name.
 * @param {string[]} repos - Repository URLs.
 * @param {string|null} libPath - Target library path (null = R default).
 * @param {object} [options]
 * @param {string} [options.pidFile] - File for R's process id.
 * @param {string} [options.indexDir] - Folder for the repository indexes.
 * @param {boolean} [options.ifStillMissing] - Install the package itself
 *   only when it is missing or too old.
 * @returns {string} R code.
 */
function rInstallCode(pkg, repos, libPath, { pidFile, indexDir, ifStillMissing } = {}) {
  // Sanitize before interpolating into R code
  const safePkg = pkg.replace(/[^a-zA-Z0-9._-]/g, '');
  const p = `"${safePkg}"`;
  const repoStr = asList(repos).map(rString).join(', ');
  const lib = libPath ? rString(libPath) : null;
  const libArg = lib ? `, lib = ${lib}` : '';
  const checkLib = lib ? `lib.loc = ${lib}` : '';
  const install = (pkgs, type) =>
    `install.packages(${pkgs}, repos = r${type ? `, type = "${type}"` : ''}, quiet = TRUE, ` +
    `dependencies = FALSE${libArg})`;
  // Copy the repository indexes R keeps, named repos_*.rds, between its
  // temporary folder and `indexDir`, keeping their dates.
  const copyIndexes = (from, to, overwrite) =>
    `try(invisible(file.copy(list.files(${from}, "^repos_.*[.]rds$", full.names = TRUE), ${to}, ` +
    `overwrite = ${overwrite}, copy.date = TRUE)), silent = TRUE)`;
  // The package itself, or nothing when it may be there and is.
  const self = ifStillMissing
    ? `(if (${p} %in% rownames(installed.packages(${checkLib})) && !(${p} %in% old)) character(0) else ${p})`
    : p;
  return [
    ...(pidFile ? [`try(writeLines(as.character(Sys.getpid()), ${rString(pidFile)}))`] : []),
    ...(lib
      ? [
          `Sys.setenv(R_LIBS_SITE = paste(unique(c(${lib}, .Library.site)), collapse = .Platform$path.sep))`,
          'prof <- tempfile("shinyelectron-profile-", fileext = ".R")',
          'writeLines(c("local({", ' +
            'paste0("  f <- ", deparse(Sys.getenv("R_PROFILE_USER"))), ' +
            '"  if (!nzchar(f)) f <- if (file.exists(\'.Rprofile\')) \'.Rprofile\' else \'~/.Rprofile\'", ' +
            '"  if (file.exists(f)) try(source(f))", "})", ' +
            `paste0(".libPaths(c(", deparse(${lib}), ", .libPaths()))")), prof)`,
          'Sys.setenv(R_PROFILE_USER = prof)'
        ]
      : []),
    ...(indexDir ? [copyIndexes(rString(indexDir), 'tempdir()', 'FALSE')] : []),
    `r <- c(${repoStr})`,
    `libs <- ${lib ? `c(${lib}, .libPaths())` : '.libPaths()'}`,
    'have <- function() rownames(installed.packages(lib.loc = libs))',
    'w <- c("Depends", "Imports", "LinkingTo")',
    'src <- available.packages(repos = r, type = "source")',
    `need <- unique(c(${p}, tools::package_dependencies(${p}, db = src, which = w, recursive = TRUE)[[1L]]))`,
    // Installed packages that are older than a package in the set requires.
    'inst <- installed.packages(lib.loc = libs)',
    'inst <- inst[!duplicated(inst[, "Package"]), , drop = FALSE]',
    'specs <- trimws(unlist(strsplit(src[intersect(need, rownames(src)), w], ",")))',
    'specs <- specs[!is.na(specs) & grepl("(", specs, fixed = TRUE)]',
    'old <- unlist(lapply(specs, function(s) { ' +
      'at <- regexpr("(", s, fixed = TRUE); name <- trimws(substr(s, 1, at - 1)); ' +
      'cond <- substring(s, at + 1); ' +
      'op <- regmatches(cond, regexpr("[<>=!]+", cond)); ' +
      'ver <- regmatches(cond, regexpr("[0-9][0-9.-]*", cond)); ' +
      'v <- inst[match(name, inst[, "Package"]), "Version"]; ' +
      'if (is.na(v) || length(op) != 1 || length(ver) != 1 || ' +
      'do.call(op, list(package_version(v), package_version(ver)))) NULL else name }))',
    'base <- inst[inst[, "Priority"] %in% "base", "Package"]',
    `todo <- setdiff(c(setdiff(union(setdiff(need, have()), old), ${p}), ${self}), base)`,
    'todo <- todo[order(lengths(tools::package_dependencies(todo, db = src, which = w, recursive = TRUE)[todo]))]',
    'if (.Platform$pkgType != "source") { ' +
      'options(install.packages.compile.from.source = "never"); ' +
      'bin <- available.packages(repos = r, type = "binary"); ' +
      'ready <- intersect(todo, rownames(bin)); ' +
      'both <- intersect(ready, rownames(src)); ' +
      'newer <- package_version(src[both, "Version"], strict = FALSE) > ' +
      'package_version(bin[both, "Version"], strict = FALSE); ' +
      'ready <- setdiff(ready, both[(src[both, "NeedsCompilation"] %in% "no" & newer) %in% TRUE]); ' +
      'pure <- rownames(src)[src[, "NeedsCompilation"] %in% "no"]; ' +
      `if (length(ready) > 0) ${install('ready', 'binary')}; ` +
      `for (q in setdiff(todo, ready)) if (q %in% pure) ${install('q', 'source')} else ${install('q', 'both')} ` +
      `} else for (q in todo) ${install('q')}`,
    ...(indexDir ? [copyIndexes('tempdir()', rString(indexDir), 'TRUE')] : []),
    `ok <- tryCatch({ loadNamespace(${p}, lib.loc = libs); TRUE }, ` +
      'error = function(e) { message("Error: ", conditionMessage(e)); FALSE })',
    `gone <- setdiff(need, have()); if (!(${p} %in% rownames(installed.packages(${checkLib})))) gone <- union(${p}, gone)`,
    'if (length(gone) > 0) message("Packages that did not install: ", paste(gone, collapse = ", "))',
    'if (!ok || length(gone) > 0) quit(status = 1)'
  ].join('; ');
}

// How long R may take to install one package and everything it needs.
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;
// How long the processes R started have to end after the time limit before
// they are killed; see runInstall().
const INSTALL_STOP_GRACE_MS = 3000;
// How long after the time limit the install waits for R's output to close
// and for the processes R started to end.
const INSTALL_STOP_WAIT_MS = INSTALL_STOP_GRACE_MS + 2000;
// How often the install looks whether those processes have ended.
const INSTALL_STOP_POLL_MS = 100;
// The most output R may write while installing one package; Node stops R
// when it writes more.
const INSTALL_MAX_OUTPUT_MB = 64;

// The installs into each library, by libraryKey(): the promise that settles
// when the last one queued ends. See installR().
const libraryInstalls = new Map();

// The lock an install holds while it installs into a library; see installR().
const LOCK_FILE = '.shinyelectron-install.lock';
// How often a wait for another install looks at its lock.
const LOCK_POLL_MS = 1000;
// How often an install touches its lock to show its app process still runs.
const LOCK_TOUCH_MS = 15 * 1000;
// A lock not touched for longer than this names an app process that has
// ended: the running process with that id, if any, is another one.
const LOCK_FRESH_MS = 60 * 1000;
// A lock not touched for longer than one package may take is left over,
// whatever process ids it holds: the system may have given one of them to a
// new process.
const LOCK_LEFT_OVER_MS = INSTALL_TIMEOUT_MS + 60 * 1000;
// How long a lock that cannot be parsed yet counts as being written.
const LOCK_WRITE_MS = 10 * 1000;

const STOPPED = { success: false, cancelled: true, error: 'The package install was stopped.' };

/**
 * The key under which installR() queues the installs into one library.
 * @param {string} rscript - Path to Rscript.
 * @param {string|null} libPath - Target library path (null = R default).
 * @returns {string} The key.
 */
function libraryKey(rscript, libPath) {
  return libPath ? `library ${path.resolve(libPath)}` : `default library of ${rscript}`;
}

/**
 * The lock file of the installs into a library. It is in the library itself;
 * for R's default library, whose folder only R knows, it is in the user's
 * shinyelectron folder, named after the Rscript.
 * @param {string} rscript - Path to Rscript.
 * @param {string|null} libPath - Target library path (null = R default).
 * @returns {string} Path to the lock file.
 */
function installLockPath(rscript, libPath) {
  if (libPath) return path.join(path.resolve(libPath), LOCK_FILE);
  return path.join(os.homedir(), '.shinyelectron', 'install-locks', `${defaultLibraryId(rscript)}.lock`);
}

// The file in which the R process installing into a library records its
// process id (see rInstallCode()): the lock's file name, ending in .r-pid.
function pidPathOf(lockPath) {
  return lockPath.replace(/\.lock$/, '.r-pid');
}

/**
 * The file in which the R process installing into a library records its
 * process id, next to the library's lock.
 * @param {string} rscript - Path to Rscript.
 * @param {string|null} libPath - Target library path (null = R default).
 * @returns {string} Path to the file.
 */
function installPidPath(rscript, libPath) {
  return pidPathOf(installLockPath(rscript, libPath));
}

// The name under which the lock of an R's default library is kept.
function defaultLibraryId(rscript) {
  return crypto.createHash('sha256').update(String(rscript)).digest('hex').slice(0, 16);
}

// The process id in a file, or null.
function readPid(file) {
  const text = readText(file);
  return text === null ? null : Number.parseInt(text.trim(), 10);
}

/**
 * Whether a process is running.
 * @param {number} pid - Process id.
 * @returns {boolean}
 */
function processRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // The process exists but belongs to another user.
    return err.code === 'EPERM';
  }
}

/**
 * Read a lock and decide whether the install that holds it is still running:
 * the app process that wrote it is running, other than this one, or an R
 * process installing a package is, by the id Node started it with or the id
 * R recorded itself (see rInstallCode()). The app process touches the lock
 * while it installs, so its id counts only while the lock is fresh; a system
 * that gave the id to a new process cannot keep the lock for longer. The R
 * process may run on without the app, so its ids count until the lock is
 * left over. This process only looks at a lock when it is not installing into
 * that library itself, so a lock with its own process id was left by an
 * earlier process that had the same id. A read can fail for a moment, as
 * while another process writes the lock, so a lock that cannot be read counts
 * as held while it is fresh and as no lock after that.
 * @param {string} lockPath - Path to the lock file.
 * @returns {{held: boolean, text: ?string, unreadable?: boolean}} The lock's
 *   text, or null when there is no lock or it cannot be read.
 */
function readLock(lockPath) {
  let modified;
  let text;
  try {
    modified = fs.statSync(lockPath).mtimeMs;
    text = fs.readFileSync(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { held: false, text: null };
    if (modified !== undefined && Date.now() - modified < LOCK_FRESH_MS) {
      logDebug(`Could not read the install lock ${lockPath} (${err.code || err.message}); it is fresh, so it counts as held`);
      return { held: true, text: null };
    }
    logDebug(`Could not read the install lock ${lockPath} (${err.code || err.message}); counting it as no lock`);
    return { held: false, text: null, unreadable: true };
  }
  const age = Date.now() - modified;
  if (age > LOCK_LEFT_OVER_MS) return { held: false, text };
  let info;
  try {
    info = JSON.parse(text);
  } catch {
    return { held: age < LOCK_WRITE_MS, text };
  }
  const appRunning = age < LOCK_FRESH_MS && info.pid !== process.pid && processRunning(info.pid);
  const rRunning = processRunning(info.rPid) || processRunning(readPid(pidPathOf(lockPath)));
  return { held: appRunning || rRunning, text };
}

/**
 * Take the lock of a library, waiting while another install holds it. A lock
 * whose install has ended is removed.
 * @param {string} lockPath - Path to the lock file.
 * @param {object} options
 * @param {function} options.isCancelled - Returns true once the wait should end.
 * @param {function} [options.onWait] - Called once if it has to wait.
 * @param {number} options.pollMs - How often to look at the lock.
 * @returns {Promise<boolean>} False when the wait was cancelled.
 */
async function takeInstallLock(lockPath, { isCancelled, onWait, pollMs }) {
  const pidPath = pidPathOf(lockPath);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  let told = false;
  for (;;) {
    try {
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, rPid: null }), { flag: 'wx' });
      // The id an earlier install's R recorded is not this install's. Each R
      // this install starts writes its own over it, so a failure here only
      // costs a log line.
      try {
        fs.rmSync(pidPath, { force: true });
      } catch (rmErr) {
        logDebug(`Could not remove ${pidPath}: ${rmErr.message}`);
      }
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const { held, text, unreadable } = readLock(lockPath);
    if (!held) {
      // Remove it only if it is still the lock that was read, not a new one
      // another process has just taken. A lock that cannot be read counts as
      // no lock.
      if (unreadable || (text !== null && readText(lockPath) === text)) {
        logDebug(`Removing a left-over install lock: ${lockPath}`);
        fs.rmSync(lockPath, { force: true });
      }
      continue;
    }
    if (isCancelled()) return false;
    if (!told && onWait) {
      told = true;
      onWait();
    }
    await delay(pollMs);
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// Whether a lock still names this process. A lock that is gone, that cannot
// be parsed, or that names another process is lost. Any other error reading
// it, such as EBUSY or EPERM while another process has the file open on
// Windows, says nothing either way: the lock still counts as this process's,
// and is read again at the next touch.
function ownsLock(lockPath) {
  let text;
  try {
    text = fs.readFileSync(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    logDebug(`Could not read the install lock ${lockPath}: ${err.message}`);
    return true;
  }
  try {
    return JSON.parse(text).pid === process.pid;
  } catch {
    return false;
  }
}

/**
 * Remove the lock of a library, and the R process id next to it, if this
 * process holds it.
 * @param {string} lockPath - Path to the lock file.
 */
function releaseInstallLock(lockPath) {
  try {
    if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) {
      fs.rmSync(pidPathOf(lockPath), { force: true });
      fs.rmSync(lockPath, { force: true });
    }
  } catch { /* no lock, or not ours */ }
}

/**
 * Wait until no install runs into a library: none from this app process,
 * including the installs queued behind the one running, and none from another
 * app process, as seen by the library's lock (see installR()).
 * @param {string} rscript - Path to Rscript.
 * @param {string|null} libPath - Target library path (null = R default).
 * @param {object} [options]
 * @param {function} [options.isCancelled] - Returns true once the wait
 *   should end.
 * @param {function} [options.onWait] - Called once if it has to wait.
 * @param {number} [options.pollMs] - How often to look at the lock.
 * @returns {Promise<boolean>} Whether it had to wait; resolves right away
 *   when no install runs.
 */
async function waitForInstall(rscript, libPath, { isCancelled = () => false, onWait, pollMs = LOCK_POLL_MS } = {}) {
  const key = libraryKey(rscript, libPath);
  const lockPath = installLockPath(rscript, libPath);
  let waited = false;
  for (;;) {
    if (isCancelled()) return waited;
    const queued = libraryInstalls.get(key);
    if (!queued && !readLock(lockPath).held) return waited;
    if (!waited) {
      waited = true;
      if (onWait) onWait();
    }
    await (queued ? Promise.race([queued, delay(pollMs)]) : delay(pollMs));
  }
}

/**
 * Install missing R packages, one per call so progress counts packages.
 *
 * Installs into one library run one after the other, never at once: two R
 * processes writing to one library fail to lock it or leave packages half
 * installed. Within this app process a queue keeps them apart. Between app
 * processes a lock file does (installLockPath()): it holds the id of this
 * process and of the R process installing a package, R records its own id
 * next to it (installPidPath()), this process touches it while it installs,
 * and it is removed when the install ends, whether it succeeded or not. An
 * install that finds the lock of another install that is still running waits
 * for it (see readLock()). When the app
 * quits during an install, R finishes the package it is installing, so the
 * lock stays until that R process has ended. An install that is stopped ends
 * after the package being installed, since R stopped in the middle leaves a
 * lock folder behind. So does one that finds another install has taken its
 * lock, as after the computer slept for longer than an install may take.
 * @param {string[]} packages - Packages to install.
 * @param {string[]} repos - CRAN-like repository URLs.
 * @param {string} rscript - Path to Rscript.
 * @param {string|null} libPath - Target library path (null = R default).
 * @param {function} onProgress - Callback: (packageName, index, total) => void
 * @param {object} [options]
 * @param {function} [options.isCancelled] - Returns true once the install
 *   should stop; asked before each package and while waiting for another
 *   install.
 * @param {function} [options.onWait] - Called once if it waits for another
 *   install.
 * @param {number} [options.pollMs] - How often a wait looks at the lock.
 * @param {number} [options.touchMs] - How often the install touches its lock.
 * @param {number} [options.timeoutMs] - How long R may take to install one
 *   package.
 * @returns {Promise<{success: boolean, cancelled?: boolean, error?: string}>}
 *   Never rejects: an error becomes { success: false, error }.
 */
function installR(packages, repos, rscript, libPath, onProgress,
  { isCancelled = () => false, onWait, pollMs = LOCK_POLL_MS, touchMs = LOCK_TOUCH_MS,
    timeoutMs = INSTALL_TIMEOUT_MS } = {}) {
  const key = libraryKey(rscript, libPath);
  const options = { isCancelled, onWait, pollMs, touchMs, timeoutMs };
  const run = (libraryInstalls.get(key) || Promise.resolve())
    .then(() => installLocked(packages, repos, rscript, libPath, onProgress, options))
    .catch((err) => ({ success: false, error: `Could not install ${packages.join(', ')}: ${err.message}` }));
  const ended = run.then(() => {});
  libraryInstalls.set(key, ended);
  ended.then(() => {
    if (libraryInstalls.get(key) === ended) libraryInstalls.delete(key);
  });
  return run;
}

// The install under the library's lock; see installR().
async function installLocked(packages, repos, rscript, libPath, onProgress,
  { isCancelled, onWait, pollMs, touchMs, timeoutMs }) {
  const lockPath = installLockPath(rscript, libPath);
  const folder = libPath ? path.resolve(libPath) : path.dirname(lockPath);
  let indexDir = null;
  removeLeftOverCode();
  try {
    if (libPath) fs.mkdirSync(libPath, { recursive: true });
    if (!(await takeInstallLock(lockPath, { isCancelled, onWait, pollMs }))) return STOPPED;
  } catch (err) {
    return { success: false, error: folderFailure(packages, folder, err) };
  }
  // A process that was stopped for longer than the time limit, as by a
  // computer that slept, can find that another process took its lock as left
  // over. From then on it leaves that lock alone, and installs no more
  // packages once the one R is installing ends.
  let lost = false;
  const stillOurs = () => {
    if (!lost && !ownsLock(lockPath)) {
      lost = true;
      console.warn(`Lost the install lock ${lockPath} to another install; leaving it alone`);
    }
    return !lost;
  };
  // Show other app processes that this one still runs (see readLock()).
  const touch = setInterval(() => {
    if (!stillOurs()) return;
    try {
      const now = new Date();
      fs.utimesSync(lockPath, now, now);
    } catch (err) {
      logDebug(`Could not touch the install lock ${lockPath}: ${err.message}`);
    }
  }, touchMs);
  if (touch.unref) touch.unref();
  try {
    // Name the R process in the lock, so another app process waits for it
    // even if this one quits.
    const started = (rPid) => {
      if (!stillOurs()) return;
      try {
        fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, rPid }));
      } catch (err) {
        console.warn(`Could not update the install lock ${lockPath}: ${err.message}`);
      }
    };
    // The R processes of the packages share the repository indexes they
    // read through a folder of their own (see rInstallCode()). Without one,
    // each downloads them again.
    try {
      indexDir = fs.mkdtempSync(path.join(os.tmpdir(), `shinyelectron-index-${process.pid}-`));
    } catch (err) {
      logDebug(`Could not make a folder for the repository indexes: ${err.message}`);
    }
    // The packages one by one. Each after the first was missing when the
    // library was checked, so if it is there now an earlier one brought it in.
    const pidFile = pidPathOf(lockPath);
    const total = packages.length;
    for (let i = 0; i < total; i++) {
      if (isCancelled()) return STOPPED;
      if (!stillOurs()) return { success: false, error: takenOver(libPath, packages.slice(i)) };
      const pkg = packages[i];
      if (onProgress) onProgress(pkg, i, total);
      const code = rInstallCode(pkg, repos, libPath, { pidFile, indexDir, ifStillMissing: i > 0 });
      const { err, stdout, stderr, timedOut } = await runInstall(rscript, code, started, timeoutMs);
      // R stopped at the time limit may still end with status 0, as when
      // install.packages() sees R CMD INSTALL stopped first and only warns.
      if (err || timedOut) {
        return { success: false, error: installFailure(pkg, err, stdout, stderr, timedOut && timeoutMs) };
      }
    }
    return { success: true };
  } finally {
    clearInterval(touch);
    releaseInstallLock(lockPath);
    if (indexDir) {
      try {
        fs.rmSync(indexDir, { recursive: true, force: true });
      } catch (err) {
        logDebug(`Could not remove the folder of the repository indexes ${indexDir}: ${err.message}`);
      }
    }
  }
}

// The error for an install that stopped before installing `rest` because
// another install took its library's lock.
function takenOver(libPath, rest) {
  const library = libPath ? `the library ${path.resolve(libPath)}` : "R's default library";
  return `Another install took over ${library}, so this one stopped before installing ${rest.join(', ')}.`;
}

// The error for an install that could not use its library folder, or the
// folder of its lock.
function folderFailure(packages, folder, err) {
  const names = packages.join(', ');
  if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) {
    return `Could not install ${names}: this app cannot write to the folder ${folder}.`;
  }
  return `Could not install ${names} into the folder ${folder}: ${err.message}`;
}

// The install code files runInstall() writes, and the folders for the
// repository indexes installLocked() makes, named after the app process.
const CODE_FILE = /^shinyelectron-install-(?:(\d+)-)?[0-9a-f]+\.R$/;
const INDEX_FOLDER = /^shinyelectron-index-(\d+)-[A-Za-z0-9]{6}$/;
// A code file or index folder older than this was left by an install that
// has ended, unless the app process named in it still runs.
const CODE_LEFT_OVER_MS = 60 * 60 * 1000;

// Remove the install code files and index folders that earlier runs left in
// the temporary folder, as when the app quit during an install. One stays
// while the app process named in it runs, since one of its installs may
// still use it. Any error only costs a log line.
function removeLeftOverCode() {
  let names;
  try {
    names = fs.readdirSync(os.tmpdir());
  } catch (err) {
    logDebug(`Could not look for left-over install code: ${err.message}`);
    return;
  }
  for (const name of names) {
    const match = name.match(CODE_FILE) || name.match(INDEX_FOLDER);
    if (!match) continue;
    const file = path.join(os.tmpdir(), name);
    try {
      if (match[1] && processRunning(Number(match[1]))) continue;
      if (Date.now() - fs.statSync(file).mtimeMs < CODE_LEFT_OVER_MS) continue;
      fs.rmSync(file, { recursive: true, force: true });
    } catch (err) {
      logDebug(`Could not remove left-over install code ${file}: ${err.message}`);
    }
  }
}

// Run R's install code, asynchronously so the main process stays free while
// R installs, and tell `started` the id of the R process. R reads the code
// from a file of its own, removed when R ends: R's front end on macOS and
// Linux passes code given with -e through echo, which turns each pair of
// backslashes into one, so a quoted Windows address or path would not reach
// R as written.
//
// At the time limit, R is stopped with every process it started
// (killProcessTree()), so that no R installs into the library once its lock
// is released: on Windows, R_HOME\bin\Rscript.exe only starts
// R_HOME\bin\x64\Rscript.exe, which runs R, and on every system R runs R CMD
// INSTALL for each source package. On macOS and Linux, those that still run
// INSTALL_STOP_GRACE_MS later are killed. The result comes once R's output
// has closed and, after the time limit, once none of the processes R started
// that were stopped still runs, since R CMD INSTALL may write its output
// elsewhere (install.packages(quiet = TRUE) sends it to a null device). It
// comes INSTALL_STOP_WAIT_MS after the time limit at the latest, with the
// last of R's output so far if R's output is still open: a process that left
// R's tree, or one taskkill could not stop, may hold it. When R writes more
// than Node keeps, Node stops only the process it started. A file R still
// has open then stays, since Windows refuses to remove it; a later install
// removes it (removeLeftOverCode()).
function runInstall(rscript, rCode, started, timeoutMs = INSTALL_TIMEOUT_MS) {
  const id = crypto.randomBytes(8).toString('hex');
  const file = path.join(os.tmpdir(), `shinyelectron-install-${process.pid}-${id}.R`);
  fs.writeFileSync(file, `${rCode}\n`, { flag: 'wx', mode: 0o600 });
  return new Promise((resolve) => {
    let timedOut = false;
    let timer = null;
    let giveUp = null;
    let poll = null;
    let ended = false;
    // The processes R started that were stopped at the time limit.
    let stopping = [];
    // R's result, once its output has closed.
    let finished = null;
    const end = (result) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      clearTimeout(giveUp);
      clearInterval(poll);
      try {
        fs.rmSync(file, { force: true });
      } catch (rmErr) {
        logDebug(`Could not remove the install code ${file}: ${rmErr.message}`);
      }
      resolve(result);
    };
    const endOnceStopped = () => {
      if (finished && !stopping.some(processRunning)) end(finished);
    };
    const child = childProcess.execFile(rscript, [file], {
      maxBuffer: INSTALL_MAX_OUTPUT_MB * 1024 * 1024,
      encoding: 'utf8'
    }, (err, stdout, stderr) => {
      finished = { err, stdout, stderr, timedOut };
      endOnceStopped();
      if (!ended) poll = setInterval(endOnceStopped, INSTALL_STOP_POLL_MS);
    });
    // The last of R's output, for a result that does not wait for all of it.
    let heard = '';
    const hear = (chunk) => {
      heard = `${heard}${chunk}`.slice(-16384);
    };
    if (child && child.stdout) child.stdout.on('data', hear);
    if (child && child.stderr) child.stderr.on('data', hear);
    timer = setTimeout(() => {
      timedOut = true;
      stopping = killProcessTree(child, { wait: false, descendants: true, graceMs: INSTALL_STOP_GRACE_MS });
      giveUp = setTimeout(() => {
        const what = finished ? 'was still running' : "still held R's output";
        console.warn(`A process R started ${what} ${formatSeconds(INSTALL_STOP_WAIT_MS)} ` +
          'after the install time limit, so the install ended without waiting for it.');
        end(finished || { err: new Error('R did not end after the time limit'), stdout: heard, stderr: '', timedOut });
      }, INSTALL_STOP_WAIT_MS);
    }, timeoutMs);
    if (child && child.pid) started(child.pid);
  });
}

// A time limit in words: whole minutes in minutes.
function limitInWords(ms) {
  if (ms % 60000 !== 0) return formatSeconds(ms);
  const minutes = ms / 60000;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

// The error for a package R did not install, with R's last lines;
// `timedOut` is the time limit R was stopped at, if it was.
function installFailure(pkg, err, stdout, stderr, timedOut) {
  const said = lastLines(`${stderr || ''}\n${stdout || ''}`, 15);
  const tail = said ? `\n${said}` : '';
  // Node stops R when it writes more than maxBuffer, and runInstall() when
  // the time runs out. R stopped at the time limit may end with no error.
  if (err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return `R wrote more than ${INSTALL_MAX_OUTPUT_MB} MB of output while installing ${pkg}, so the install was stopped.${tail}`;
  }
  if (timedOut) {
    return `The install of ${pkg} did not finish within ${limitInWords(timedOut)}.${tail}`;
  }
  return `Failed to install ${pkg}:\n${said || err.message}`;
}

/**
 * The package name of a Python requirement spec, as shinyelectron's R side
 * reads it ("pandas==2.2.3", "shiny[theme]", "numpy ; python_version < '3.12'").
 * @param {string} spec - A requirement spec.
 * @returns {string} The package name.
 */
function requirementName(spec) {
  return spec.split(/[>=<!~;@\[,(]/)[0].trim();
}

/**
 * The requirement specs to install for the missing Python packages: each
 * spec whose name is missing, keeping its version and environment marker.
 * A manifest written before specs were recorded installs the names.
 * @param {string[]} missing - Missing package names, from manifest.packages.
 * @param {object} manifest - The dependencies manifest.
 * @returns {string[]} Requirement specs for pip.
 */
function requirementsFor(missing, manifest) {
  if (!Array.isArray(manifest.requirements)) return missing;
  const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
  const wanted = new Set(missing.map(normalize));
  const specs = manifest.requirements.filter(r => wanted.has(normalize(requirementName(r))));
  return specs.length > 0 ? specs : missing;
}

/**
 * pip arguments to install requirement specs from binary wheels: the first
 * index URL as the main index, the rest as extra ones.
 * @param {string[]} requirements - Requirement specs.
 * @param {string[]} indexUrls - Package index URLs (empty = pip's default).
 * @param {string|null} libPath - Target directory (null = default).
 * @returns {string[]} Arguments for python.
 */
function pipInstallArgs(requirements, indexUrls, libPath) {
  const args = ['-m', 'pip', 'install', '--only-binary', ':all:'];
  const urls = asList(indexUrls).filter(u => u);
  if (urls.length > 0) {
    args.push('-i', urls[0]);
    for (const url of urls.slice(1)) args.push('--extra-index-url', url);
  }
  if (libPath) args.push('--target', libPath);
  args.push(...requirements);
  return args;
}

/**
 * Install missing Python packages (binary only).
 * @param {string[]} packages - Requirement specs to install.
 * @param {string[]} indexUrls - PyPI index URLs.
 * @param {string} python - Path to Python.
 * @param {string|null} libPath - Target directory (null = default).
 * @param {function} onProgress - Callback: (packageName, index, total) => void
 * @returns {Promise<{success: boolean, error?: string}>}
 */
function installPy(packages, indexUrls, python, libPath, onProgress) {
  return new Promise((resolve) => {
    if (onProgress) onProgress(packages[0], 0, packages.length);

    // Install using the provided Python (which may be a venv Python
    // created by native-py.js, avoiding PEP 668 errors)
    const installCmd = python;
    if (libPath) fs.mkdirSync(libPath, { recursive: true });
    const args = pipInstallArgs(packages, indexUrls, libPath);

    try {
      execFileSync(installCmd, args, {
        timeout: 600000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      resolve({ success: true });
    } catch (err) {
      const stderr = err.stderr ? err.stderr.toString().trim() : '';
      const detail = stderr || err.message;
      resolve({ success: false, error: `Failed to install packages: ${detail}` });
    }
  });
}

/**
 * Check Linux system dependencies from manifest.
 * @param {object} manifest - Dependencies manifest with system_deps field.
 * @returns {string[]} List of missing system packages.
 */
function checkSystemDeps(manifest) {
  if (process.platform !== 'linux') return [];
  if (!manifest.system_deps) return [];

  let depsToCheck = [];
  try {
    const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
    if (/debian|ubuntu/i.test(osRelease)) {
      depsToCheck = manifest.system_deps.debian || [];
    } else if (/fedora|rhel|centos/i.test(osRelease)) {
      depsToCheck = manifest.system_deps.fedora || [];
    }
  } catch { return []; }

  if (depsToCheck.length === 0) return [];

  const missing = [];
  for (const dep of depsToCheck) {
    try {
      execFileSync('dpkg', ['-s', dep], { stdio: 'ignore' });
    } catch {
      try {
        execFileSync('rpm', ['-q', dep], { stdio: 'ignore' });
      } catch {
        missing.push(dep);
      }
    }
  }
  return missing;
}

// --- Preferences ---

const PREFS_BASE = path.join(os.homedir(), '.shinyelectron', 'apps');

/**
 * Read saved preferences for an app.
 * @param {string} appSlug - App slug identifier.
 * @returns {object|null} Preferences or null.
 */
function readPreferences(appSlug) {
  const prefsPath = path.join(PREFS_BASE, appSlug, 'preferences.json');
  if (!fs.existsSync(prefsPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
  } catch { return null; }
}

/**
 * Save preferences for an app.
 * @param {string} appSlug - App slug identifier.
 * @param {object} prefs - Preferences to save.
 */
function savePreferences(appSlug, prefs) {
  const prefsDir = path.join(PREFS_BASE, appSlug);
  fs.mkdirSync(prefsDir, { recursive: true });
  fs.writeFileSync(path.join(prefsDir, 'preferences.json'), JSON.stringify(prefs, null, 2));
}

/**
 * Resolve the library path for package installation.
 * @param {string} appSlug - App slug.
 * @param {object} config - Backend config (may have lib_path).
 * @param {object|null} prefs - Saved preferences.
 * @returns {string|null} Resolved library path, or null for system default.
 */
function resolveLibPath(appSlug, config, prefs) {
  if (prefs && prefs.lib_path) {
    if (prefs.lib_path === 'app-local') {
      return path.join(os.homedir(), '.shinyelectron', 'libraries', appSlug);
    }
    if (prefs.lib_path !== 'system') {
      return prefs.lib_path;
    }
    return null;
  }

  if (config && config.lib_path) {
    if (config.lib_path === 'app-local') {
      return path.join(os.homedir(), '.shinyelectron', 'libraries', appSlug);
    }
    if (config.lib_path !== 'system' && config.lib_path !== null) {
      return config.lib_path;
    }
  }

  return null;
}

module.exports = {
  readManifest,
  checkMissingR,
  checkMissingPy,
  installR,
  waitForInstall,
  installLockPath,
  installPidPath,
  rInstallCode,
  lastLines,
  installPy,
  requirementsFor,
  pipInstallArgs,
  asList,
  checkSystemDeps,
  readPreferences,
  savePreferences,
  resolveLibPath
};

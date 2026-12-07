// Native R Shiny backend -- spawns Rscript child process running shiny::runApp()
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  waitForServer, findAvailablePort, killProcessTree, isProcessRunning, waitForExit,
  startSupersededError, startupTimeoutMs, formatSeconds, sortCandidatesByVersion,
  reportRuntimeCandidates, meetsMinimumVersion, logDebug, resolveRuntimeManifestPath
} = require('./utils');
const { readChildTree } = require('./resource-usage');

class NativeRBackend extends EventEmitter {
  constructor() {
    super();
    this.rProcess = null;
    // The R process that answered as the server: set when it is ready,
    // cleared by stop() and the next start(); see readUsage().
    this.servingProcess = null;
    // The server's row in Help > Resource Usage.
    this.usageLabel = 'R server';
    // Bumped by every start() and stop(); see start().
    this.startToken = 0;
    // Ends the prompt wait of the current start, if any; see waitForPrompt().
    this.cancelPrompt = null;
  }

  /**
   * Wait for the answer to one of start()'s prompts. stop() and a newer
   * start() end the wait with START_SUPERSEDED, so a superseded start
   * settles instead of staying pending forever.
   * @param {string[]} events - The events that answer the prompt; their
   *   listeners are removed once the wait ends.
   * @param {function} executor - Registers those listeners; called with
   *   (resolve, reject) like a Promise executor.
   * @returns {Promise<*>}
   */
  waitForPrompt(events, executor) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (settle, value) => {
        if (finished) return;
        finished = true;
        if (this.cancelPrompt === cancel) this.cancelPrompt = null;
        for (const event of events) this.removeAllListeners(event);
        settle(value);
      };
      const cancel = () => finish(reject, startSupersededError());
      this.cancelPrompt = cancel;
      executor((value) => finish(resolve, value), (err) => finish(reject, err));
    });
  }

  /**
   * Scan common R installation directories.
   * @returns {Array<{version:string,path:string}>|null} Candidate R installs
   *   sorted newest-first, or null if none are found.
   */
  findRscriptInCommonLocations() {
    const candidates = [];

    if (process.platform === 'win32') {
      // Windows: R installs to Program Files\R\R-x.y.z\
      const searchDirs = [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'R'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'R')
      ];

      for (const searchDir of searchDirs) {
        if (!fs.existsSync(searchDir)) continue;
        try {
          const entries = fs.readdirSync(searchDir).filter(d => d.startsWith('R-'));
          for (const entry of entries) {
            const rscriptPath = path.join(searchDir, entry, 'bin', 'Rscript.exe');
            if (fs.existsSync(rscriptPath)) {
              candidates.push({ version: entry.replace('R-', ''), path: rscriptPath });
            }
          }
        } catch { /* ignore permission errors */ }
      }
    } else if (process.platform === 'darwin') {
      // macOS: rig installs multiple versions to R.framework/Versions/x.y/
      const versionsDir = '/Library/Frameworks/R.framework/Versions';
      if (fs.existsSync(versionsDir)) {
        try {
          const entries = fs.readdirSync(versionsDir).filter(d => /^\d+\.\d+/.test(d));
          for (const entry of entries) {
            const rscriptPath = path.join(versionsDir, entry, 'Resources', 'bin', 'Rscript');
            if (fs.existsSync(rscriptPath)) {
              candidates.push({ version: entry, path: rscriptPath });
            }
          }
        } catch { /* ignore */ }
      }

      // Also check the Current symlink (CRAN default) and Homebrew
      const macPaths = [
        { path: '/Library/Frameworks/R.framework/Resources/bin/Rscript', version: '0.0.0' },
        { path: '/opt/homebrew/bin/Rscript', version: '0.0.0' },
        { path: '/usr/local/bin/Rscript', version: '0.0.0' }
      ];
      for (const entry of macPaths) {
        if (fs.existsSync(entry.path)) {
          // Avoid duplicates from rig scan
          if (!candidates.some(c => c.path === entry.path)) {
            candidates.push(entry);
          }
        }
      }
    } else {
      // Linux: package manager, source installs, rig
      const linuxPaths = [
        '/usr/bin/Rscript',
        '/usr/local/bin/Rscript'
      ];
      // rig/r-hub installs to /opt/R/x.y.z/bin/
      const optR = '/opt/R';
      if (fs.existsSync(optR)) {
        try {
          const entries = fs.readdirSync(optR).filter(d => /^\d+\.\d+/.test(d));
          for (const entry of entries) {
            const rscriptPath = path.join(optR, entry, 'bin', 'Rscript');
            if (fs.existsSync(rscriptPath)) {
              candidates.push({ version: entry, path: rscriptPath });
            }
          }
        } catch { /* ignore */ }
      }
      for (const p of linuxPaths) {
        if (fs.existsSync(p)) {
          candidates.push({ version: '0.0.0', path: p });
        }
      }
    }

    if (candidates.length === 0) return null;
    sortCandidatesByVersion(candidates);
    reportRuntimeCandidates(this, 'R', candidates);
    return candidates;
  }

  /**
   * Find the Rscript executable.
   * Priority: cached auto-downloaded runtime > bundled runtime > system PATH > common locations
   * @param {object} config - Backend configuration.
   * @returns {string} Path to Rscript executable.
   */
  findRscript(config, appPath) {
    this.emit('status', { phase: 'finding_runtime', message: 'Looking for R...' });

    // Check for bundled runtime embedded in the Electron app
    // Resolve ASAR-unpacked path (runtime files are extracted outside app.asar)
    let appBasePath = path.join(__dirname, '..');
    const unpackedBase = appBasePath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedBase !== appBasePath && fs.existsSync(unpackedBase)) {
      appBasePath = unpackedBase;
    }
    const runtimeDir = path.join(appBasePath, 'runtime', 'R');
    if (fs.existsSync(runtimeDir)) {
      // Search for Rscript in the bundled portable-r directory
      try {
        const entries = fs.readdirSync(runtimeDir);
        for (const entry of entries) {
          const subdir = path.join(runtimeDir, entry);
          if (!fs.statSync(subdir).isDirectory()) continue;
          // Check for portable-r-{version} subdirectory inside
          const subEntries = fs.readdirSync(subdir);
          for (const sub of subEntries) {
            if (sub.startsWith('portable-r-')) {
              const rscriptName = process.platform === 'win32' ? 'Rscript.exe' : 'Rscript';
              const candidate = path.join(subdir, sub, 'bin', rscriptName);
              if (fs.existsSync(candidate)) {
                logDebug(`Found bundled R: ${candidate}`);
                this.emit('status', { phase: 'runtime_found', message: `Found bundled R: ${sub}` });
                return candidate;
              }
            }
          }
          // Also check flat layout: runtime/R/{version}/bin/Rscript
          const flatCandidate = path.join(subdir, 'bin', process.platform === 'win32' ? 'Rscript.exe' : 'Rscript');
          if (fs.existsSync(flatCandidate)) {
            logDebug(`Found bundled R: ${flatCandidate}`);
            this.emit('status', { phase: 'runtime_found', message: `Found bundled R` });
            return flatCandidate;
          }
        }
      } catch (err) {
        console.warn('Error checking bundled runtime:', err.message);
      }
    }

    // 3. Check for auto-downloaded runtime via manifest
    if (config && config.runtime_strategy === 'auto-download') {
      try {
        const manifestPath = resolveRuntimeManifestPath(appPath);
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          const { findCachedRuntime } = require('./runtime-downloader');
          const cached = findCachedRuntime(manifest);
          if (cached) {
            this.emit('status', { phase: 'runtime_found', message: `Found R: ${cached}` });
            return cached;
          }
        }
      } catch (err) {
        console.warn('Failed to check cached runtime:', err.message);
      }
    }

    // 3. Try system PATH first
    const pathCmd = process.platform === 'win32' ? 'Rscript.exe' : 'Rscript';
    try {
      const { execFileSync } = require('child_process');
      execFileSync(pathCmd, ['--version'], { stdio: 'ignore' });
      this.emit('status', { phase: 'runtime_found', message: `Found R: ${pathCmd}` });
      return pathCmd; // Found on PATH
    } catch {
      // Not on PATH, try common locations
    }

    // 4. Scan common installation directories
    const candidates = this.findRscriptInCommonLocations();
    if (candidates && candidates.length > 0) {
      this.emit('status', { phase: 'runtime_found', message: `Found R: ${candidates[0].path}` });
      return candidates[0].path;
    }

    // 5. Last resort -- return default and let it fail with a clear error
    this.emit('status', { phase: 'runtime_found', message: `Found R: ${pathCmd}` });
    return pathCmd;
  }

  /**
   * The Bioconductor release (major.minor) already installed in a library.
   * R runs alongside the main process, which goes on meanwhile; an R that
   * hangs is stopped and counts as none after timeoutMs. What R writes is
   * kept off the console; a failure is logged with it.
   * @param {string} rscript - Path to Rscript.
   * @param {string|null} libPath - The library (null = R's default ones).
   * @param {object} [options]
   * @param {number} [options.timeoutMs] - How long R may take.
   * @returns {Promise<string|null>} The release, or null when there is none.
   *   Never rejects.
   */
  readBiocVersion(rscript, libPath, { timeoutMs = 30000 } = {}) {
    const { execFile } = require('child_process');
    return new Promise((resolve) => {
      // The library reaches R as an argument: R's front end on macOS and
      // Linux turns each pair of backslashes in -e code into one.
      const child = execFile(rscript, ['-e',
        'lib <- commandArgs(TRUE)[1]; if (is.na(lib)) lib <- NULL; ' +
        'v <- tryCatch(packageVersion("BiocVersion", lib.loc = lib), error = function(e) NULL); ' +
        'if (!is.null(v)) cat(paste(v$major, v$minor, sep = "."))',
        ...(libPath ? [libPath] : [])
      ], { encoding: 'utf8', timeout: timeoutMs }, (err, out) => {
        if (!err) {
          resolve((String(out).match(/\d+\.\d+/) || [])[0] || null);
          return;
        }
        // execFile says `killed` of an R it stopped at the time limit, and
        // stops one that writes more than it keeps with an error of its own.
        if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && err.killed) {
          console.warn(`R did not report the installed BiocVersion within ${formatSeconds(timeoutMs)}; going on as if it is not installed`);
        } else {
          logDebug(`Could not read the installed BiocVersion: ${err.message}`);
        }
        resolve(null);
      });
      // R gets no input: execFile takes no stdio option, so its input is
      // closed at once, which R reads as empty, as it read 'ignore'.
      if (child && child.stdin) child.stdin.end();
    });
  }

  /**
   * The packages the install prompt lists: the missing ones, and BiocVersion
   * when an install from a Bioconductor release will add it (see installPlan()
   * in start()), as read from the library the check used, which is the one
   * the install uses unless the user picks another in the prompt. The prompt
   * needs no network: the release comes from the dependency file's addresses,
   * or for a system app from the release table saved at build time. When that
   * cannot tell whether the library's BiocVersion is kept, BiocVersion is in
   * `maybe` instead.
   * @param {string} rscript - Path to Rscript.
   * @param {string|null} libPath - The library the check used.
   * @param {object} manifest - The dependency file.
   * @param {string[]} missing - The missing packages.
   * @param {string|null} rVersion - The R version.
   * @returns {Promise<{listed: string[], maybe: string[]}>}
   */
  async promptList(rscript, libPath, manifest, missing, rVersion) {
    const checker = require('./dependency-checker');
    const bioc = require('./bioconductor');
    const perUser = Boolean(manifest.bioconductor?.per_user);
    const fromAddresses = bioc.reposBiocRelease(checker.asList(manifest.repos));
    if ((!perUser && !fromAddresses) || missing.includes('BiocVersion')) {
      return { listed: missing, maybe: [] };
    }
    // A library without BiocVersion gets one, whatever the release.
    const installed = await this.readBiocVersion(rscript, libPath);
    if (!installed) return { listed: ['BiocVersion', ...missing], maybe: [] };
    let release = fromAddresses;
    if (perUser) {
      const saved = manifest.bioconductor.releases || [];
      const picked = saved.length > 0 ? bioc.pickBiocRelease(rVersion, saved, installed) : null;
      if (!picked) return { listed: missing, maybe: ['BiocVersion'] };
      release = picked.release;
    }
    return { listed: bioc.withBiocVersion(missing, release, installed), maybe: [] };
  }

  /**
   * Start the native R Shiny server.
   * @param {object} options
   * @param {string} options.appPath - Path to the Shiny app directory.
   * @param {number} options.port - Port to listen on.
   * @param {object} options.config - Backend configuration.
   * @returns {Promise<{port: number}>} Resolves when the Shiny server is
   *   ready. Rejects with code 'START_SUPERSEDED' when stop() or a newer
   *   start() supersedes this one.
   */
  async start({ appPath, port, config }) {
    // stop() and any later start() supersede this start. From then on it must
    // not spawn R, report status, or touch this.rProcess: the backend is
    // shared, so all of those now belong to whatever runs next.
    const token = ++this.startToken;
    const superseded = () => token !== this.startToken;
    const throwIfSuperseded = () => {
      if (superseded()) throw startSupersededError();
    };
    // Nothing is serving for this start until its own R process is ready.
    this.servingProcess = null;
    if (this.cancelPrompt) this.cancelPrompt();

    // Clear only this backend's one-shot interactive handlers from a prior
    // start(); do NOT removeAllListeners(), which would also wipe the main
    // process's 'status'/'error' subscribers and freeze the lifecycle UI.
    this.removeAllListeners('runtime-selected');
    this.removeAllListeners('install-packages');
    this.removeAllListeners('skip-install');

    // Resolve ASAR-unpacked base path for runtime and library access
    let appBasePath = path.join(__dirname, '..');
    const unpackedStart = appBasePath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedStart !== appBasePath && fs.existsSync(unpackedStart)) {
      appBasePath = unpackedStart;
    }

    let rscript = this.findRscript(config || {}, appPath);

    // For auto-download strategy, download runtime if not found on system
    if (config && config.runtime_strategy === 'auto-download') {
      try {
        const manifestPath = resolveRuntimeManifestPath(appPath);
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          const { findCachedRuntime, downloadRuntime } = require('./runtime-downloader');

          if (!findCachedRuntime(manifest)) {
            const { isOnline } = require('./utils');
            const online = await isOnline();
            throwIfSuperseded();
            if (!online) {
              this.emit('status', {
                phase: 'error',
                message: 'This app needs to download R on first launch but no internet connection was detected.\n\nPlease check your network connection and try again.'
              });
              throw new Error('No internet connection for runtime download');
            }
            logDebug('R runtime not found, downloading...');
            this.emit('status', { phase: 'downloading_runtime', message: 'Downloading R runtime...' });
            rscript = await downloadRuntime(manifest, (msg, pct) => {
              logDebug(`[Runtime] ${msg}`);
              if (!superseded()) {
                this.emit('status', { phase: 'downloading_runtime', message: `[Runtime] ${msg}` });
              }
            });
            throwIfSuperseded();
          }
        }
      } catch (err) {
        throwIfSuperseded();
        this.emit('status', { phase: 'error', message: `Failed to set up R runtime: ${err.message}`, detail: { stderr: err.message } });
        throw new Error(`Failed to set up R runtime: ${err.message}`);
      }
    }

    // Runtime version picker
    const promptVersion = config?.prompt_runtime_version ?? false;
    const checker = require('./dependency-checker');
    const bioc = require('./bioconductor');
    const manifest = checker.readManifest(appPath);
    const appSlugPicker = config?.app_slug || 'default';
    const pickerPrefs = checker.readPreferences(appSlugPicker);

    // An auto-download app whose dependency file names a Bioconductor
    // release keeps the R it downloaded: the build chose that release for
    // this R's version, and another R may need another release. So it shows
    // no picker and does not use an R picked before.
    const keepsDownloadedR = config?.runtime_strategy === 'auto-download' &&
      bioc.reposBiocRelease(checker.asList(manifest?.repos)) !== null;

    if (keepsDownloadedR) {
      if (promptVersion || pickerPrefs?.runtime_path) {
        logDebug('Using the downloaded R, which matches the Bioconductor release in dependencies.json');
      }
    } else if (pickerPrefs && pickerPrefs.runtime_path) {
      // The user's saved runtime preference
      if (fs.existsSync(pickerPrefs.runtime_path)) {
        rscript = pickerPrefs.runtime_path;
        this.emit('status', { phase: 'runtime_found', message: `Using saved R: ${rscript}` });
      }
    } else if (promptVersion) {
      // Check if multiple versions were found
      const rCandidates = this.findRscriptInCommonLocations();
      if (rCandidates && rCandidates.length > 1) {
        this.emit('status', {
          phase: 'runtime_versions_found',
          message: `Found ${rCandidates.length} R installations`,
          detail: { versions: rCandidates }
        });

        // Wait for user selection
        const selectedPath = await this.waitForPrompt(['runtime-selected'], (resolve) => {
          this.once('runtime-selected', (data) => {
            // Save preference
            const currentPrefs = checker.readPreferences(appSlugPicker) || {};
            currentPrefs.runtime_path = data.runtimePath;
            checker.savePreferences(appSlugPicker, currentPrefs);
            resolve(data.runtimePath);
          });
        });
        throwIfSuperseded();

        rscript = selectedPath;
        this.emit('status', { phase: 'runtime_found', message: `Selected R: ${rscript}` });
      }
    }

    // Verify the resolved R meets the minimum version Shiny needs. A too-old
    // system R otherwise fails later with a cryptic package or runApp error;
    // this surfaces a clear, actionable message instead. Bundled and
    // downloaded runtimes are controlled by shinyelectron and always pass.
    const R_MIN_VERSION = '4.4.0';
    let rVersion = null;
    try {
      const { execFileSync } = require('child_process');
      const rVersionOut = execFileSync(
        rscript,
        ['-e', "cat(paste(R.version$major, R.version$minor, sep = '.'))"],
        { encoding: 'utf8' }
      );
      rVersion = (String(rVersionOut).match(/\d+\.\d+(?:\.\d+)?/) || [])[0];
      if (rVersion && !meetsMinimumVersion(rVersion, R_MIN_VERSION)) {
        this.emit('status', {
          phase: 'error',
          message: `This app requires R ${R_MIN_VERSION} or newer, but the R found on your system is ${rVersion}.\n\nPlease update R from https://www.r-project.org and try again.`,
          detail: { found: rVersion, required: R_MIN_VERSION }
        });
        throw new Error(`R ${rVersion} is below the required ${R_MIN_VERSION}`);
      }
    } catch (err) {
      if (err && /below the required/.test(err.message)) throw err;
      // Could not determine the R version (probe failed); log and continue
      // rather than block launch on an inconclusive check.
      logDebug(`Could not determine R version for the minimum-version check: ${err.message}`);
    }

    // Check and install dependencies (skip for bundled: the build installed them)
    const isBundled = fs.existsSync(path.join(appBasePath, 'runtime', 'R'));

    if (!isBundled && manifest && manifest.packages && manifest.packages.length > 0) {
      this.emit('status', { phase: 'checking_packages', message: 'Checking R packages...' });

      const appSlug = config?.app_slug || 'default';
      const prefs = checker.readPreferences(appSlug);
      const libPath = checker.resolveLibPath(appSlug, config, prefs);

      // Another install may be running into this library: an earlier start's,
      // as when the user went back to the launcher during an install and
      // opened an app that shares the library, or another app's. Wait for it
      // to end, so the check below sees what it installed, and say so.
      const reportWaiting = () => {
        if (superseded()) return;
        this.emit('status', {
          phase: 'checking_packages',
          message: 'Waiting for another install into this library to finish...'
        });
      };
      const waited = await checker.waitForInstall(rscript, libPath, {
        isCancelled: superseded, onWait: reportWaiting
      });
      throwIfSuperseded();
      if (waited) this.emit('status', { phase: 'checking_packages', message: 'Checking R packages...' });

      // Pass the user lib path directly.  The bundled-R branch (isBundled) is
      // handled above by skipping this block entirely; when !isBundled the
      // runtime/R tree does not exist so a bundledLibCheck would always be
      // false -- that dead check has been removed.
      const missing = await checker.checkMissingR(manifest.packages, rscript, libPath);
      throwIfSuperseded();

      // The repositories to install the missing packages from into `lib`, and
      // the packages to install. Apps that need Bioconductor choose its
      // release here, for this user's R, and install from the configured
      // repositories plus that release's three. An app that installs
      // Bioconductor packages also installs BiocVersion from their release,
      // first, unless the library has it: BiocVersion records the release in
      // the library, which a later launch keeps to (see pickBiocRelease()),
      // so one library does not mix releases.
      const installPlan = async (lib) => {
        const repos = checker.asList(manifest.repos);
        let release = null;
        let installed = null;
        let from = repos;

        if (manifest.bioconductor?.per_user) {
          // The release table and the library's BiocVersion, read side by side.
          const [table, inLibrary] = await Promise.all([
            bioc.fetchBiocTable(manifest.bioconductor.releases || []),
            this.readBiocVersion(rscript, lib)
          ]);
          installed = inLibrary;
          const picked = bioc.pickBiocRelease(rVersion, table, installed);
          if (!picked) throw new Error(bioc.noBiocReleaseMessage(rVersion));
          logDebug(`Bioconductor release ${picked.release}${picked.devel ? ' (devel)' : ''} for R ${rVersion}`);
          release = picked.release;
          from = [...repos, ...bioc.biocRepoUrls(release)];
        } else {
          // The release the build chose, in the dependency file's addresses.
          release = bioc.reposBiocRelease(repos);
          if (release) installed = await this.readBiocVersion(rscript, lib);
        }

        return { repos: from, packages: bioc.withBiocVersion(missing, release, installed) };
      };

      // A stopped start installs no more packages and reports nothing more.
      const installOptions = { isCancelled: superseded, onWait: reportWaiting };
      const reportProgress = (pkg, idx, total) => {
        if (superseded()) return;
        this.emit('status', { phase: 'installing_packages', message: `Installing ${pkg}...`, detail: { index: idx, total } });
      };

      // Install the missing packages into `lib`, reporting a failure as
      // install_error. Throws START_SUPERSEDED once the start is superseded.
      const installMissing = async (lib) => {
        let plan;
        try {
          plan = await installPlan(lib);
        } catch (err) {
          throwIfSuperseded();
          this.emit('status', { phase: 'install_error', message: err.message });
          throw err;
        }
        throwIfSuperseded();

        const result = await checker.installR(
          plan.packages, plan.repos, rscript, lib, reportProgress, installOptions
        );
        throwIfSuperseded();

        if (!result.success) {
          this.emit('status', { phase: 'install_error', message: result.error });
          throw new Error(result.error);
        }
      };

      if (missing.length > 0) {
        const promptBeforeInstall = config?.prompt_before_install ?? false;
        const systemDeps = checker.checkSystemDeps(manifest);

        if (promptBeforeInstall && !prefs) {
          const { listed, maybe } = await this.promptList(rscript, libPath, manifest, missing, rVersion);
          throwIfSuperseded();
          const count = listed.length === 1
            ? '1 package needs'
            : `${listed.length} packages need`;
          const also = maybe.length > 0 ? `, plus ${maybe.join(', ')} if the library does not have it` : '';
          // Emit confirmation request and wait for user action via IPC
          this.emit('status', {
            phase: 'awaiting_install_confirmation',
            message: `${count} to be installed${also}`,
            detail: { missing: listed, maybe, all: manifest.packages, system_deps: systemDeps }
          });

          await this.waitForPrompt(['install-packages', 'skip-install'], (resolveInstall, rejectInstall) => {
            this.once('install-packages', async (data) => {
              const chosenPath = data.libPath === 'app-local'
                ? path.join(os.homedir(), '.shinyelectron', 'libraries', appSlug)
                : data.libPath === 'system' ? null : data.libPath;

              checker.savePreferences(appSlug, { lib_path: data.libPath });

              // stop() has already ended the wait of a superseded start, so
              // from then on this handler does nothing more.
              try {
                await installMissing(chosenPath);
                resolveInstall();
              } catch (err) {
                if (!superseded()) rejectInstall(err);
              }
            });

            this.once('skip-install', () => resolveInstall());
          });
          throwIfSuperseded();
        } else {
          // Auto-install
          if (systemDeps.length > 0) {
            this.emit('status', { phase: 'checking_packages', message: `System libraries may be needed: ${systemDeps.join(', ')}` });
          }

          await installMissing(libPath);
        }
      }
    }

    // Find an available port, retrying on conflicts
    const actualPort = await findAvailablePort(
      port,
      (attempted, next) => {
        if (superseded()) return;
        this.emit('status', { phase: 'port_conflict', message: `Port ${attempted} in use, trying ${next}...` });
      }
    );
    throwIfSuperseded();

    this.emit('status', { phase: 'starting_server', message: 'Starting R Shiny server...' });

    return new Promise((resolve, reject) => {
      // Guard so the start() promise settles exactly once.
      let settled = false;
      const settle = (fn, arg) => { if (settled) return; settled = true; fn(arg); };

      // Resolve library path -- check for bundled library first
      const bundledLib = path.join(appBasePath, 'runtime', 'R', 'library');
      const checker2 = require('./dependency-checker');
      const userLibPath = checker2.resolveLibPath(config?.app_slug || 'default', config, checker2.readPreferences(config?.app_slug || 'default'));

      // Build .libPaths() with bundled lib (if exists) and user lib (if set)
      // Escape paths to prevent R code injection via crafted directory names
      const libPaths = [];
      if (fs.existsSync(bundledLib)) libPaths.push(bundledLib.replace(/\\/g, '/').replace(/"/g, '\\"'));
      if (userLibPath) libPaths.push(userLibPath.replace(/\\/g, '/').replace(/"/g, '\\"'));

      const safeAppPath = appPath.replace(/\\/g, '/').replace(/'/g, "\\'").replace(/"/g, '\\"');

      let rCode;
      if (libPaths.length > 0) {
        const libPathsR = libPaths.map(p => `"${p}"`).join(', ');
        rCode = `.libPaths(c(${libPathsR}, .libPaths())); shiny::runApp('${safeAppPath}', port = ${actualPort}, host = '127.0.0.1', launch.browser = FALSE)`;
      } else {
        rCode = `shiny::runApp('${safeAppPath}', port = ${actualPort}, host = '127.0.0.1', launch.browser = FALSE)`;
      }

      logDebug(`Starting R Shiny server on port ${actualPort}...`);
      logDebug(`Rscript command: ${rscript}`);
      logDebug(`App path: ${appPath}`);

      const child = spawn(rscript, ['-e', rCode], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env }
      });
      this.rProcess = child;

      // Settle a superseded start without reporting anything or touching
      // this.rProcess; stop the child it spawned if that is still running.
      const abandon = () => {
        if (isProcessRunning(child)) killProcessTree(child);
        settle(reject, startSupersededError());
      };

      let stderr = '';

      child.stdout.on('data', (data) => {
        logDebug(`[R stdout] ${data.toString().trim()}`);
      });

      child.stderr.on('data', (data) => {
        const msg = data.toString().trim();
        stderr += msg + '\n';
        logDebug(`[R stderr] ${msg}`);
        if (superseded()) return;

        // Surface R's progress as lifecycle status updates so the splash
        // screen shows what's happening instead of sitting frozen.
        if (/Listening on/.test(msg)) {
          this.emit('status', { phase: 'starting_server', message: 'R server listening, loading app...' });
        } else if (/Loading required package/.test(msg)) {
          const pkg = msg.replace(/.*Loading required package:\s*/, '');
          this.emit('status', { phase: 'starting_server', message: `Loading package: ${pkg}` });
        } else if (/Downloading.*font/i.test(msg)) {
          this.emit('status', { phase: 'starting_server', message: msg.trim() });
        } else if (/Attaching package/.test(msg)) {
          const pkg = msg.replace(/.*Attaching package:\s*/, '').replace(/['']/g, '');
          this.emit('status', { phase: 'starting_server', message: `Attaching: ${pkg}` });
        }
      });

      // The child ended on its own rather than through stop() or this start's
      // timeout. A crash, including death by a signal (a segfault, the OOM
      // killer), is reported whenever it happens; a clean exit before the
      // server answered fails the start at once instead of after the startup
      // timeout.
      const reportExit = (code, signal) => {
        if (signal || (code !== null && code !== 0)) {
          const msg = `R process exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`;
          console.error(msg);
          console.error(`R stderr output:\n${stderr}`);
          this.emit('status', {
            phase: 'server_crashed',
            message: msg,
            detail: { stderr, code, signal }
          });
          // Reject immediately instead of waiting out the readiness poll.
          settle(reject, new Error(`${msg}\n\nR stderr output:\n${stderr}`));
        } else if (!settled) {
          const msg = 'R exited before the Shiny server was ready.';
          this.emit('status', { phase: 'error', message: msg, detail: { stderr } });
          settle(reject, new Error(`${msg}\n\nR stderr output:\n${stderr}`));
        }
      };

      child.on('error', (err) => {
        if (this.rProcess !== child) {
          if (superseded()) abandon();
          return;
        }
        this.rProcess = null;
        if (superseded()) {
          abandon();
          return;
        }
        const error = new Error(`Failed to start Rscript: ${err.message}\n\nIs R installed and Rscript on your PATH?`);
        this.emit('status', { phase: 'error', message: error.message, detail: { stderr } });
        settle(reject, error);
      });

      child.on('close', (code, signal) => {
        // Ignore a child that is no longer current: stop() clears the handle
        // before killing it, and a retry or multi-app switch replaces it, so
        // an intentional kill or a stale close never reports a crash. A
        // start that is still pending was superseded and settles quietly.
        if (this.rProcess !== child) {
          if (superseded()) abandon();
          return;
        }
        this.rProcess = null;
        // A superseded start stays quiet even when its own child is still the
        // current one, as when a newer start has not spawned yet: killing the
        // child can end it with a non-zero code (taskkill /f on Windows).
        if (superseded()) {
          abandon();
          return;
        }
        reportExit(code, signal);
      });

      const startupTimeout = startupTimeoutMs(config);
      waitForServer(actualPort, {
        timeout: startupTimeout,
        interval: 500,
        isCancelled: () => settled || superseded() || !isProcessRunning(child)
      })
        .then(() => {
          if (settled) return;
          if (superseded()) {
            abandon();
            return;
          }
          logDebug(`R Shiny server ready on http://localhost:${actualPort}`);
          this.servingProcess = child;
          this.emit('status', { phase: 'server_ready', message: 'R Shiny server ready' });
          settle(resolve, { port: actualPort });
        })
        .catch(() => {
          // A crash already settled this start.
          if (settled) return;
          if (superseded()) {
            abandon();
            return;
          }
          // The child has exited, but its 'close' has not been delivered yet,
          // as happens while a helper process still holds its output open.
          if (!isProcessRunning(child)) {
            if (this.rProcess === child) this.rProcess = null;
            reportExit(child.exitCode, child.signalCode);
            return;
          }
          // Tear down only the child this start spawned. stop() would kill
          // whatever process is current, which may already belong to a newer
          // start, and report a shutdown for an app that never came up.
          if (this.rProcess === child) this.rProcess = null;
          if (isProcessRunning(child)) killProcessTree(child);
          const waited = formatSeconds(startupTimeout);
          this.emit('status', {
            phase: 'error',
            message: `R Shiny server failed to start within ${waited}.`,
            detail: { stderr }
          });
          settle(reject, new Error(
            `R Shiny server failed to start within ${waited}.\n\n` +
            `R stderr output:\n${stderr}\n\n` +
            `Possible causes:\n` +
            `- Rscript is not installed or not on PATH\n` +
            `- The shiny package is not installed in R\n` +
            `- The app has errors that prevent it from starting\n` +
            `- Port ${actualPort} is already in use`
          ));
        });
    });
  }

  /**
   * Stop the native R Shiny server, superseding any start() still in
   * progress. Emits 'stopping_server' and 'app_exit' right away; callers that
   * must know the R process is gone (the auto-updater handoff) wait on the
   * result.
   * @param {object} [options]
   * @param {boolean} [options.wait=true] - On Windows, whether to wait for
   *   taskkill; see killProcessTree(). The auto-updater handoff passes
   *   false and waits on the result instead.
   * @returns {Promise<void>} Resolves once the R process has exited, or right
   *   away if none was running.
   */
  stop({ wait } = {}) {
    this.startToken++;
    this.servingProcess = null;
    if (this.cancelPrompt) this.cancelPrompt();
    this.emit('status', { phase: 'stopping_server', message: 'Stopping R server...' });
    let exited = Promise.resolve();
    if (this.rProcess) {
      logDebug('Stopping R Shiny server...');
      const child = this.rProcess;
      this.rProcess = null;
      exited = waitForExit(child);
      killProcessTree(child, { wait });
    }
    this.emit('status', { phase: 'app_exit' });
    return exited;
  }

  /**
   * CPU time and memory of the R server and every process it started, for
   * Help > Resource Usage.
   * @param {object} reader - A process reader from resource-usage.js.
   * @returns {Promise<?{cpuSeconds: Object<string, number>, memoryBytes: number}>}
   *   Null, without asking the reader, unless the R process that became
   *   ready is still the current one and running.
   */
  readUsage(reader) {
    return readChildTree(reader, this.servingProcess, this.rProcess);
  }
}

module.exports = new NativeRBackend();

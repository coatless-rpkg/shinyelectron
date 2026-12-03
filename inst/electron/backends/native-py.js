// Native Python Shiny backend -- spawns Python child process running shiny run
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

class NativePyBackend extends EventEmitter {
  constructor() {
    super();
    this.pyProcess = null;
    // The Python process that answered as the server: set when it is ready,
    // cleared by stop() and the next start(); see readUsage().
    this.servingProcess = null;
    // The server's row in Help > Resource Usage.
    this.usageLabel = 'Python server';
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
   * Scan common Python installation directories.
   * @returns {Array<{version:string,path:string}>|null} Candidate python
   *   installs sorted newest-first, or null if none are found.
   */
  findPythonInCommonLocations() {
    const candidates = [];

    if (process.platform === 'win32') {
      // Windows: Python installs to various locations
      const searchBases = [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Python'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Python')
      ];

      // Also check the Windows Store / py launcher paths
      const pyLauncher = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'python.exe');
      if (fs.existsSync(pyLauncher)) {
        candidates.push({ version: '0.0.0', path: pyLauncher });
      }

      for (const base of searchBases) {
        if (!fs.existsSync(base)) continue;
        try {
          const entries = fs.readdirSync(base).filter(d => /^Python\d/i.test(d) || /^\d+\.\d+/.test(d));
          for (const entry of entries) {
            const pythonPath = path.join(base, entry, 'python.exe');
            if (fs.existsSync(pythonPath)) {
              const ver = entry.replace(/^Python/i, '').replace(/(\d)(\d)/, '$1.$2');
              candidates.push({ version: ver || '0.0.0', path: pythonPath });
            }
          }
        } catch { /* ignore */ }
      }
    } else if (process.platform === 'darwin') {
      // macOS: Homebrew, system, pyenv, python.org installer
      const macPaths = [
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/Library/Frameworks/Python.framework/Versions/Current/bin/python3'
      ];
      for (const p of macPaths) {
        if (fs.existsSync(p)) {
          candidates.push({ version: '0.0.0', path: p });
        }
      }
    } else {
      // Linux: package manager, pyenv, deadsnakes
      const linuxPaths = [
        '/usr/bin/python3',
        '/usr/local/bin/python3'
      ];
      for (const p of linuxPaths) {
        if (fs.existsSync(p)) {
          candidates.push({ version: '0.0.0', path: p });
        }
      }
    }

    if (candidates.length === 0) return null;
    sortCandidatesByVersion(candidates);
    reportRuntimeCandidates(this, 'Python', candidates);
    return candidates;
  }

  /**
   * Find the Python executable.
   * Priority: cached auto-downloaded runtime > bundled runtime > system PATH > common locations
   * @param {object} config - Backend configuration.
   * @returns {string} Path to Python executable.
   */
  findPython(config, appPath) {
    this.emit('status', { phase: 'finding_runtime', message: 'Looking for Python...' });

    // Check for bundled runtime embedded in the Electron app
    // Resolve ASAR-unpacked path (runtime files are extracted outside app.asar)
    let appBasePath = path.join(__dirname, '..');
    const unpackedBase = appBasePath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedBase !== appBasePath && fs.existsSync(unpackedBase)) {
      appBasePath = unpackedBase;
    }
    const runtimeDir = path.join(appBasePath, 'runtime', 'Python');
    if (fs.existsSync(runtimeDir)) {
      const pyExe = process.platform === 'win32' ? 'python.exe' : 'python3';
      try {
        const entries = fs.readdirSync(runtimeDir);
        for (const entry of entries) {
          const subdir = path.join(runtimeDir, entry);
          if (!fs.statSync(subdir).isDirectory()) continue;
          // Check common python-build-standalone layouts
          // Actual layout: runtime/Python/{version}/python/bin/python3
          const candidates = [
            path.join(subdir, 'python', 'bin', pyExe),
            path.join(subdir, 'python', 'bin', 'python'),
            path.join(subdir, 'python', pyExe),
            path.join(subdir, 'bin', pyExe),
            path.join(subdir, 'bin', 'python'),
            path.join(subdir, pyExe),
            path.join(subdir, 'install', 'bin', pyExe)
          ];
          for (const c of candidates) {
            if (fs.existsSync(c)) {
              logDebug(`Found bundled Python: ${c}`);
              this.emit('status', { phase: 'runtime_found', message: `Found bundled Python` });
              return c;
            }
          }
        }
        // Flat layout: runtime/Python/bin/python3
        const flat = path.join(runtimeDir, 'bin', pyExe);
        if (fs.existsSync(flat)) {
          this.emit('status', { phase: 'runtime_found', message: `Found bundled Python` });
          return flat;
        }
      } catch (err) {
        console.warn('Error checking bundled Python runtime:', err.message);
      }
    }

    // 3. Check for auto-downloaded runtime via manifest
    if (config && config.runtime_strategy === 'auto-download') {
      try {
        const manifestPath = resolveRuntimeManifestPath(appPath);
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          if (manifest.language === 'python') {
            const { findCachedRuntime } = require('./runtime-downloader');
            const cached = findCachedRuntime(manifest);
            if (cached) {
              this.emit('status', { phase: 'runtime_found', message: `Found Python: ${cached}` });
              return cached;
            }
          }
        }
      } catch (err) {
        console.warn('Failed to check cached runtime:', err.message);
      }
    }

    // 3. Try system PATH first
    const pathCmds = process.platform === 'win32' ? ['python.exe'] : ['python3', 'python'];
    for (const cmd of pathCmds) {
      try {
        const { execFileSync } = require('child_process');
        execFileSync(cmd, ['--version'], { stdio: 'ignore' });
        this.emit('status', { phase: 'runtime_found', message: `Found Python: ${cmd}` });
        return cmd;
      } catch { /* not on PATH */ }
    }

    // 4. Scan common installation directories
    const candidates = this.findPythonInCommonLocations();
    if (candidates && candidates.length > 0) {
      this.emit('status', { phase: 'runtime_found', message: `Found Python: ${candidates[0].path}` });
      return candidates[0].path;
    }

    // 5. Last resort
    const fallback = process.platform === 'win32' ? 'python.exe' : 'python3';
    this.emit('status', { phase: 'runtime_found', message: `Found Python: ${fallback}` });
    return fallback;
  }

  /**
   * Start the native Python Shiny server.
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
    // not spawn Python, report status, or touch this.pyProcess: the backend is
    // shared, so all of those now belong to whatever runs next.
    const token = ++this.startToken;
    const superseded = () => token !== this.startToken;
    const throwIfSuperseded = () => {
      if (superseded()) throw startSupersededError();
    };
    // Nothing is serving for this start until its own Python process is ready.
    this.servingProcess = null;
    if (this.cancelPrompt) this.cancelPrompt();

    // Clear only this backend's one-shot interactive handlers from a prior
    // start(); do NOT removeAllListeners(), which would also wipe the main
    // process's 'status'/'error' subscribers and freeze the lifecycle UI.
    this.removeAllListeners('runtime-selected');
    this.removeAllListeners('install-packages');
    this.removeAllListeners('skip-install');

    // Resolve ASAR-unpacked base path for runtime access
    let startBasePath = path.join(__dirname, '..');
    const unpackedStart = startBasePath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedStart !== startBasePath && fs.existsSync(unpackedStart)) {
      startBasePath = unpackedStart;
    }

    let python = this.findPython(config || {}, appPath);

    // For auto-download strategy, download runtime if not found on system
    if (config && config.runtime_strategy === 'auto-download') {
      try {
        const manifestPath = resolveRuntimeManifestPath(appPath);
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          if (manifest.language === 'python') {
            const { findCachedRuntime, downloadRuntime } = require('./runtime-downloader');

            if (!findCachedRuntime(manifest)) {
              const { isOnline } = require('./utils');
              const online = await isOnline();
              throwIfSuperseded();
              if (!online) {
                this.emit('status', {
                  phase: 'error',
                  message: 'This app needs to download Python on first launch but no internet connection was detected.\n\nPlease check your network connection and try again.'
                });
                throw new Error('No internet connection for runtime download');
              }
              logDebug('Python runtime not found, downloading...');
              this.emit('status', { phase: 'downloading_runtime', message: 'Downloading Python runtime...' });
              python = await downloadRuntime(manifest, (msg, pct) => {
                logDebug(`[Runtime] ${msg}`);
                if (!superseded()) {
                  this.emit('status', { phase: 'downloading_runtime', message: msg, progress: pct });
                }
              });
              throwIfSuperseded();
            }
          }
        }
      } catch (err) {
        throwIfSuperseded();
        const error = new Error(`Failed to set up Python runtime: ${err.message}`);
        this.emit('status', { phase: 'error', message: error.message, detail: { stderr: err.message } });
        throw error;
      }
    }

    // Runtime version picker
    const promptVersion = config?.prompt_runtime_version ?? false;
    const pickerChecker = require('./dependency-checker');
    const appSlugPicker = config?.app_slug || 'default';
    const pickerPrefs = pickerChecker.readPreferences(appSlugPicker);

    // Check if user has a saved runtime preference
    if (pickerPrefs && pickerPrefs.runtime_path) {
      if (fs.existsSync(pickerPrefs.runtime_path)) {
        python = pickerPrefs.runtime_path;
        this.emit('status', { phase: 'runtime_found', message: `Using saved Python: ${python}` });
      }
    } else if (promptVersion) {
      // Check if multiple versions were found
      const pyCandidates = this.findPythonInCommonLocations();
      if (pyCandidates && pyCandidates.length > 1) {
        this.emit('status', {
          phase: 'runtime_versions_found',
          message: `Found ${pyCandidates.length} Python installations`,
          detail: { versions: pyCandidates }
        });

        // Wait for user selection
        const selectedPath = await this.waitForPrompt(['runtime-selected'], (resolve) => {
          this.once('runtime-selected', (data) => {
            // Save preference
            const currentPrefs = pickerChecker.readPreferences(appSlugPicker) || {};
            currentPrefs.runtime_path = data.runtimePath;
            pickerChecker.savePreferences(appSlugPicker, currentPrefs);
            resolve(data.runtimePath);
          });
        });
        throwIfSuperseded();

        python = selectedPath;
        this.emit('status', { phase: 'runtime_found', message: `Selected Python: ${python}` });
      }
    }

    // Verify the resolved Python meets the minimum version Shiny for Python
    // needs (3.9). The venv created below inherits this interpreter's version,
    // so check the base interpreter first. A too-old system Python otherwise
    // fails later with an opaque import error. Bundled and downloaded runtimes
    // are controlled by shinyelectron and always pass.
    const PY_MIN_VERSION = '3.9.0';
    try {
      const { execFileSync } = require('child_process');
      const pyVersionOut = execFileSync(
        python,
        ['-c', "import sys; print('.'.join(map(str, sys.version_info[:3])))"],
        { encoding: 'utf8' }
      );
      const pyVersion = (String(pyVersionOut).match(/\d+\.\d+(?:\.\d+)?/) || [])[0];
      if (pyVersion && !meetsMinimumVersion(pyVersion, PY_MIN_VERSION)) {
        this.emit('status', {
          phase: 'error',
          message: `This app requires Python ${PY_MIN_VERSION} or newer, but the Python found on your system is ${pyVersion}.\n\nPlease update Python from https://www.python.org and try again.`,
          detail: { found: pyVersion, required: PY_MIN_VERSION }
        });
        throw new Error(`Python ${pyVersion} is below the required ${PY_MIN_VERSION}`);
      }
    } catch (err) {
      if (err && /below the required/.test(err.message)) throw err;
      // Could not determine the Python version (probe failed); log and continue
      // rather than block launch on an inconclusive check.
      logDebug(`Could not determine Python version for the minimum-version check: ${err.message}`);
    }

    // For system/auto-download strategy, ensure a venv exists so we can
    // install packages without PEP 668 "externally managed" errors.
    // --system-site-packages exposes the host Python's packages (e.g. a
    // system-installed shiny) so a "system" app works without re-declaring
    // every framework dependency, while missing packages still install here.
    const isBundled = fs.existsSync(path.join(startBasePath, 'runtime', 'Python'));
    if (!isBundled) {
      const appSlugVenv = config?.app_slug || 'default';
      const venvDir = path.join(os.homedir(), '.shinyelectron', 'venvs', appSlugVenv);
      const venvPy = process.platform === 'win32'
        ? path.join(venvDir, 'Scripts', 'python.exe')
        : path.join(venvDir, 'bin', 'python3');

      if (!fs.existsSync(venvPy)) {
        this.emit('status', { phase: 'checking_packages', message: 'Creating Python virtual environment...' });
        try {
          const { execFileSync } = require('child_process');
          fs.mkdirSync(venvDir, { recursive: true });
          execFileSync(python, ['-m', 'venv', '--system-site-packages', venvDir], { timeout: 60000, stdio: 'ignore' });
          logDebug(`Created venv at ${venvDir}`);
          this.emit('status', { phase: 'checking_packages', message: 'Python environment ready' });
        } catch (err) {
          console.warn('Failed to create venv:', err.message);
        }
      }

      if (fs.existsSync(venvPy)) {
        python = venvPy;
        this.emit('status', { phase: 'runtime_found', message: `Using Python venv: ${venvDir}` });
      }
    }

    // Check and install dependencies (skip for bundled -- packages baked in at build time)
    const checker = require('./dependency-checker');
    const manifest = checker.readManifest(appPath);

    if (!isBundled && manifest && manifest.packages && manifest.packages.length > 0) {
      this.emit('status', { phase: 'checking_packages', message: 'Checking Python packages...' });

      const appSlug = config?.app_slug || 'default';
      const prefs = checker.readPreferences(appSlug);
      const libPath = checker.resolveLibPath(appSlug, config, prefs);

      const missing = await checker.checkMissingPy(manifest.packages, python, manifest.requirements);
      throwIfSuperseded();

      if (missing.length > 0) {
        const promptBeforeInstall = config?.prompt_before_install ?? false;

        if (promptBeforeInstall && !prefs) {
          this.emit('status', {
            phase: 'awaiting_install_confirmation',
            message: `${missing.length} packages need to be installed`,
            detail: { missing, all: manifest.packages, system_deps: [] }
          });

          await this.waitForPrompt(['install-packages', 'skip-install'], (resolveInstall, rejectInstall) => {
            this.once('install-packages', async (data) => {
              const chosenPath = data.libPath === 'app-local'
                ? path.join(os.homedir(), '.shinyelectron', 'libraries', appSlug)
                : data.libPath === 'system' ? null : data.libPath;

              checker.savePreferences(appSlug, { lib_path: data.libPath });

              const result = await checker.installPy(checker.requirementsFor(missing, manifest), manifest.index_urls || [], python, chosenPath, (pkg, idx, total) => {
                this.emit('status', { phase: 'installing_packages', message: `Installing ${pkg}...`, detail: { index: idx, total } });
              });

              if (!result.success) {
                this.emit('status', { phase: 'install_error', message: result.error });
                rejectInstall(new Error(result.error));
              } else {
                resolveInstall();
              }
            });

            this.once('skip-install', () => resolveInstall());
          });
          throwIfSuperseded();
        } else {
          const result = await checker.installPy(checker.requirementsFor(missing, manifest), manifest.index_urls || [], python, libPath, (pkg, idx, total) => {
            this.emit('status', { phase: 'installing_packages', message: `Installing ${pkg}...`, detail: { index: idx, total } });
          });
          throwIfSuperseded();

          if (!result.success) {
            this.emit('status', { phase: 'install_error', message: result.error });
            throw new Error(result.error);
          }
        }
      }
    }

    // Find an available port (prefers the requested port; falls back to OS-assigned)
    const actualPort = await findAvailablePort(port, (attempted, next) => {
      logDebug(`Port ${attempted} is in use, trying ${next}...`);
      if (superseded()) return;
      this.emit('status', { phase: 'port_conflict', message: `Port ${attempted} in use, trying ${next}...`, attempted, next });
    });
    throwIfSuperseded();

    return new Promise((resolve, reject) => {
      // Guard so the start() promise settles exactly once.
      let settled = false;
      const settle = (fn, arg) => { if (settled) return; settled = true; fn(arg); };
      // shiny run uses --app-dir for the directory and app:app as the module reference
      // See: https://shiny.posit.co/py/api/core/run_app.html
      const args = [
        '-m', 'shiny',
        'run',
        '--host', '127.0.0.1',
        '--port', String(actualPort),
        '--app-dir', appPath,
        '--no-dev-mode',
        'app:app'
      ];

      logDebug(`Starting Python Shiny server on port ${actualPort}...`);
      logDebug(`Python command: ${python}`);
      logDebug(`App path: ${appPath}`);
      this.emit('status', { phase: 'starting_server', message: 'Starting Python Shiny server...', port: actualPort });

      const checker3 = require('./dependency-checker');
      const finalPyLibPath = checker3.resolveLibPath(config?.app_slug || 'default', config, checker3.readPreferences(config?.app_slug || 'default'));

      const spawnEnv = { ...process.env };
      const pythonPaths = [];

      // Add bundled site-packages if present
      const bundledSitePackages = path.join(startBasePath, 'runtime', 'Python', 'lib', 'python', 'site-packages');
      if (fs.existsSync(bundledSitePackages)) {
        pythonPaths.push(bundledSitePackages);
      }
      // Also search for version-specific site-packages (e.g., lib/python3.12/site-packages)
      const bundledLib = path.join(startBasePath, 'runtime', 'Python', 'lib');
      if (fs.existsSync(bundledLib)) {
        try {
          for (const d of fs.readdirSync(bundledLib)) {
            if (d.startsWith('python')) {
              const sp = path.join(bundledLib, d, 'site-packages');
              if (fs.existsSync(sp)) pythonPaths.push(sp);
            }
          }
        } catch { /* ignore */ }
      }

      // Add user lib path if configured
      if (finalPyLibPath) {
        pythonPaths.push(finalPyLibPath);
      }

      if (pythonPaths.length > 0) {
        const existing = spawnEnv.PYTHONPATH || '';
        spawnEnv.PYTHONPATH = pythonPaths.join(path.delimiter) + (existing ? path.delimiter + existing : '');
      }

      const child = spawn(python, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: spawnEnv
      });
      this.pyProcess = child;

      // Settle a superseded start without reporting anything or touching
      // this.pyProcess; stop the child it spawned if that is still running.
      const abandon = () => {
        if (isProcessRunning(child)) killProcessTree(child);
        settle(reject, startSupersededError());
      };

      let stderr = '';

      child.stdout.on('data', (data) => {
        logDebug(`[Python stdout] ${data.toString().trim()}`);
      });

      child.stderr.on('data', (data) => {
        const msg = data.toString().trim();
        stderr += msg + '\n';
        logDebug(`[Python stderr] ${msg}`);
        if (superseded()) return;

        // Surface Python's progress as lifecycle status updates
        if (/Uvicorn running on/.test(msg)) {
          this.emit('status', { phase: 'starting_server', message: 'Python server listening, loading app...' });
        } else if (/Application startup complete/.test(msg)) {
          this.emit('status', { phase: 'starting_server', message: 'Application startup complete, waiting for first response...' });
        } else if (/Waiting for application startup/.test(msg)) {
          this.emit('status', { phase: 'starting_server', message: 'Starting Shiny application...' });
        }
      });

      // The child ended on its own rather than through stop() or this start's
      // timeout. A crash, including death by a signal (a segfault, the OOM
      // killer), is reported whenever it happens; a clean exit before the
      // server answered fails the start at once instead of after the startup
      // timeout.
      const reportExit = (code, signal) => {
        if (signal || (code !== null && code !== 0)) {
          const msg = `Python process exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`;
          console.error(msg);
          console.error(`Python stderr output:\n${stderr}`);
          this.emit('status', {
            phase: 'server_crashed',
            message: msg,
            detail: { stderr, code, signal }
          });
          // Reject immediately instead of waiting out the readiness poll.
          settle(reject, new Error(`${msg}\n\nPython stderr output:\n${stderr}`));
        } else if (!settled) {
          const msg = 'Python exited before the Shiny server was ready.';
          this.emit('status', { phase: 'error', message: msg, detail: { stderr } });
          settle(reject, new Error(`${msg}\n\nPython stderr output:\n${stderr}`));
        }
      };

      child.on('error', (err) => {
        if (this.pyProcess !== child) {
          if (superseded()) abandon();
          return;
        }
        this.pyProcess = null;
        if (superseded()) {
          abandon();
          return;
        }
        const error = new Error(`Failed to start Python: ${err.message}\n\nIs Python installed and on your PATH?`);
        this.emit('status', { phase: 'error', message: error.message, detail: { stderr } });
        settle(reject, error);
      });

      child.on('close', (code, signal) => {
        // Ignore a child that is no longer current: stop() clears the handle
        // before killing it, and a retry or multi-app switch replaces it, so
        // an intentional kill or a stale close never reports a crash. A
        // start that is still pending was superseded and settles quietly.
        if (this.pyProcess !== child) {
          if (superseded()) abandon();
          return;
        }
        this.pyProcess = null;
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
          logDebug(`Python Shiny server ready on http://localhost:${actualPort}`);
          this.servingProcess = child;
          this.emit('status', { phase: 'server_ready', message: 'Python Shiny server ready', port: actualPort });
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
            if (this.pyProcess === child) this.pyProcess = null;
            reportExit(child.exitCode, child.signalCode);
            return;
          }
          // Tear down only the child this start spawned. stop() would kill
          // whatever process is current, which may already belong to a newer
          // start, and report a shutdown for an app that never came up.
          if (this.pyProcess === child) this.pyProcess = null;
          if (isProcessRunning(child)) killProcessTree(child);
          const error = new Error(
            `Python Shiny server failed to start within ${formatSeconds(startupTimeout)}.\n\n` +
            `Python stderr output:\n${stderr}\n\n` +
            `Possible causes:\n` +
            `- Python is not installed or not on PATH\n` +
            `- The shiny package is not installed (run: pip install shiny)\n` +
            `- The app has errors that prevent it from starting\n` +
            `- Port ${actualPort} is already in use`
          );
          this.emit('status', { phase: 'error', message: error.message, detail: { stderr } });
          settle(reject, error);
        });
    });
  }

  /**
   * Stop the native Python Shiny server, superseding any start() still in
   * progress. Emits 'app_exit' right away; callers that must know the Python
   * process is gone (the auto-updater handoff) wait on the result.
   * @param {object} [options]
   * @param {boolean} [options.wait=true] - On Windows, whether to wait for
   *   taskkill; see killProcessTree(). The auto-updater handoff passes
   *   false and waits on the result instead.
   * @returns {Promise<void>} Resolves once the Python process has exited, or
   *   right away if none was running.
   */
  stop({ wait } = {}) {
    this.startToken++;
    this.servingProcess = null;
    if (this.cancelPrompt) this.cancelPrompt();
    let exited = Promise.resolve();
    if (this.pyProcess) {
      logDebug('Stopping Python Shiny server...');
      this.emit('status', { phase: 'stopping_server', message: 'Stopping Python Shiny server...' });
      const child = this.pyProcess;
      this.pyProcess = null;
      exited = waitForExit(child);
      killProcessTree(child, { wait });
    }
    this.emit('status', { phase: 'app_exit' });
    return exited;
  }

  /**
   * CPU time and memory of the Python server and every process it started,
   * for Help > Resource Usage.
   * @param {object} reader - A process reader from resource-usage.js.
   * @returns {Promise<?{cpuSeconds: Object<string, number>, memoryBytes: number}>}
   *   Null, without asking the reader, unless the Python process that became
   *   ready is still the current one and running.
   */
  readUsage(reader) {
    return readChildTree(reader, this.servingProcess, this.pyProcess);
  }
}

module.exports = new NativePyBackend();

const { _electron: electron } = require('@playwright/test');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// A path as R code can hold it: forward slashes on every platform, so a
// Windows path's backslashes are not read as escapes.
const rPath = (p) => p.replace(/\\/g, '/');

/**
 * Run R code with Rscript. The code goes through a temporary file, not `-e`,
 * so it needs no shell quoting and works the same in cmd.exe and sh.
 * @param {string} code - R code.
 * @param {object} [options] - Options for execFileSync.
 * @returns {Buffer|string} What Rscript printed.
 */
function runR(code, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shinyelectron-e2e-r-'));
  const file = path.join(dir, 'run.R');
  fs.writeFileSync(file, code);
  try {
    return execFileSync('Rscript', [file], { stdio: 'pipe', ...options });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Build a shinyelectron app and return the Electron app directory path.
 * @param {object} options
 * @param {string} options.appdir - Path to the Shiny app directory.
 * @param {string} options.destdir - Path to the output directory.
 * @param {string} [options.app_type] - App type: 'r-shiny' or 'py-shiny' (default: 'r-shiny').
 * @param {string} [options.runtime_strategy] - Runtime strategy: 'system', 'bundled',
 *   'auto-download', 'container', or 'shinylive' (default: 'system').
 * @param {number} [options.timeout] - Milliseconds the build may take
 *   (default: 600000, ten minutes).
 * @returns {string} Path to the electron-app directory.
 */
function buildApp({ appdir, destdir, app_type = 'r-shiny', runtime_strategy, timeout = 600000 }) {
  // Clean previous build
  if (fs.existsSync(destdir)) {
    fs.rmSync(destdir, { recursive: true });
  }

  const strategyArg = `runtime_strategy = "${runtime_strategy || 'system'}",`;

  const rCode = `
    devtools::load_all("${rPath(path.resolve(__dirname, '..', '..'))}");
    export(
      appdir = "${rPath(appdir)}",
      destdir = "${rPath(destdir)}",
      app_type = "${app_type}",
      ${strategyArg}
      sign = FALSE,
      build = TRUE,
      overwrite = TRUE,
      verbose = FALSE
    )
  `;

  runR(rCode, { timeout });

  return path.join(destdir, 'electron-app');
}

/**
 * Launch an Electron app with Playwright.
 *
 * Electron keeps an app's browser profile, logs and window state in a folder
 * named after the app in the user's application data directory
 * (~/Library/Application Support, %APPDATA% or ~/.config), which outlives the
 * test run. Each launch passes --user-data-dir to use a new temporary folder
 * instead, removed when the app closes, so no launch sees an earlier one's
 * state either.
 * @param {string} electronAppDir - Path to the electron-app directory.
 * @param {object} [options]
 * @param {string} [options.userDataDir] - An existing folder to use instead,
 *   which is not removed when the app closes.
 * @param {object} [options.env] - Environment variables to set for the app,
 *   on top of this process's own.
 * @returns {Promise<import('@playwright/test').ElectronApplication & { userDataDir: string }>}
 *   The app, carrying the folder it uses as `userDataDir`.
 */
async function launchApp(electronAppDir, { userDataDir: givenDir, env } = {}) {
  const electronPath = require('electron');
  const userDataDir = givenDir
    || fs.mkdtempSync(path.join(os.tmpdir(), 'shinyelectron-e2e-user-data-'));
  const removeUserData = () => {
    if (givenDir) return;
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5 });
    } catch { /* best-effort: the folder is in the temp directory */ }
  };
  try {
    const app = await electron.launch({
      args: [electronAppDir, `--user-data-dir=${userDataDir}`],
      executablePath: electronPath,
      ...(env ? { env: { ...process.env, ...env } } : {}),
    });
    app.on('close', removeUserData);
    app.userDataDir = userDataDir;
    return app;
  } catch (err) {
    removeUserData();
    throw err;
  }
}

/**
 * Whether the shinylive R package is installed, which a shinylive build needs.
 * @returns {boolean}
 */
function shinyliveAvailable() {
  try {
    runR('quit(status = !requireNamespace("shinylive", quietly = TRUE))', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Create a temporary single-app Shiny project.
 * @param {string} tmpDir - Temp directory path.
 * @param {string} appCode - R code for app.R.
 */
function createTestApp(tmpDir, appCode) {
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'app.R'), appCode);
}

/**
 * Create a temporary multi-app project.
 * @param {string} tmpDir - Temp directory path.
 * @param {object[]} apps - Array of { id, name, description, code, brand },
 *   where brand, if given, is the text of the app's own _brand.yml.
 * @param {object} [options]
 * @param {string} [options.brand] - The text of a _brand.yml for the suite's root.
 * @param {string} [options.config] - More text for the suite's _shinyelectron.yml.
 * @param {Object<string, Buffer>} [options.files] - Other files for the suite's
 *   root, by path.
 */
function createMultiAppProject(tmpDir, apps, options = {}) {
  fs.mkdirSync(tmpDir, { recursive: true });

  const config = {
    app: { name: 'Test Suite', version: '1.0.0' },
    build: { type: 'r-shiny', runtime_strategy: 'system' },
    apps: apps.map(a => ({
      id: a.id,
      name: a.name,
      description: a.description || '',
      path: `./apps/${a.id}`,
    })),
  };

  // Write YAML config (simple serialization without external dependency)
  let yamlStr = `app:\n  name: "${config.app.name}"\n  version: "${config.app.version}"\n\nbuild:\n  type: "${config.build.type}"\n  runtime_strategy: "${config.build.runtime_strategy}"\n\napps:\n`;
  for (const a of config.apps) {
    yamlStr += `  - id: "${a.id}"\n    name: "${a.name}"\n    description: "${a.description}"\n    path: "${a.path}"\n`;
  }
  fs.writeFileSync(path.join(tmpDir, '_shinyelectron.yml'), yamlStr + (options.config || ''));
  for (const [file, content] of Object.entries(options.files || {})) {
    fs.writeFileSync(path.join(tmpDir, file), content);
  }
  if (options.brand) {
    fs.writeFileSync(path.join(tmpDir, '_brand.yml'), options.brand);
  }

  // Create each app
  for (const a of apps) {
    const appDir = path.join(tmpDir, 'apps', a.id);
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'app.R'), a.code);
    if (a.brand) {
      fs.writeFileSync(path.join(appDir, '_brand.yml'), a.brand);
    }
  }
}

/**
 * Create a temporary Python Shiny app.
 * @param {string} tmpDir - Temp directory path.
 * @param {string} appCode - Python code for app.py.
 */
function createPythonTestApp(tmpDir, appCode) {
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'app.py'), appCode);
}

module.exports = {
  buildApp, launchApp, createTestApp, createPythonTestApp, createMultiAppProject, runR, rPath, shinyliveAvailable,
};

// Shinylive backend -- serves static shinylive app with required CORS headers
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const express = require('express');
const serveStatic = require('serve-static');

// What the page needs to run R or Python, on everything the server sends.
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin'
};

// Where the server keeps the shell's startup page: a folder name that an app id
// would not use.
const STARTUP_PATH = '/__startup__';

/**
 * Take the startup page off the app once there is something to see under it.
 * This runs in the app's page, which holds this function's text, so it uses
 * nothing from outside it. When it cannot tell how far shinylive has got, it
 * takes the page off: a bare loader is better than a hidden app.
 */
function liftCover(document, setInterval, clearInterval, now) {
  let startedAt = null;
  const timer = setInterval(() => {
    const root = document.getElementById('root');
    if (root) {
      if (!root.firstElementChild) return; // shinylive has drawn nothing yet
      const loader = root.querySelector('.loading-wrapper');
      const failed = loader && loader.classList.contains('loading-wrapper-error');
      if (loader && !failed) return; // R or Python is starting
      if (!failed) {
        // The app runs. Wait for its own page, which opens in a frame.
        if (startedAt === null) startedAt = now();
        const frame = root.querySelector('iframe');
        const page = frame && frame.contentDocument;
        const opening = page && (page.location.href === 'about:blank' || page.readyState !== 'complete');
        if (opening && now() - startedAt < 5000) return;
      }
    }
    clearInterval(timer);
    document.getElementById('shinyelectron-startup').remove();
  }, 50);
}

/**
 * The site's app pages, each opening under the shell's startup page.
 *
 * The server is ready at once, and the wait comes after, in the app's page,
 * while R or Python starts there. Shinylive fills it with a loader of its own
 * that no setting reaches, so lifecycle.html, the splash and the preloader,
 * goes in a frame on top until the app is up.
 * @param {string} siteDir - The shinylive site: one app, or a folder per app.
 * @returns {Map<string, string>} The HTML of each app page by its address.
 */
function coveredPages(siteDir) {
  const pages = new Map();
  for (const id of ['', ...fs.readdirSync(siteDir)]) {
    let html;
    try {
      html = fs.readFileSync(path.join(siteDir, id, 'index.html'), 'utf8');
    } catch {
      continue; // not a folder with a page
    }
    if (!html.includes('runExportedApp')) continue;

    // An app of a suite has a folder named by its id, which picks its colours.
    const query = id ? '?app=' + encodeURIComponent(id) : '';
    const cover = `
    <iframe id="shinyelectron-startup" title="Starting" src="${STARTUP_PATH}/lifecycle.html${query}"
      style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0; z-index: 2147483647"></iframe>
    <script>(${liftCover})(document, setInterval.bind(window), clearInterval.bind(window), Date.now);</script>`;
    // Spelled as the browser asks for it, with a space as %20.
    const address = new URL(id ? `/${id}/` : '/', 'http://localhost').pathname;
    pages.set(address, html.replace(/<body[^>]*>/, (body) => body + cover));
  }
  return pages;
}

class ShinyliveBackend extends EventEmitter {
  constructor() {
    super();
    this.server = null;
    // No server row in Help > Resource Usage: the app runs in the window.
    this.usageLabel = null;
  }

  async start({ appPath, port, config }) {
    // Note: do NOT removeAllListeners() here; it would wipe the main process's
    // 'status'/'error' subscribers. This backend registers no one-shot
    // internal listeners, so there is nothing to clear.
    const { logDebug } = require('./utils');

    // shinylive::export() bundles the WebR/Pyodide runtime and the app's
    // package wasm into the app, so it runs fully offline. We intentionally do
    // NOT probe the network here: a bundled app must launch without internet.
    // (Only packages that export() could not bundle would be fetched by
    // WebR/Pyodide at runtime, which they surface inside the app themselves.)
    this.emit('status', { phase: 'starting_server', message: 'Starting server...' });

    return new Promise((resolve, reject) => {
      const app = express();

      // This file is in the built app's backends folder, beside the shell.
      const shellDir = path.join(__dirname, '..');
      const pages = coveredPages(appPath);

      app.use((req, res, next) => {
        res.set(ISOLATION_HEADERS);
        next();
      });
      // Of the shell, only the startup page and its images are served.
      app.get(`${STARTUP_PATH}/lifecycle.html`, (req, res) => res.sendFile('lifecycle.html', { root: shellDir }));
      app.use(`${STARTUP_PATH}/assets`, serveStatic(path.join(shellDir, 'assets')));
      app.use((req, res, next) => {
        const page = pages.get(req.path);
        if (page) res.type('html').send(page);
        else next();
      });
      app.use(serveStatic(appPath));

      // Bind to port 0 so the OS assigns a guaranteed-unique port.
      // This prevents collisions when multiple shinylive apps run
      // simultaneously (findAvailablePort has TOCTOU race conditions).
      this.server = app.listen(0, '127.0.0.1', () => {
        const actualPort = this.server.address().port;
        logDebug(`Shinylive server running on http://127.0.0.1:${actualPort}`);
        this.emit('status', { phase: 'server_ready', message: 'Server ready' });
        resolve({ port: actualPort });
      });

      this.server.on('error', (err) => {
        this.emit('status', { phase: 'error', message: err.message, detail: { error: err } });
        reject(err);
      });
    });
  }

  /**
   * Stop the static file server.
   * @returns {Promise<void>} Resolves right away: close() stops new
   *   connections at once, and there is no child process to wait for.
   */
  stop() {
    this.emit('status', { phase: 'stopping_server', message: 'Stopping server...' });
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.emit('status', { phase: 'app_exit' });
    return Promise.resolve();
  }

  /**
   * Shinylive starts no server process: R or Python runs in the window, which
   * the App window row of Help > Resource Usage already counts.
   * @returns {Promise<null>}
   */
  async readUsage() {
    return null;
  }
}

module.exports = new ShinyliveBackend();
module.exports.coveredPages = coveredPages;
module.exports.liftCover = liftCover;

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
const STARTUP_PATH = '/__startup__/';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon'
};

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
 * Show the shell's startup page over a shinylive app until the app is up.
 *
 * The server is ready at once, and the wait comes after, in the app's page,
 * while R or Python starts there. Shinylive fills it with a loader of its own
 * that no setting reaches, so each app page opens with lifecycle.html, the
 * splash and the preloader, in a frame on top.
 * @param {string} siteDir - The shinylive site.
 * @param {string} shellDir - The folder of lifecycle.html and assets.
 * @returns {Function} Middleware that answers for app pages and for the
 *   startup page, and leaves every other request to the next handler.
 */
function startupCover(siteDir, shellDir) {
  const site = path.resolve(siteDir);
  const assets = path.join(path.resolve(shellDir), 'assets');
  const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep);

  return (req, res, next) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return next();
    }
    const send = (file, body) => {
      res.writeHead(200, {
        ...ISOLATION_HEADERS,
        'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(body);
    };

    if (pathname.startsWith(STARTUP_PATH)) {
      const name = pathname.slice(STARTUP_PATH.length);
      const file = path.resolve(shellDir, name);
      if (name !== 'lifecycle.html' && !inside(assets, file)) return next();
      return fs.readFile(file, (err, body) => (err ? next() : send(file, body)));
    }

    if (!/\/(index\.html)?$/.test(pathname)) return next();
    const file = path.join(site, pathname, pathname.endsWith('/') ? 'index.html' : '');
    if (!inside(site, file)) return next();
    fs.readFile(file, 'utf8', (err, html) => {
      if (err || !html.includes('runExportedApp') || !/<body[^>]*>/.test(html)) return next();
      // An app of a suite has a folder named by its id, which picks its colours.
      const appId = path.relative(site, path.dirname(file));
      const query = appId ? '?app=' + encodeURIComponent(appId) : '';
      const cover = `
    <iframe id="shinyelectron-startup" title="Starting" src="${STARTUP_PATH}lifecycle.html${query}"
      style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0; z-index: 2147483647"></iframe>
    <script>(${liftCover})(document, setInterval.bind(window), clearInterval.bind(window), Date.now);</script>`;
      send(file, html.replace(/<body[^>]*>/, (body) => body + cover));
    });
  };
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
      app.use(startupCover(appPath, path.join(__dirname, '..')));
      app.use(serveStatic(appPath, {
        setHeaders: (res) => {
          for (const [name, value] of Object.entries(ISOLATION_HEADERS)) res.setHeader(name, value);
        }
      }));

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
module.exports.startupCover = startupCover;
module.exports.liftCover = liftCover;

// EPIPE is expected when container log streaming is torn down at shutdown.
process.on('uncaughtException', (err) => {
  if (err && err.code === 'EPIPE') return;
  console.error('Uncaught exception:', err);
  try {
    if (logStream) {
      logStream.write(`[${new Date().toISOString()}] [ERROR] uncaughtException: ${(err && err.stack) || err}\n`);
    }
  } catch { /* logging is best-effort */ }
  // process.exit() skips before-quit, so stop the servers here. The
  // variables below may not exist yet, hence the guard.
  try {
    require('./backends/utils').stopAll([currentBackend, sharedShinyliveServer]);
  } catch { /* still exit */ }
  // Surface genuine faults instead of silently continuing in a half-broken state.
  process.exit(1);
});

const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, screen, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const backend = require('./backends/{{backend_module}}');
const guard = require('./backends/shell-guard');
const usage = require('./backends/resource-usage');
const { waitForServer } = require('./backends/utils');

// One copy per profile folder: a second one would start its own server
// against the same browser storage and runtime downloads.
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  console.log('{{{app_name_js}}} is already running.');
  app.quit();
}

// The address of one of the shell's own pages. The window is loaded from
// this address and reports it back as given, so the same value both loads a
// page and recognizes it.
function shellPageUrl(page) {
  return pathToFileURL(path.join(app.getAppPath(), page)).href;
}

// The shell's own pages: the lifecycle screens, a suite's launcher and
// Resource Usage.
const shellPages = ['lifecycle.html', 'launcher.html', 'usage.html'].map(shellPageUrl);

// File logging -- writes to configured log directory or app userData
const LOG_LEVEL = '{{{log_level_js}}}';
const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_THRESHOLD = LOG_LEVEL in LOG_LEVELS ? LOG_LEVELS[LOG_LEVEL] : 1;

const logDir = '{{{log_dir_js}}}' || path.join(app.getPath('userData'), 'logs');
let logStream = null;

function initLogging() {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, `app-${new Date().toISOString().slice(0, 10)}.log`);
    logStream = fs.createWriteStream(logFile, { flags: 'a' });
  } catch { /* logging is best-effort */ }
}

function log(level, ...args) {
  if ((LOG_LEVELS[level] || 0) < LOG_THRESHOLD) return;
  const msg = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${args.join(' ')}`;
  if (logStream) logStream.write(msg + '\n');
  if (level === 'error') console.error(...args);
  else console.log(...args);
}

// A line the app's server printed, which the container backend reports as
// 'output' while the app starts and runs, so that what an app printed before
// it crashed is still in the app log.
function logAppOutput(line) {
  log('info', `[app] ${line}`);
}

// For multi-app mode, backends are loaded dynamically
let currentBackend = backend;
let appsManifest = null;

// Check if this is a multi-app build
const manifestPath = path.join(__dirname, 'apps-manifest.json');
if (fs.existsSync(manifestPath)) {
  appsManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const { checkManifestSchema } = require('./backends/utils');
  checkManifestSchema(appsManifest, 'apps');
}

function getBackendForApp(appType, runtimeStrategy) {
  if (runtimeStrategy === 'shinylive') return require('./backends/shinylive');
  if (runtimeStrategy === 'container') return require('./backends/container');
  if (appType.startsWith('r-')) return require('./backends/native-r');
  return require('./backends/native-py');
}

// A backend start() that stop() or a newer start() superseded rejects with
// this code. It has nothing left to show, so its callers ignore it.
function isSupersededStart(err) {
  return Boolean(err && err.code === 'START_SUPERSEDED');
}

{{#updates_enabled}}
const { autoUpdater } = require('electron-updater');
const updaterLog = require('electron-log');
// True while Help > About > Check for Updates runs; it answers in its own
// dialog, so the update-available notification stays quiet.
let interactiveUpdateCheck = false;
{{/updates_enabled}}

let mainWindow;
// Help > Resource Usage, while it is open.
let usageWindow = null;
let isShuttingDown = false;
let serverRunning = false;
let actualPort = null;
let lastSelectedAppId = null;
let sharedShinyliveServer = null;
let sharedShinylivePort = null;

// The origin of the app the window shows, which its links may stay on, and
// the address it was loaded from. loadApp() keeps both current.
const appOrigins = new Set();
let lastAppUrl = null;

// The app address the window showed when its page crashed, which Retry
// brings back while the app's server still answers. Set only when the app
// was the page that crashed. Cleared once that server does not answer, or
// when a suite starts an app or goes back to its launcher.
let crashedAppUrl = null;
// True from a window crash until the recovery screen has loaded.
let crashScreenLoading = false;

// Show the app at `url` in the main window.
function loadApp(url) {
  appOrigins.clear();
  appOrigins.add(guard.appOrigin(url));
  lastAppUrl = url;
  return mainWindow.loadURL(url);
}

// Show one of the shell's own pages (lifecycle.html or launcher.html) in the
// main window. In a suite, the startup page is told which app it is starting,
// so that it shows that app's colours. A query, unlike a #fragment, reloads
// the page when the same app is retried.
function loadShellPage(page) {
  let url = shellPageUrl(page);
  if (page === 'lifecycle.html' && lastSelectedAppId) {
    url += '?app=' + encodeURIComponent(lastSelectedAppId);
  }
  return mainWindow.loadURL(url);
}

// Leave a suite's app for its launcher. The shared shinylive server keeps
// running; only a per-app native or container backend stops. Retry then
// belongs to the launcher, not to the app that was left.
function backToLauncher() {
  if (currentBackend && currentBackend !== sharedShinyliveServer) {
    currentBackend.removeAllListeners();
    currentBackend.stop();
  }
  currentBackend = null;
  // No app is open at the launcher, so closing the window there quits
  // without asking, as on a fresh launch. Nothing else clears this: the
  // backend's listeners are gone before it stops, and the shared shinylive
  // server keeps running.
  serverRunning = false;
  crashedAppUrl = null;
  lastSelectedAppId = null;
  if (mainWindow) loadShellPage('launcher.html');
}

// The operating system's id for the process that shows a window's page, or
// null once the window or its page is gone. It never throws.
function pagePid(w) {
  try {
    if (!w || w.isDestroyed() || w.webContents.isDestroyed()) return null;
    return w.webContents.getOSProcessId();
  } catch {
    return null;
  }
}

// Help > Resource Usage: one small window of the shell's own. It gets readings
// only while open and closes with the main window. A throw from a menu click
// would reach the uncaught-exception handler, which quits the app.
function showUsageWindow() {
  let win = null;
  try {
    if (usageWindow && !usageWindow.isDestroyed()) {
      if (usageWindow.isMinimized()) usageWindow.restore();
      usageWindow.show();
      usageWindow.focus();
      return;
    }
    win = new BrowserWindow({
      width: 360, height: 240, useContentSize: true, resizable: false, maximizable: false,
      fullscreenable: false, title: 'Resource Usage', show: false,
      {{#has_icon}}icon: path.join(__dirname, 'assets', '{{icon_file}}'),{{/has_icon}}
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
        preload: path.join(__dirname, 'preload.js'), partition: 'persist:{{app_slug}}' }
    });
    usageWindow = win;
    win.removeMenu();
    guardContents(win.webContents);
    // A page that is gone closes its window, which stops the readings. Only
    // the main window shows the recovery screen.
    win.webContents.on('render-process-gone', (event, details) => {
      log('warn', `[usage] process gone: ${details && details.reason}`);
      if (!win.isDestroyed()) win.close();
    });
    const sampler = usage.createSampler({
      intervalMs: usage.REFRESH_MS,
      reader: usage.createProcessReader(),
      // The App window row leaves out this window's own page, which runs
      // only while it is open, unless the main window's page shares its
      // process.
      readShell: () => {
        const own = pagePid(win);
        return usage.shellReading(app.getAppMetrics(), own === pagePid(mainWindow) ? null : own);
      },
      // A suite's launcher has no server row, whatever currentBackend holds.
      currentServer: () => (appsManifest && !lastSelectedAppId ? null : currentBackend),
      uptime: () => process.uptime(),
      send: (view) => { if (!win.isDestroyed()) win.webContents.send('usage-reading', view); },
      log: (message) => log('warn', `[usage] ${message}`)
    });
    win.webContents.once('did-finish-load', () => sampler.start());
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      sampler.stop();
      if (usageWindow === win) usageWindow = null;
    });
    win.loadURL(shellPageUrl('usage.html'))
      .catch((err) => log('warn', `Could not load Resource Usage: ${err && err.message ? err.message : err}`));
  } catch (err) {
    log('error', 'Could not open Resource Usage:', err && err.message ? err.message : err);
    // A window left half set up would come back blank on the next click.
    if (win && !win.isDestroyed()) win.destroy();
    if (usageWindow === win) usageWindow = null;
  }
}

// Hand an outside address to the user's browser or mail client.
function openOutside(url) {
  shell.openExternal(url)
    .catch((err) => log('warn', `Could not open ${guard.shortenForLog(url)}: ${err && err.message ? err.message : err}`));
}

// Act on the guard's verdict for a navigation: an outside address opens in
// the browser instead of the app's window, and a blocked one goes nowhere.
function routeNavigation(event, url, verdict) {
  if (verdict === 'external') {
    event.preventDefault();
    openOutside(url);
  } else if (verdict === 'blocked') {
    event.preventDefault();
    log('warn', `Blocked navigation to ${guard.shortenForLog(url)}`);
  }
}

// Keep a window on the app: links and redirects away from it, and windows
// it asks to open, follow the guard's rules. Every window the app opens is
// guarded the same way.
function guardContents(contents) {
  const onMainFrameNavigation = (event) => {
    if (!event.isMainFrame) return;
    routeNavigation(event, event.url, guard.classifyUrl(event.url, appOrigins));
  };
  contents.on('will-navigate', onMainFrameNavigation);
  contents.on('will-redirect', onMainFrameNavigation);

  // A frame showing the app is held to the same rules; the guard leaves
  // frames showing anything else alone.
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return;
    const frameUrl = details.frame ? details.frame.url : '';
    routeNavigation(details, details.url,
      guard.classifyFrameNavigation(details.url, frameUrl, appOrigins));
  });

  contents.setWindowOpenHandler(({ url }) => {
    const verdict = guard.classifyUrl(url, appOrigins);
    if (verdict === 'internal') return { action: 'allow' };
    if (verdict === 'external') {
      openOutside(url);
    } else {
      log('warn', `Blocked a new window for ${guard.shortenForLog(url)}`);
    }
    return { action: 'deny' };
  });

  contents.on('did-create-window', (child) => guardContents(child.webContents));
}

// Grant a permission only while the window shows the app (or DevTools). The
// page the window shows decides, not the frame that asks, so content the app
// embeds can use what the app's own frame attributes give it. An address a
// page hands to another program through Chromium is checked the same way.
function guardSession(ses) {
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(guard.allowPermission({
      permission,
      topLevelUrl: webContents ? webContents.getURL() : undefined,
      requestingUrl: details.requestingUrl,
      externalUrl: details.externalURL,
    }, appOrigins));
  });
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    guard.allowPermission({
      permission,
      topLevelUrl: details.embeddingOrigin || (webContents ? webContents.getURL() : undefined),
      requestingUrl: requestingOrigin,
    }, appOrigins));
}

// Stop the persistent shinylive server. Called ONLY at quit; the launcher
// teardown sites deliberately leave it running so the origin (and its
// root-scoped service worker) survives app-to-app navigation.
function stopSharedShinyliveServer() {
  if (sharedShinyliveServer) {
    try {
      sharedShinyliveServer.removeAllListeners();
      sharedShinyliveServer.stop();
    } catch (e) { /* best-effort */ }
    sharedShinyliveServer = null;
    sharedShinylivePort = null;
  }
}

// Window state persistence -- remembers size and position between sessions
const windowStatePath = path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
  try {
    if (fs.existsSync(windowStatePath)) {
      return JSON.parse(fs.readFileSync(windowStatePath, 'utf8'));
    }
  } catch { /* ignore corrupt state file */ }
  return null;
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getBounds();
    const isMaximized = mainWindow.isMaximized();
    fs.writeFile(windowStatePath, JSON.stringify({ bounds, isMaximized }), () => {});
  } catch { /* ignore write errors */ }
}

// resize/move fire continuously during a drag; debounce so we write once the
// interaction settles rather than synchronously on every frame.
let saveWindowStateTimer = null;
function scheduleSaveWindowState() {
  if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer);
  saveWindowStateTimer = setTimeout(saveWindowState, 400);
}
{{#tray_enabled}}
let tray = null;
let trayMenu = null;
{{/tray_enabled}}

{{#tray_enabled}}
// The tray's default icon, a 32x32 PNG of a window outline.
const DEFAULT_TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAgklEQVR42u3XMQ6AIAyF4R6CK5hwL4/n2GM5MnRETGhCCDhZyvCGf9GEfouh0nHe5BkBAED3IJa4JKX8c1LPjjPA+yIZDO5LLaIF8ILhGo8AshAgI0Be3L4A608PAAAAAACAfQF6HQfD4eHrOtaF5DJChHr2dCFxX8ncl1L8FwDg0gOu1ddlhApUYgAAAABJRU5ErkJggg==';

function createTray() {
  // The tray shows tray.icon, or else the app icon. Electron reads PNG and
  // JPEG files on every platform and ICO files only on Windows, and cannot
  // read an .icns file. A file it cannot read loads as an empty image, which
  // would leave the tray blank, so the default icon takes its place.
  let trayIcon = nativeImage.createEmpty();
  {{#has_tray_icon}}
  trayIcon = nativeImage.createFromPath(path.join(__dirname, 'assets', '{{{tray_icon_js}}}'));
  if (trayIcon.isEmpty()) {
    log('warn', 'Cannot read the tray icon {{{tray_icon_js}}} on ' + process.platform + '; showing the default icon');
  }
  {{/has_tray_icon}}
  const useDefault = trayIcon.isEmpty();
  if (useDefault) {
    trayIcon = nativeImage.createFromDataURL(DEFAULT_TRAY_ICON);
  }
  trayIcon = trayIcon.resize({ width: 16, height: 16 });
  // macOS draws a template image in the menu bar's text color. resize()
  // returns an image without the template flag, so set it afterwards.
  if (useDefault && process.platform === 'darwin') {
    trayIcon.setTemplateImage(true);
  }

  tray = new Tray(trayIcon);
  tray.setToolTip('{{{tray_tooltip_js}}}');

  trayMenu = Menu.buildFromTemplate([
    {
      label: 'Status: Starting...',
      enabled: false,
      id: 'status'
    },
    { type: 'separator' },
    {
      label: 'Show',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(trayMenu);

  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}
{{/tray_enabled}}

{{#menu_enabled}}
// Help > About, shared by both menu templates. Each configured string comes
// from an escaped *_js template variable.
async function showAboutDialog() {
  const { dialog, shell } = require('electron');
  const detail = [
    'Version {{{app_version_js}}}',
    {{#has_app_description}}'', '{{{app_description_js}}}',{{/has_app_description}}
    {{#has_app_author}}'', 'Author: {{{app_author_js}}}',{{/has_app_author}}
    {{#has_app_copyright}}'', '{{{app_copyright_js}}}',{{/has_app_copyright}}
    '', 'Built with shinyelectron'
  ].join('\n');
  // buttons[i] runs actions[i]; OK only closes the dialog.
  const buttons = ['OK'];
  const actions = [null];
  {{#updates_enabled}}
  // A macOS build ships only a dmg, and electron-updater can update a Mac
  // app only from a zip, so the check is offered on Windows and Linux.
  if (process.platform !== 'darwin') {
    buttons.push('Check for Updates');
    actions.push(checkForUpdatesInteractive);
  }
  {{/updates_enabled}}
  {{#has_app_homepage}}
  buttons.push('Visit Website');
  actions.push(() => shell.openExternal('{{{app_homepage_js}}}'));
  {{/has_app_homepage}}
  {{#has_app_email}}
  buttons.push('Email');
  actions.push(() => shell.openExternal('mailto:{{{app_email_js}}}'));
  {{/has_app_email}}
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'About {{{app_name_js}}}',
    message: '{{{app_name_js}}}',
    detail,
    buttons,
    defaultId: 0,
    cancelId: 0,
    // Windows would otherwise show the extra buttons as command links.
    noLink: true
  });
  if (actions[response]) await actions[response]();
}

function createMenu() {
  const isMac = process.platform === 'darwin';

  {{#menu_minimal}}
  // Minimal menu -- File, Edit, Help only
  const template = [
    ...(isMac ? [{
      // Electron would label these items with app.name, which is the slug.
      label: '{{{app_name_js}}}',
      submenu: [
        { role: 'about', label: 'About {{{app_name_js}}}' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit {{{app_name_js}}}' }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {{#is_multi_app}}
    {
      label: 'Apps',
      submenu: [
        {
          label: 'Back to Launcher',
          accelerator: 'CmdOrCtrl+L',
          click: () => backToLauncher()
        }
      ]
    },
    {{/is_multi_app}}
    {
      label: 'Help',
      submenu: [
        {{#has_help_url}}
        {
          label: 'Documentation',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('{{{help_url_js}}}');
          }
        },
        {{/has_help_url}}
        {
          label: 'View Logs',
          click: () => {
            const { shell } = require('electron');
            shell.openPath(logDir);
          }
        },
        {
          id: 'resource-usage',
          label: 'Resource Usage',
          click: () => showUsageWindow()
        },
        { type: 'separator' },
        {
          label: 'About',
          click: () => {
            showAboutDialog().catch((err) => log('error', 'About dialog failed:', err));
          }
        }
      ]
    }
  ];
  {{/menu_minimal}}
  {{^menu_minimal}}
  // Default menu -- full menu bar
  const template = [
    ...(isMac ? [{
      // Electron would label these items with app.name, which is the slug.
      label: '{{{app_name_js}}}',
      submenu: [
        { role: 'about', label: 'About {{{app_name_js}}}' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide {{{app_name_js}}}' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit {{{app_name_js}}}' }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        {{#show_dev_tools}}
        { role: 'toggleDevTools' },
        {{/show_dev_tools}}
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [
          { type: 'separator' },
          { role: 'front' }
        ] : [
          { role: 'close' }
        ])
      ]
    },
    {{#is_multi_app}}
    {
      label: 'Apps',
      submenu: [
        {
          label: 'Back to Launcher',
          accelerator: 'CmdOrCtrl+L',
          click: () => backToLauncher()
        }
      ]
    },
    {{/is_multi_app}}
    {
      label: 'Help',
      submenu: [
        {{#has_help_url}}
        {
          label: 'Documentation',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('{{{help_url_js}}}');
          }
        },
        {{/has_help_url}}
        {
          label: 'View Logs',
          click: () => {
            const { shell } = require('electron');
            shell.openPath(logDir);
          }
        },
        {
          id: 'resource-usage',
          label: 'Resource Usage',
          click: () => showUsageWindow()
        },
        { type: 'separator' },
        {
          label: 'About',
          click: () => {
            showAboutDialog().catch((err) => log('error', 'About dialog failed:', err));
          }
        }
      ]
    }
  ];
  {{/menu_minimal}}

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
{{/menu_enabled}}

{{#updates_enabled}}
function setupAutoUpdater() {
  // run_electron_app(update_version = ) leaves dev-app-update.yml in the app
  // folder for one development run; electron-updater then checks the local feed
  // it names. An installed app never takes this path: it is packaged, and its
  // app path is inside the archive.
  if (!app.isPackaged && fs.existsSync(path.join(app.getAppPath(), 'dev-app-update.yml'))) {
    autoUpdater.forceDevUpdateConfig = true;
  }

  autoUpdater.logger = updaterLog;
  autoUpdater.logger.transports.file.level = 'info';

  autoUpdater.autoDownload = {{#auto_download}}true{{/auto_download}}{{^auto_download}}false{{/auto_download}};
  autoUpdater.autoInstallOnAppQuit = {{#auto_install}}true{{/auto_install}}{{^auto_install}}false{{/auto_install}};
  // NSIS updater: ship the full installer, not a web installer.
  autoUpdater.disableWebInstaller = true;

  autoUpdater.on('checking-for-update', () => {
    updaterLog.info('Checking for updates...');
  });

  autoUpdater.on('update-available', (info) => {
    updaterLog.info('Update available:', info.version);
    // Check for Updates answers in its own dialog.
    if (interactiveUpdateCheck) return;
    // Show non-intrusive notification instead of modal
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      // With autoDownload on, the download has already started.
      const notification = new Notification({
        title: 'Update Available',
        body: autoUpdater.autoDownload
          ? `Version ${info.version} is downloading.`
          : `Version ${info.version} is available. Click to download.`,
        silent: true
      });
      notification.on('failed', (_event, error) => updaterLog.warn('Update notice could not be shown:', error));
      if (!autoUpdater.autoDownload) {
        notification.on('click', () => {
          autoUpdater.downloadUpdate().catch((err) => updaterLog.error('Update download failed:', err));
        });
      }
      notification.show();
    } else {
      // Fallback to log
      updaterLog.info(`Update ${info.version} available; user will be notified on next check`);
    }
  });

  autoUpdater.on('update-not-available', () => {
    updaterLog.info('No updates available');
  });

  autoUpdater.on('download-progress', (progress) => {
    updaterLog.info(`Download progress: ${progress.percent}%`);
  });

  autoUpdater.on('update-downloaded', (info) => {
    updaterLog.info('Update downloaded');
    const { dialog } = require('electron');
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Update Ready',
      message: 'A new version has been downloaded. Restart now to apply the update?',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }).then((result) => {
      if (result.response === 0) {
        // Quit cleanly before handing over to the installer: stop the backend
        // (R/Shiny) and wait for its process to exit so it releases the
        // bundled runtime's files, and suppress the window-close confirmation
        // so the update cannot be cancelled halfway.
        isShuttingDown = true;
        app.isQuitting = true;

        let handedOver = false;
        const handOver = () => {
          if (handedOver) return;
          handedOver = true;
          // quitAndInstall() reports a failed install through 'error' and
          // leaves the app running with its backend already stopped. Undo the
          // shutdown so the window closes normally and tell the user.
          const onInstallError = (err) => {
            isShuttingDown = false;
            app.isQuitting = false;
            const options = {
              type: 'error',
              title: 'Update Failed',
              message: 'The update could not be installed.',
              detail: (err && err.message ? err.message + '\n\n' : '') +
                'Please restart the app manually.',
              buttons: ['OK'],
              noLink: true
            };
            if (mainWindow && !mainWindow.isDestroyed()) {
              dialog.showMessageBox(mainWindow, options);
            } else {
              dialog.showMessageBox(options);
            }
          };
          autoUpdater.once('error', onInstallError);
          try {
            autoUpdater.quitAndInstall();
          } catch (err) {
            autoUpdater.removeListener('error', onInstallError);
            onInstallError(err);
          }
        };

        stopSharedShinyliveServer();
        if (!currentBackend) {
          // No per-app backend is running (launcher or a shinylive app).
          handOver();
          return;
        }
        // Hand over once the backend process has exited, or after
        // shutdown_timeout if it is still running by then.
        let fallback = null;
        const timedOut = new Promise((resolve) => {
          fallback = setTimeout(resolve, {{shutdown_timeout}});
        });
        // Don't block on taskkill: waiting for it here froze the app on
        // Windows. The race below already waits for the process to exit,
        // up to the timeout above.
        const exited = Promise.resolve(currentBackend.stop({ wait: false })).catch(() => {});
        Promise.race([exited, timedOut]).then(() => {
          clearTimeout(fallback);
          handOver();
        });
      }
    });
  });

  autoUpdater.on('error', (err) => {
    updaterLog.error('AutoUpdater error:', err);
  });
}

// Help > About > Check for Updates. Unlike the startup check, this answers
// every outcome with a dialog.
async function checkForUpdatesInteractive() {
  const { dialog } = require('electron');
  const show = (type, message, detail) =>
    dialog.showMessageBox(mainWindow, { type, title: 'Check for Updates', message, detail, noLink: true })
      .catch((err) => updaterLog.error('Update dialog failed:', err));
  const reason = (err) => String((err && err.message) || err);
  const downloadFailed = (err) => show('warning', 'Could not download the update', reason(err));

  let result;
  interactiveUpdateCheck = true;
  try {
    result = await autoUpdater.checkForUpdates();
  } catch (err) {
    await show('warning', 'Could not check for updates', reason(err));
    return;
  } finally {
    interactiveUpdateCheck = false;
  }

  // electron-updater answers null when it is inactive, as in a copy that is
  // not an installed build (npm run electron, for example).
  if (!result) {
    await show('info', 'Updates work only in the installed app',
      'This copy was not installed from a release, so it cannot check for updates.');
    return;
  }
  if (!result.isUpdateAvailable) {
    await show('info', 'You are up to date', `Version ${app.getVersion()} is the latest version.`);
    return;
  }

  const version = result.updateInfo.version;
  if (autoUpdater.autoDownload) {
    // The download is already running; the update-downloaded handler asks
    // to restart once it finishes.
    if (result.downloadPromise) result.downloadPromise.catch(downloadFailed);
    await show('info', `Version ${version} is downloading`,
      'You will be asked to restart when it is ready.');
    return;
  }
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Check for Updates',
    message: `Version ${version} is available`,
    detail: `You have version ${app.getVersion()}.`,
    buttons: ['Download', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (response === 0) {
    // The update-downloaded handler asks to restart once the download completes.
    autoUpdater.downloadUpdate().catch(downloadFailed);
  }
}
{{/updates_enabled}}

function createWindow() {
  // Restore saved window state or use defaults.
  // Only apply saved x/y when the saved bounds are visible on at least one
  // currently connected display; a disconnected monitor would otherwise hide
  // the window off-screen with no way for the user to recover it.
  const savedState = loadWindowState();
  const windowWidth = (savedState && savedState.bounds) ? savedState.bounds.width : {{window_width}};
  const windowHeight = (savedState && savedState.bounds) ? savedState.bounds.height : {{window_height}};

  let windowX = undefined;
  let windowY = undefined;
  if (savedState && savedState.bounds) {
    const { x, y, width, height } = savedState.bounds;
    try {
      const displays = screen.getAllDisplays();
      const visible = displays.some(d => {
        const wa = d.workArea;
        // Intersection test: both rectangles must overlap by at least 1px
        return x < wa.x + wa.width && x + width > wa.x &&
               y < wa.y + wa.height && y + height > wa.y;
      });
      if (visible) {
        windowX = x;
        windowY = y;
      }
      // If not visible on any display, leave windowX/windowY undefined so
      // Electron centers the window on the primary display.
    } catch {
      // screen API unavailable (should not happen after app.whenReady);
      // fall back to centered window.
    }
  }

  // Create the browser window
  mainWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    x: windowX,
    y: windowY,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      enableRemoteModule: false,
      webSecurity: true,
      // Isolate each app's session to prevent Service Worker cache
      // cross-contamination between multiple shinyelectron apps
      partition: 'persist:{{app_slug}}'
    },
    {{#has_icon}}icon: path.join(__dirname, 'assets', '{{icon_file}}'),{{/has_icon}}
    show: false
  });

  if (savedState && savedState.isMaximized) {
    mainWindow.maximize();
  }

  // Save window state on resize/move (debounced; these events fire rapidly)
  mainWindow.on('resize', scheduleSaveWindowState);
  mainWindow.on('move', scheduleSaveWindowState);
  mainWindow.on('close', saveWindowState);

  // Stream the renderer console (webR / Pyodide / Shiny output and errors, which
  // otherwise surface only in DevTools) into the app log so every log lives in
  // one place. Handles both the newer single-object console-message signature
  // and the classic positional one.
  mainWindow.webContents.on('console-message', (e, level, message) => {
    const lvl = (e && e.level !== undefined) ? e.level : level;
    const msg = (e && e.message !== undefined) ? e.message : message;
    const isErr = lvl === 'error' || lvl === 'warning' ||
      (typeof lvl === 'number' && lvl >= 2);
    log(isErr ? 'error' : 'info', `[renderer] ${msg}`);
  });
  mainWindow.webContents.on('did-fail-load', (event, code, desc, url) => {
    log('error', `[renderer] failed to load ${url}: ${desc} (${code})`);
  });
  // A crashed page leaves the window blank. Show the error screen instead,
  // and tell it why once it has loaded and subscribed. Its Retry brings the
  // app back. If the error screen's own page goes as well, leave the window
  // as it is: loading it again would only repeat that.
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    const reason = details && details.reason;
    log('error', `[renderer] process gone: ${reason}`);
    if (!guard.shouldShowWindowCrash(reason, isShuttingDown, crashScreenLoading)) {
      if (crashScreenLoading) log('error', '[renderer] The recovery screen could not be shown');
      return;
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // Retry brings the app back only when the app was the page that crashed.
    // A crash on the launcher or a startup screen leaves the address alone,
    // and so does one on the error screen, whose Retry still has the app to
    // show: clearing it there would start a second server beside the first.
    const crashedOrigin = guard.appOrigin(mainWindow.webContents.getURL());
    if (crashedOrigin !== null && appOrigins.has(crashedOrigin)) {
      crashedAppUrl = lastAppUrl;
    }
    crashScreenLoading = true;
    mainWindow.webContents.once('did-finish-load', () => {
      crashScreenLoading = false;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lifecycle-status', {
          phase: 'window_crashed', message: 'Reason: ' + reason
        });
      }
    });
    loadShellPage('lifecycle.html').catch((err) =>
      log('warn', `[renderer] Could not load the recovery screen: ${err && err.message ? err.message : err}`));
  });

  guardContents(mainWindow.webContents);
  guardSession(mainWindow.webContents.session);

  // Multi-app: load launcher instead of starting backend immediately
  if (appsManifest) {
    loadShellPage('launcher.html');
  } else {
  // Load lifecycle page
  loadShellPage('lifecycle.html');
  }

  // Start backend server
  const port = {{server_port}};

  // Resolve app path -- for native backends, files are unpacked from ASAR
  let appPath = path.join(__dirname, 'src', 'app');
  const unpackedPath = appPath.replace('app.asar', 'app.asar.unpacked');
  if (unpackedPath !== appPath && fs.existsSync(unpackedPath)) {
    appPath = unpackedPath;
  }

  if (!appsManifest) {
  // Forward backend status to lifecycle page
  backend.on('status', (data) => {
    log('info', `[lifecycle] ${data.phase}: ${data.message || ''}`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('lifecycle-status', data);
    }

    // Track server running state
    if (data.phase === 'server_ready') serverRunning = true;
    if (data.phase === 'stopping_server' || data.phase === 'error' || data.phase === 'server_crashed') serverRunning = false;

    // Update tray status
    {{#tray_enabled}}
    if (tray) {
      let statusText = 'Starting...';
      if (data.phase === 'server_ready') statusText = 'Running';
      else if (data.phase === 'error' || data.phase === 'server_crashed') statusText = 'Error';
      else if (data.phase === 'shutting_down') statusText = 'Shutting down...';
      else if (data.phase === 'finding_runtime') statusText = 'Finding runtime...';
      else if (data.phase === 'installing_packages') statusText = 'Installing packages...';
      else if (data.phase === 'checking_packages') statusText = 'Checking packages...';

      tray.setToolTip('{{{app_name_js}}} - ' + statusText);
      // Also update the Status menu item label so the context menu reflects
      // the current state (guards against older Electron builds missing
      // getMenuItemById by wrapping in try/catch).
      try {
        if (trayMenu) {
          const statusItem = trayMenu.getMenuItemById('status');
          if (statusItem) {
            statusItem.label = 'Status: ' + statusText;
            tray.setContextMenu(trayMenu);
          }
        }
      } catch { /* menu update is best-effort */ }
    }
    {{/tray_enabled}}
  });

  // Defensive: an 'error' event with no listener throws in Node and would
  // crash the main process, so always keep one attached.
  backend.on('error', (err) => {
    log('error', 'Backend error event:', err && err.message ? err.message : err);
  });
  backend.on('output', logAppOutput);

  backend.start({
    appPath: appPath,
    port: port,
    config: {{{backend_config_json}}}
  }).then(({ port: p }) => {
    actualPort = p;
    log('info', 'Server ready on port', actualPort);
    loadApp(`http://localhost:${actualPort}`);
  }).catch((err) => {
    if (isSupersededStart(err)) return;
    log('error', 'Backend start failed:', err.message);
  });
  } // end if (!appsManifest)

  // Launch (or re-launch) a selected multi-app sub-app. Shared by the
  // select_app and retry IPC actions so retry re-attempts the SAME app
  // rather than the single-app defaults.
  function startSelectedApp(appId) {
    // Retry belongs to this app from now on, not to one whose window crashed.
    crashedAppUrl = null;
    var selectedApp = appsManifest && appsManifest.apps.find(function(a) { return a.id === appId; });
    if (!selectedApp) return;

    // Derive the serve descriptor defensively so an absent/older apps-manifest
    // (no `serve`) degrades to native dispatch instead of throwing. The per-app
    // runtime_strategy comes from the serve descriptor when present.
    var serve = selectedApp.serve || {};
    var serveKind = serve.kind || (
      selectedApp.runtime_strategy === 'shinylive' ? 'shinylive' :
      (selectedApp.runtime_strategy === 'container' ? 'container' : 'native')
    );
    var serveStrategy = serve.runtime_strategy || selectedApp.runtime_strategy || appsManifest.runtime_strategy;

    // Stop the OUTGOING per-app backend and purge its listeners, but NEVER the
    // shared shinylive server -- it is tracked separately (sharedShinyliveServer)
    // and must outlive launcher round-trips and native-backend starts.
    if (currentBackend && currentBackend !== sharedShinyliveServer) {
      currentBackend.removeAllListeners();
      currentBackend.stop();
    }
    currentBackend = null;

    // Shinylive apps share ONE persistent server bound to the site root.
    if (serveKind === 'shinylive') {
      startSharedShinyliveApp(selectedApp, serve);
      return;
    }

    // Native / container: load this app's own backend, keyed on the resolved
    // per-app runtime strategy (mixed-strategy suites).
    var appType = selectedApp.type || appsManifest.default_type;
    currentBackend = getBackendForApp(appType, serveStrategy);

    // Forward status to lifecycle.html and track running state (so multi-app
    // builds get the same quit-confirmation / shutdown UI as single-app).
    currentBackend.on('status', function(data) {
      log('info', '[lifecycle] ' + data.phase + ': ' + (data.message || ''));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lifecycle-status', data);
      }
      if (data.phase === 'server_ready') serverRunning = true;
      if (data.phase === 'stopping_server' || data.phase === 'error' || data.phase === 'server_crashed') serverRunning = false;
      // Update tray status for multi-app mode (mirrors the single-app handler)
      {{#tray_enabled}}
      if (tray) {
        var statusText = 'Starting...';
        if (data.phase === 'server_ready') statusText = 'Running';
        else if (data.phase === 'error' || data.phase === 'server_crashed') statusText = 'Error';
        else if (data.phase === 'shutting_down') statusText = 'Shutting down...';
        else if (data.phase === 'finding_runtime') statusText = 'Finding runtime...';
        else if (data.phase === 'installing_packages') statusText = 'Installing packages...';
        else if (data.phase === 'checking_packages') statusText = 'Checking packages...';
        tray.setToolTip((selectedApp.name || '{{{app_name_js}}}') + ' - ' + statusText);
        try {
          if (trayMenu) {
            var statusItem = trayMenu.getMenuItemById('status');
            if (statusItem) {
              statusItem.label = 'Status: ' + statusText;
              tray.setContextMenu(trayMenu);
            }
          }
        } catch { /* menu update is best-effort */ }
      }
      {{/tray_enabled}}
    });
    // Defensive: never let an 'error' event with no listener crash the process.
    currentBackend.on('error', function(err) {
      log('error', 'Backend error event:', err && err.message ? err.message : err);
    });
    currentBackend.on('output', logAppOutput);

    // Show lifecycle page during startup
    loadShellPage('lifecycle.html');

    // Resolve the app path (ASAR-aware). Prefer the serve descriptor's
    // path/site; fall back to the legacy top-level path for older manifests.
    var selectedAppPath = path.join(__dirname, serve.path || serve.site || selectedApp.path);
    var unpackedAppPath = selectedAppPath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedAppPath !== selectedAppPath && fs.existsSync(unpackedAppPath)) {
      selectedAppPath = unpackedAppPath;
    }

    // Start the backend
    // app_slug stays as the suite-level slug (for shared venv/runtime);
    // app_id identifies the sub-app (for per-app prefs/caching).
    currentBackend.start({
      appPath: selectedAppPath,
      port: port,
      config: Object.assign({}, {{{backend_config_json}}}, {
        app_type: appType,
        app_id: selectedApp.id,
        runtime_strategy: serveStrategy
      })
    }).then(function(result) {
      actualPort = result.port;
      loadApp('http://localhost:' + actualPort);
    }).catch(function(err) {
      if (isSupersededStart(err)) return;
      log('error', 'Backend start failed:', err.message);
    });
  }

  // Start (lazily) or reuse the single shared shinylive server. It binds to the
  // SITE ROOT (src/shinylive-site), so every sub-app is reachable at /<subdir>/
  // on ONE stable origin. Reuse means launcher round-trips and native-backend
  // starts never tear it down (the teardown sites skip sharedShinyliveServer).
  function startSharedShinyliveApp(selectedApp, serve) {
    var subdir = serve.subdir || selectedApp.id;
    var navigate = function() {
      // Trailing slash + 127.0.0.1 (never localhost) keeps one origin and one
      // root-scoped service worker across sub-app navigations.
      loadApp('http://127.0.0.1:' + sharedShinylivePort + '/' + subdir + '/');
    };

    if (sharedShinyliveServer && sharedShinylivePort) {
      // The server is already up and reports nothing more, so note here that
      // an app is open again: leaving for the launcher cleared it.
      serverRunning = true;
      navigate();
      return;
    }

    // Resolve the site root (ASAR-aware) and start the persistent server once.
    var siteRoot = path.join(__dirname, serve.site || 'src/shinylive-site');
    var unpackedSite = siteRoot.replace('app.asar', 'app.asar.unpacked');
    if (unpackedSite !== siteRoot && fs.existsSync(unpackedSite)) {
      siteRoot = unpackedSite;
    }

    loadShellPage('lifecycle.html');
    sharedShinyliveServer = require('./backends/shinylive');
    sharedShinyliveServer.on('status', function(data) {
      log('info', '[shinylive] ' + data.phase + ': ' + (data.message || ''));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lifecycle-status', data);
      }
      if (data.phase === 'server_ready') serverRunning = true;
    });
    sharedShinyliveServer.on('error', function(err) {
      log('error', 'Shinylive server error:', err && err.message ? err.message : err);
    });
    sharedShinyliveServer.start({
      appPath: siteRoot,
      port: port,
      config: Object.assign({}, {{{backend_config_json}}}, {
        app_type: selectedApp.type,
        app_id: selectedApp.id
      })
    }).then(function(result) {
      sharedShinylivePort = result.port;
      navigate();
    }).catch(function(err) {
      log('error', 'Shinylive server start failed:', err.message);
      // Reset the singleton so a subsequent selection gets a clean server
      // with no accumulated duplicate listeners.
      sharedShinyliveServer.removeAllListeners();
      sharedShinyliveServer = null;
      // sharedShinylivePort is already null (start never completed)
    });
  }

  // Handle IPC actions from lifecycle.html and launcher.html (retry, quit, select_app, etc.)
  // Wrapped in try/catch: a backend emit or getBackendForApp throwing
  // should not crash the Electron main process silently.
  ipcMain.on('lifecycle-action', async (event, action) => {
    const senderUrl = event.senderFrame && event.senderFrame.url;
    const isMainFrame = Boolean(mainWindow) && event.senderFrame === mainWindow.webContents.mainFrame;
    if (!guard.isTrustedSender(senderUrl, isMainFrame, shellPages, process.platform === 'win32')) {
      log('warn', `Ignored a control action from ${senderUrl || 'an unknown page'}`);
      return;
    }
    try {
    var actionType = typeof action === 'string' ? action : action.type;

    if (actionType === 'retry') {
      // After a window crash the app's server may still be running. Show it
      // again rather than start a second server beside it. The address is
      // kept until the server fails to answer, so a second click that lands
      // before the app replaces this page also finds the server.
      if (crashedAppUrl) {
        const url = crashedAppUrl;
        const answered = await waitForServer(Number(new URL(url).port), { timeout: 2000, interval: 200 })
          .then(() => true, () => false);
        if (!answered) {
          crashedAppUrl = null;
          // A server that does not answer may be busy rather than gone, and
          // the retry below would start another beside it. Stop it first;
          // the session it was busy with went with the window.
          if (currentBackend && currentBackend !== sharedShinyliveServer) {
            await Promise.resolve(currentBackend.stop()).catch(() => {});
          }
        }
        if (isShuttingDown || !mainWindow || mainWindow.isDestroyed()) return;
        if (answered) {
          loadApp(url);
          return;
        }
      }
      if (appsManifest) {
        // Multi-app: re-attempt the last selected app, or return to launcher.
        if (lastSelectedAppId) {
          startSelectedApp(lastSelectedAppId);
        } else {
          loadShellPage('launcher.html');
        }
      } else {
        loadShellPage('lifecycle.html');
        backend.start({ appPath, port, config: {{{backend_config_json}}} }).then(({ port: p }) => {
          actualPort = p;
          loadApp(`http://localhost:${actualPort}`);
        }).catch((err) => {
          if (isSupersededStart(err)) return;
          log('error', 'Backend retry failed:', err.message);
        });
      }
    } else if (actionType === 'quit') {
      app.quit();
    } else if (actionType === 'install') {
      (currentBackend || backend).emit('install-packages', {
        libPath: action.libPath || 'system'
      });
    } else if (actionType === 'skip_install') {
      (currentBackend || backend).emit('skip-install');
    } else if (actionType === 'select_runtime') {
      (currentBackend || backend).emit('runtime-selected', { runtimePath: action.runtimePath });
    } else if (actionType === 'select_app') {
      lastSelectedAppId = action.appId;
      startSelectedApp(action.appId);

    } else if (actionType === 'back_to_launcher') {
      backToLauncher();
    }
    } catch (err) {
      log('error', 'IPC action failed:', err && err.message ? err.message : err);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lifecycle-status', {
          phase: 'error',
          message: 'Internal error handling action: ' + (err && err.message ? err.message : 'unknown')
        });
      }
    }
  });

  {{#menu_enabled}}
  createMenu();
  {{/menu_enabled}}
  {{^menu_enabled}}
  // Hide menu bar when menus are disabled
  mainWindow.setMenuBarVisibility(false);
  {{/menu_enabled}}

  // Clear Service Worker cache to prevent shinylive apps from serving
  // stale content when multiple apps share the same localhost origin
  mainWindow.webContents.session.clearStorageData({
    storages: ['serviceworkers', 'cachestorage']
  }).catch(() => {});

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.env.ELECTRON_DEV_TOOLS === 'true') {
      mainWindow.webContents.openDevTools();
    }
  });

  {{#tray_enabled}}
  {{#minimize_to_tray}}
  // Minimize to tray instead of taskbar
  mainWindow.on('minimize', (event) => {
    event.preventDefault();
    mainWindow.hide();
  });
  {{/minimize_to_tray}}
  {{/tray_enabled}}

  // Shutdown flow
  mainWindow.on('close', (event) => {
    {{#tray_enabled}}
    {{#close_to_tray}}
    if (!app.isQuitting && !isShuttingDown) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    {{/close_to_tray}}
    {{/tray_enabled}}
    {{^tray_enabled}}
    if (!isShuttingDown && serverRunning) {
      event.preventDefault();
      const { dialog } = require('electron');
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'question',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        title: 'Close {{{app_name_js}}}',
        message: 'Are you sure you want to quit?'
      });

      if (choice === 0) {
        isShuttingDown = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          // Wait until the lifecycle page has loaded and subscribed, then show
          // the headline and START the backend teardown there, so the backend's
          // own status (stopping container, removing container, ...) reaches the
          // renderer and is shown as a breakdown under "Closing application...".
          mainWindow.webContents.once('did-finish-load', () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('lifecycle-status', {
                phase: 'shutting_down', message: 'Closing application...'
              });
            }
            if (currentBackend) {
              // Quit shortly after the backend reports teardown is complete;
              // the shutdown_timeout below is the hard fallback.
              const onExit = (d) => {
                if (d && d.phase === 'app_exit') {
                  currentBackend.removeListener('status', onExit);
                  setTimeout(() => app.quit(), 700);
                }
              };
              currentBackend.on('status', onExit);
              currentBackend.stop();
            } else {
              // No per-app backend is running (shinylive uses the shared
              // server, which is stopped in before-quit). Proceed immediately
              // instead of waiting the full shutdown_timeout.
              setTimeout(() => app.quit(), 0);
            }
          });
          loadShellPage('lifecycle.html');
        } else if (currentBackend) {
          currentBackend.stop();
        }
        setTimeout(() => app.quit(), {{shutdown_timeout}});
      }
      return;
    }
    {{/tray_enabled}}
    if (!isShuttingDown) {
      isShuttingDown = true;
      if (currentBackend) currentBackend.stop();
      // Don't preventDefault -- let the window close immediately
    }
  });

  // Handle window closed
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (usageWindow && !usageWindow.isDestroyed()) usageWindow.close();
  });
}

// App event handlers. Only the copy that holds the single-instance lock
// starts anything; a second launch has already asked to quit above.
if (hasInstanceLock) {
  // A second launch brings this window forward. Before the window exists
  // there is nothing to show yet, and the window is still on its way.
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    initLogging();
    log('info', 'App starting');
    log('info', 'Version: {{{app_version_js}}}');
    log('info', 'App type: {{app_type}}');
    log('info', 'Backend: {{backend_module}}');
    log('info', 'Platform:', process.platform, process.arch);
    log('info', 'Preferred port: {{server_port}}');

    // The native About panel, which the macOS App menu opens, shows the same
    // metadata as Help > About. Electron shows credits on macOS and Windows,
    // and website and authors on Linux.
    app.setAboutPanelOptions({
      applicationName: '{{{app_name_js}}}',
      applicationVersion: '{{{app_version_js}}}',
      {{#has_app_copyright}}
      copyright: '{{{app_copyright_js}}}',
      {{/has_app_copyright}}
      {{#has_about_credits}}
      credits: [
        {{#has_app_description}}'{{{app_description_js}}}',{{/has_app_description}}
        {{#has_app_author}}'Author: {{{app_author_js}}}',{{/has_app_author}}
      ].join('\n'),
      {{/has_about_credits}}
      {{#has_app_homepage}}
      website: '{{{app_homepage_js}}}',
      {{/has_app_homepage}}
      {{#has_app_author}}
      authors: ['{{{app_author_js}}}'],
      {{/has_app_author}}
    });

    createWindow();

    {{#tray_enabled}}
    createTray();
    {{/tray_enabled}}

    {{#updates_enabled}}
    setupAutoUpdater();
    {{#check_on_startup}}
    // Check for updates after app is ready
    setTimeout(() => {
      autoUpdater.checkForUpdatesAndNotify();
    }, 3000);
    {{/check_on_startup}}
    {{/updates_enabled}}

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (currentBackend) currentBackend.stop();
    // Always quit when window closes -- keeping a Shiny server running
    // in the background with no window doesn't make sense.
    // (Tray-enabled apps handle this differently via close-to-tray.)
    app.quit();
  });

  {{#tray_enabled}}
  {{#close_to_tray}}
  app.on('before-quit', () => {
    app.isQuitting = true;
  });
  {{/close_to_tray}}
  {{/tray_enabled}}

  app.on('before-quit', () => {
    if (currentBackend) currentBackend.stop();
    // The shared shinylive server is stopped ONLY here, at quit.
    stopSharedShinyliveServer();
  });
}

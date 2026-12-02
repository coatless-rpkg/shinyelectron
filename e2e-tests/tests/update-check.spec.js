// @ts-check
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp, createTestApp, runR, rPath } = require('./helpers');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'inst', 'electron', 'tools', 'update-feed-server.js');

// A slug no real app has, so anything the app leaves behind is recognizably
// this test's.
const SLUG = 'shinyelectron-e2e-update-check';

const CONFIG = `app:
  name: "Update Check"
  slug: "${SLUG}"
  version: "1.0.0"

updates:
  enabled: true
  provider: "github"
  check_on_startup: true
  github:
    owner: "example"
    repo: "${SLUG}"
`;

// Record what the app says about updates instead of showing it. The About
// dialog answers Check for Updates; every other dialog its cancel button.
// All in one synchronous block: if the listener fires, the replacements were
// in place before the startup check began.
async function recordUpdateAnswers(electronApp) {
  await electronApp.evaluate(({ app, dialog, Notification }) => {
    // In Electron process.mainModule is Electron's own module, which finds
    // nothing in the app's node_modules. Required from the app folder,
    // electron-updater comes from the module cache: main.js's own autoUpdater.
    const { createRequire } = process.getBuiltinModule('module');
    const { join } = process.getBuiltinModule('path');
    const appRequire = createRequire(join(app.getAppPath(), 'package.json'));
    const { autoUpdater } = appRequire('electron-updater');
    // The updater logs through electron-log, which on macOS writes to
    // ~/Library/Logs/<name>, outside the temporary profile. Keep it in the profile.
    appRequire('electron-log').transports.file.resolvePathFn =
      () => join(app.getPath('userData'), 'logs', 'updater.log');
    globalThis.recordedBeforeCheck = false;
    autoUpdater.once('checking-for-update', () => { globalThis.recordedBeforeCheck = true; });
    // Count downloads, still starting them, so a test can see that none began.
    globalThis.downloads = 0;
    const download = autoUpdater.downloadUpdate;
    autoUpdater.downloadUpdate = function (...args) {
      globalThis.downloads += 1;
      return download.apply(this, args);
    };
    globalThis.dialogs = [];
    globalThis.notices = [];
    dialog.showMessageBox = async (...args) => {
      const o = args[args.length - 1];
      globalThis.dialogs.push({ title: o.title, message: o.message, detail: o.detail, buttons: o.buttons });
      const check = (o.buttons || []).indexOf('Check for Updates');
      return { response: check >= 0 ? check : (o.cancelId ?? 0), checkboxChecked: false };
    };
    Notification.isSupported = () => true;
    Notification.prototype.show = function () {
      globalThis.notices.push({ title: this.title, body: this.body });
    };
  });
}

// Help > About, as picked from the menu. Playwright cannot click a native
// menu, so the main process clicks the item.
const openAbout = (electronApp) => electronApp.evaluate(({ Menu }) =>
  Menu.getApplicationMenu().items.find((item) => item.label === 'Help')
    .submenu.items.find((item) => item.label === 'About').click());

// What Check for Updates answered, in the order the dialogs came.
const updateAnswers = (electronApp) => electronApp.evaluate(() => globalThis.dialogs
  .filter((d) => d.title === 'Check for Updates')
  .map(({ message, detail }) => ({ message, detail })));

// The buttons each of those answers offered, in the same order.
const answerButtons = (electronApp) => electronApp.evaluate(() => globalThis.dialogs
  .filter((d) => d.title === 'Check for Updates')
  .map((d) => d.buttons));

test.describe('Update check against a local feed', () => {
  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-update-check');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');
  const VERSIONS = ['2.0.0', '1.0.0'];

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;
  /** @type {import('child_process').ChildProcess[]} */
  const feeds = [];

  // Serve a folder with the feed server, as run_electron_app() does. The
  // server is listed before it answers, so afterAll stops it whatever
  // happens. Resolves with the server and the address it prints first.
  function startFeed(folder) {
    const child = spawn(process.execPath, [SERVER, folder], { stdio: 'pipe' });
    feeds.push(child);
    return new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { err += chunk; });
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const end = out.indexOf('\n');
        if (end >= 0) resolve({ child, url: out.slice(0, end).trim() });
      });
      child.once('error', reject);
      // close, not exit: by then its standard error has been read.
      child.once('close', (code) => reject(new Error(`The feed server exited with status ${code}: ${err}`)));
    });
  }

  const devConfig = () => path.join(electronDir, 'dev-app-update.yml');

  // Launch the app against the feed offering `version`, or with no feed
  // config at all when `version` is null.
  async function launchAgainst(version) {
    if (version) {
      fs.copyFileSync(path.join(TMP_DIR, `dev-${version}`, 'dev-app-update.yml'), devConfig());
    }
    electronApp = await launchApp(electronDir);
    await recordUpdateAnswers(electronApp);
    await electronApp.firstWindow();
  }

  test.beforeAll(async () => {
    // The build alone can take minutes.
    test.setTimeout(600000);
    createTestApp(APP_DIR, 'library(shiny); shinyApp(fluidPage("Update check"), function(input, output) {})');
    fs.writeFileSync(path.join(APP_DIR, '_shinyelectron.yml'), CONFIG);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });

    // The server reads files when they are asked for, so the feeds can be
    // written after it starts.
    const urls = {};
    for (const version of VERSIONS) {
      fs.mkdirSync(path.join(TMP_DIR, `feed-${version}`), { recursive: true });
      fs.mkdirSync(path.join(TMP_DIR, `dev-${version}`), { recursive: true });
      const { url } = await startFeed(path.join(TMP_DIR, `feed-${version}`));
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      urls[version] = url;
    }

    const writes = VERSIONS.map((version) => `
      write_update_feed("${rPath(path.join(TMP_DIR, `feed-${version}`))}", "${version}", "${SLUG}")
      write_dev_update_config("${rPath(path.join(TMP_DIR, `dev-${version}`))}", "${urls[version]}", "${SLUG}")
    `).join('');
    runR(`devtools::load_all("${rPath(ROOT)}", quiet = TRUE)\n${writes}`, { timeout: 120000 });
  });

  test.afterEach(async () => {
    try {
      if (electronApp) await electronApp.close();
    } finally {
      electronApp = null;
      if (electronDir) fs.rmSync(devConfig(), { force: true });
    }
  });

  test.afterAll(async () => {
    await Promise.all(feeds.map((child) => new Promise((resolve) => {
      // A server that never started, or already ended, has nothing to stop.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
        return resolve(undefined);
      }
      child.once('exit', resolve);
      child.kill();
      return undefined;
    })));
    fs.rmSync(TMP_DIR, { recursive: true, force: true, maxRetries: 5 });
  });

  test('the startup check announces the newer version', async () => {
    await launchAgainst('2.0.0');
    await expect.poll(() => electronApp.evaluate(() => globalThis.recordedBeforeCheck), {
      timeout: 20000, message: 'No startup check began after the recorder was in place',
    }).toBe(true);
    await expect.poll(() => electronApp.evaluate(() => globalThis.notices), { timeout: 20000 })
      .toContainEqual({ title: 'Update Available', body: 'Version 2.0.0 is available. Click to download.' });
    // The updater's log went to the temporary profile, not the home folder.
    await expect.poll(() => fs.existsSync(path.join(electronApp.userDataDir, 'logs', 'updater.log'))).toBe(true);
  });

  test.describe('Help > About > Check for Updates', () => {
    test.skip(process.platform === 'darwin', 'Help > About offers Check for Updates only on Windows and Linux');

    test('offers the newer version', async () => {
      await launchAgainst('2.0.0');
      await openAbout(electronApp);
      await expect.poll(() => updateAnswers(electronApp), { timeout: 20000 })
        .toEqual([{ message: 'Version 2.0.0 is available', detail: 'You have version 1.0.0.' }]);
      // It offered Download and Later, and Later, as answered, started no download.
      expect(await answerButtons(electronApp)).toEqual([['Download', 'Later']]);
      expect(await electronApp.evaluate(() => globalThis.downloads)).toBe(0);
    });

    test('says the app is up to date', async () => {
      await launchAgainst('1.0.0');
      await openAbout(electronApp);
      await expect.poll(() => updateAnswers(electronApp), { timeout: 20000 })
        .toEqual([{ message: 'You are up to date', detail: 'Version 1.0.0 is the latest version.' }]);
    });

    test('a run without the feed config is a normal one', async () => {
      await launchAgainst(null);
      await openAbout(electronApp);
      await expect.poll(() => updateAnswers(electronApp), { timeout: 20000 })
        .toEqual([{
          message: 'Updates work only in the installed app',
          detail: 'This copy was not installed from a release, so it cannot check for updates.',
        }]);
    });
  });
});

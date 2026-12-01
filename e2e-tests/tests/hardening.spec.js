// @ts-check
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp, createTestApp } = require('./helpers');
const { execSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const OUTSIDE = 'https://example.com/';
const TEL = 'tel:+15550100';

// Replace shell.openExternal() in the main process so that an address handed
// to the browser is recorded instead of opened.
async function recordOpened(electronApp) {
  await electronApp.evaluate(({ shell }) => {
    globalThis.opened = [];
    shell.openExternal = async (url) => {
      globalThis.opened.push(url);
    };
  });
}

function opened(electronApp) {
  return electronApp.evaluate(() => globalThis.opened);
}

// Record each navigation the window's page starts and whether the shell
// cancelled it. Added after launch, these listeners run after the shell's.
async function recordNavigations(electronApp) {
  await electronApp.firstWindow();
  await electronApp.evaluate(({ BrowserWindow }) => {
    globalThis.navigations = [];
    const record = (event) => globalThis.navigations.push({
      url: event.url, isMainFrame: event.isMainFrame, prevented: event.defaultPrevented,
    });
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    contents.on('will-navigate', record);
    // will-frame-navigate fires for the main frame too, which will-navigate
    // already records.
    contents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame) record(event);
    });
  });
}

async function navigationsTo(electronApp, url) {
  const all = await electronApp.evaluate(() => globalThis.navigations);
  return all.filter((n) => n.url === url);
}

// Click the middle of an element with plain mouse input, as a user would.
// Playwright's own click waits for any navigation it starts to finish, and
// one the shell cancels never reports an end, so that click would hang.
async function clickAt(window, locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('The element to click has no size');
  await window.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

function shinyliveAvailable() {
  try {
    execSync(`Rscript -e 'quit(status = !requireNamespace("shinylive", quietly = TRUE))'`, {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

test.describe('Hardening - r-shiny system', () => {
  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-hardening');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication} */
  let electronApp;
  let electronDir;

  test.beforeAll(async () => {
    createTestApp(APP_DIR, `
      library(shiny)
      shinyApp(
        ui = fluidPage(
          tags$a(id = "out", href = "${OUTSIDE}", "out"),
          tags$a(id = "pop", href = "${OUTSIDE}", target = "_blank", "pop"),
          tags$a(id = "tel", href = "${TEL}", "tel"),
          downloadButton("dl", "dl")
        ),
        server = function(input, output) {
          output$dl <- downloadHandler(
            filename = "hello.txt",
            content = function(file) writeLines("hello", file)
          )
        }
      )
    `);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.beforeEach(async () => {
    electronApp = await launchApp(electronDir);
    await recordOpened(electronApp);
    await recordNavigations(electronApp);
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  async function appWindow() {
    const window = await electronApp.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 30000 });
    await window.waitForSelector('#out', { timeout: 15000 });
    return window;
  }

  test('a plain outside link goes to the browser and the app stays', async () => {
    const window = await appWindow();
    await clickAt(window, window.locator('#out'));

    await expect.poll(() => opened(electronApp)).toEqual([OUTSIDE]);
    expect(await navigationsTo(electronApp, OUTSIDE))
      .toEqual([{ url: OUTSIDE, isMainFrame: true, prevented: true }]);
    expect(window.url()).toMatch(/^http:\/\/localhost:/);
  });

  test('a new-window outside link goes to the browser', async () => {
    const window = await appWindow();
    await clickAt(window, window.locator('#pop'));

    await expect.poll(() => opened(electronApp)).toEqual([OUTSIDE]);
    expect(electronApp.windows().length).toBe(1);
  });

  test('a link to another scheme is blocked', async () => {
    const window = await appWindow();
    const before = window.url();
    await clickAt(window, window.locator('#tel'));

    await expect.poll(() => navigationsTo(electronApp, TEL)).toHaveLength(1);
    expect(await navigationsTo(electronApp, TEL))
      .toEqual([{ url: TEL, isMainFrame: true, prevented: true }]);
    expect(await opened(electronApp)).toEqual([]);
    expect(window.url()).toBe(before);
  });

  test('the app page cannot reach the control bridge', async () => {
    const window = await appWindow();
    expect(await window.evaluate(() => typeof window.lifecycle)).toBe('undefined');
  });

  test('the app keeps the permissions it asks for', async () => {
    const window = await appWindow();
    const state = await window.evaluate(async () =>
      (await navigator.permissions.query({ name: 'geolocation' })).state);
    expect(state).toBe('granted');
  });

  test('a Shiny download still downloads', async () => {
    const window = await appWindow();
    await electronApp.evaluate(({ BrowserWindow }) => {
      globalThis.downloads = [];
      BrowserWindow.getAllWindows()[0].webContents.session.on('will-download', (event, item) => {
        globalThis.downloads.push(item.getFilename());
        item.cancel();
      });
    });
    // Shiny fills in the link's address once the download output is bound.
    await expect(window.locator('#dl')).toHaveAttribute('href', /download/);
    await clickAt(window, window.locator('#dl'));

    await expect.poll(() => electronApp.evaluate(() => globalThis.downloads)).toEqual(['hello.txt']);
    expect(await opened(electronApp)).toEqual([]);
    expect(electronApp.windows().length).toBe(1);
  });
});

// Start a second copy of the app on the first one's profile folder and wait
// for it to exit. It quits before Playwright could attach to it.
function launchSecondCopy(electronDir, userDataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [electronDir, `--user-data-dir=${userDataDir}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`The second copy did not exit within 15 s: ${output}`));
    }, 15000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

test.describe('Hardening - single instance', () => {
  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-hardening-single');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication} */
  let electronApp;
  let electronDir;

  test.beforeAll(async () => {
    createTestApp(APP_DIR, `
      library(shiny)
      shinyApp(
        ui = fluidPage(tags$p(id = "hello", "hello")),
        server = function(input, output) {}
      )
    `);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  function windowState() {
    return electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible() })));
  }

  test('a second launch exits and leaves one window', async () => {
    electronApp = await launchApp(electronDir);
    const window = await electronApp.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 30000 });

    const second = await launchSecondCopy(electronDir, electronApp.userDataDir);

    expect(second.output).toContain('is already running');
    expect(await windowState()).toEqual([{ visible: true }]);
  });

  test('a second launch during startup does not break the first', async () => {
    electronApp = await launchApp(electronDir);

    // The first copy may not have a window yet.
    await launchSecondCopy(electronDir, electronApp.userDataDir);

    const window = await electronApp.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 30000 });
    await window.waitForSelector('#hello', { timeout: 15000 });
    expect(electronApp.windows().length).toBe(1);
  });
});

test.describe('Hardening - r-shiny shinylive', () => {
  // Shinylive conversion and webR startup can be slow
  test.setTimeout(180000);

  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-hardening-shinylive');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication} */
  let electronApp;
  let electronDir;

  test.beforeAll(async () => {
    test.skip(!shinyliveAvailable(), 'The shinylive R package is not installed');

    createTestApp(APP_DIR, `
      library(shiny)
      shinyApp(
        ui = fluidPage(tags$a(id = "out", href = "${OUTSIDE}", "out")),
        server = function(input, output) {}
      )
    `);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'shinylive',
    });
  });

  test.beforeEach(async () => {
    electronApp = await launchApp(electronDir);
    await recordOpened(electronApp);
    await recordNavigations(electronApp);
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  test('a plain outside link in the app frame goes to the browser and the app stays', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 120000 });

    // Shinylive draws the app inside an iframe on the app's own address.
    const link = window.frameLocator('iframe').locator('#out');
    await link.waitFor({ timeout: 120000 });
    const appFrame = window.mainFrame().childFrames()[0];
    await clickAt(window, link);

    await expect.poll(() => opened(electronApp)).toEqual([OUTSIDE]);
    // Soft, so that a frame that left the app is reported as well.
    expect.soft(await navigationsTo(electronApp, OUTSIDE))
      .toEqual([{ url: OUTSIDE, isMainFrame: false, prevented: true }]);
    // Give a navigation that was not cancelled time to replace the frame.
    await window.waitForTimeout(1000);
    expect(appFrame.url()).toMatch(/^http:\/\/localhost:/);
    expect(window.url()).toMatch(/^http:\/\/localhost:/);
  });
});

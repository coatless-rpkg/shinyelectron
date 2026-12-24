// @ts-check
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp, createMultiAppProject, shinyliveAvailable } = require('./helpers');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-multi');
const PROJECT_DIR = path.join(TMP_DIR, 'project');
const BUILD_DIR = path.join(TMP_DIR, 'build');

// The two simple apps of every suite built here.
const SUITE_APPS = [
  {
    id: 'app-alpha',
    name: 'Alpha App',
    description: 'First test app',
    code: `
      library(shiny)
      shinyApp(
        ui = fluidPage(h1("Alpha", id = "app-title")),
        server = function(input, output) {}
      )
    `,
  },
  {
    id: 'app-beta',
    name: 'Beta App',
    description: 'Second test app',
    code: `
      library(shiny)
      shinyApp(
        ui = fluidPage(h1("Beta", id = "app-title")),
        server = function(input, output) {}
      )
    `,
  },
];

// The same apps under a dark brand for the whole suite and one of Alpha's own.
// Beta has none, so it takes the suite's.
const BRANDED_APPS = [
  {
    ...SUITE_APPS[0],
    brand: 'color:\n  background: "#1a1a2e"\n  foreground: "#eeeeee"\n  primary: "#e94560"\n',
  },
  SUITE_APPS[1],
];
const ALPHA_COLOURS = { background: 'rgb(26, 26, 46)', text: 'rgb(238, 238, 238)' };
const SUITE_COLOURS = { background: 'rgb(34, 34, 34)', text: 'rgb(255, 255, 255)' };

// That suite's own files: its brand, and a splash and preloader. The splash
// image is a 1x1 pink PNG.
const BRANDED_SUITE = {
  brand: 'color:\n  background: "#222222"\n  foreground: "#ffffff"\n  primary: "#375a7f"\n',
  config: '\nsplash:\n  text: "Opening..."\n  image: "logo.png"\n  duration: 1000\n' +
    '\npreloader:\n  message: "Starting the app"\n  background: "#101946"\n',
  files: {
    'logo.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  },
};

const QUIT_QUESTION = 'Are you sure you want to quit?';

// Replace the question the shell asks before it quits, in the main process.
// Each time the shell asks, the question is recorded and answered Cancel, so
// an app that asked stays open.
async function recordQuitQuestions(electronApp) {
  await electronApp.evaluate(({ dialog }) => {
    globalThis.quitQuestions = [];
    dialog.showMessageBoxSync = (...args) => {
      globalThis.quitQuestions.push(args[args.length - 1].message);
      return 1;
    };
  });
}

const quitQuestions = (electronApp) => electronApp.evaluate(() => globalThis.quitQuestions);

// Answer Quit to the question from here on, so that the app can close.
async function answerQuit(electronApp) {
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 0;
  }).catch(() => { /* the app has already exited */ });
}

// Close the main window, as its close button does, and say what followed:
// 'quit' when the app exited, or 'asked' when the shell asked whether to quit.
// Needs recordQuitQuestions(), whose Cancel keeps an app that asked open.
async function closeMainWindow(electronApp) {
  const before = (await quitQuestions(electronApp)).length;
  let exited = false;
  electronApp.once('close', () => { exited = true; });
  // The app can be gone before this call returns.
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    .catch(() => {});
  const outcome = async () => {
    if (exited) return 'quit';
    const asked = await quitQuestions(electronApp).then((all) => all.length, () => before);
    return asked > before ? 'asked' : 'open';
  };
  await expect.poll(outcome, { timeout: 15000 }).not.toBe('open');
  return outcome();
}

// Pick the app on a launcher card and wait until the window has drawn it.
// Waiting for the address alone is not enough: the first time a shinylive app
// is shown, its page reloads itself once its service worker is ready, and a
// reload that starts after Back to Launcher puts the app back.
async function openApp(window, card, appUrl, appTitle) {
  await window.waitForSelector('.app-card', { timeout: 10000 });
  await window.locator('.app-card').nth(card).click();
  await window.waitForURL(appUrl, { timeout: 120000 });
  await appTitle(window).waitFor({ timeout: 120000 });
}

// Apps > Back to Launcher, as picked from the menu. Playwright cannot click a
// native menu, so the main process clicks the item.
async function backToLauncher(electronApp, window) {
  await electronApp.evaluate(({ Menu }) => {
    const find = (items) => {
      for (const item of items) {
        if (item.label === 'Back to Launcher') return item;
        const inner = item.submenu && find(item.submenu.items);
        if (inner) return inner;
      }
      return null;
    };
    find(Menu.getApplicationMenu().items).click();
  });
  await window.waitForURL(/launcher\.html$/, { timeout: 15000 });
  await window.waitForSelector('.app-card', { timeout: 10000 });
}

// The colours of a page, or of a page in a frame.
const bodyColours = (page) => page.locator('body').evaluate((body) => {
  const style = getComputedStyle(body);
  return { background: style.backgroundColor, text: style.color };
});

// Watch an app of BRANDED_SUITE start: the splash in the app's own colours,
// then the preloader. The page is the window, or the frame over a shinylive app.
async function expectStartupScreens(page, splashColours) {
  await expect(page.locator('.splash-image')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.splash-text')).toHaveText('Opening...');
  expect(await bodyColours(page)).toEqual(splashColours);

  await expect(page.locator('#progress-status')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#progress-status')).toHaveText('Starting the app');
  // The background fades from the one to the other.
  await expect.poll(async () => (await bodyColours(page)).background).toBe('rgb(16, 25, 70)');
}

/**
 * The tests of the question the shell asks before it quits, which a suite of
 * native apps and a suite of shinylive apps share.
 * @param {object} suite
 * @param {() => import('@playwright/test').ElectronApplication} suite.app - The launched app.
 * @param {() => void} suite.exited - Called once the app has exited, so that
 *   nothing tries to close it again.
 * @param {RegExp} suite.appUrl - Matches the address of an open app.
 * @param {(window: import('@playwright/test').Page) => import('@playwright/test').Locator} suite.appTitle -
 *   The title of an open app, there once the app is drawn.
 * @param {boolean} suite.sharedServer - Whether every app is served from one
 *   server that keeps running at the launcher, as shinylive apps are.
 */
function quitQuestionTests({ app, exited, appUrl, appTitle, sharedServer }) {
  test('closing a fresh launcher quits without asking', async () => {
    const window = await app().firstWindow();
    await window.waitForSelector('.app-card', { timeout: 10000 });
    await recordQuitQuestions(app());

    expect(await closeMainWindow(app())).toBe('quit');
    exited();
  });

  test('closing the launcher after leaving an app quits without asking', async () => {
    const window = await app().firstWindow();
    await recordQuitQuestions(app());
    await openApp(window, 0, appUrl, appTitle);
    await backToLauncher(app(), window);

    expect(await closeMainWindow(app())).toBe('quit');
    exited();
  });

  test('closing inside an app asks, on the first visit and on a later one', async () => {
    const window = await app().firstWindow();
    await recordQuitQuestions(app());

    await openApp(window, 0, appUrl, appTitle);
    const firstOrigin = new URL(window.url()).origin;
    expect(await closeMainWindow(app())).toBe('asked');
    expect(await quitQuestions(app())).toEqual([QUIT_QUESTION]);

    await backToLauncher(app(), window);
    await openApp(window, 1, appUrl, appTitle);
    if (sharedServer) {
      // The server outlived the launcher, so it starts nothing and reports
      // nothing on this visit.
      expect(new URL(window.url()).origin).toBe(firstOrigin);
    }
    expect(await closeMainWindow(app())).toBe('asked');
    expect(await quitQuestions(app())).toEqual([QUIT_QUESTION, QUIT_QUESTION]);
    expect(window.url()).toMatch(appUrl);
  });
}

test.describe('Multi-App Launcher - r-shiny system', () => {
  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    // Create a multi-app project with two simple apps
    createMultiAppProject(PROJECT_DIR, SUITE_APPS);

    // Build the multi-app Electron app
    electronDir = buildApp({
      appdir: PROJECT_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.beforeEach(async () => {
    electronApp = await launchApp(electronDir);
  });

  test.afterEach(async () => {
    if (electronApp) {
      // The quit question tests answer Cancel, which would keep the app open.
      await answerQuit(electronApp);
      await electronApp.close();
    }
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) {
      fs.rmSync(TMP_DIR, { recursive: true });
    }
  });

  test('launcher page renders with app cards', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');

    // Should show launcher.html
    const url = window.url();
    expect(url).toContain('launcher.html');

    // Should have two app cards
    const cards = await window.$$('.app-card');
    expect(cards.length).toBe(2);
  });

  test('app cards display correct names', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    await window.waitForSelector('.app-card', { timeout: 10000 });

    const names = await window.$$eval('.app-name', els =>
      els.map(el => el.textContent)
    );
    expect(names).toContain('Alpha App');
    expect(names).toContain('Beta App');
  });

  test('app cards display descriptions', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    await window.waitForSelector('.app-card', { timeout: 10000 });

    const descs = await window.$$eval('.app-desc', els =>
      els.map(el => el.textContent)
    );
    expect(descs).toContain('First test app');
    expect(descs).toContain('Second test app');
  });

  test('clicking an app card navigates away from launcher', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    await window.waitForSelector('.app-card', { timeout: 10000 });

    // Click the first app card
    await window.click('.app-card');

    // Should navigate away from launcher.html
    await window.waitForFunction(
      () => !window.location.href.includes('launcher.html'),
      { timeout: 30000 }
    );

    const url = window.url();
    expect(url).not.toContain('launcher.html');
  });

  test('app icon shows first letter when no icon provided', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    await window.waitForSelector('.app-icon', { timeout: 10000 });

    const iconTexts = await window.$$eval('.app-icon', els =>
      els.map(el => el.textContent.trim())
    );
    // Should show first letter of app name
    expect(iconTexts).toContain('A');
    expect(iconTexts).toContain('B');
  });

  test.describe('the quit question', () => {
    // Two R servers start in turn in the longest of these.
    test.setTimeout(120000);

    quitQuestionTests({
      app: () => electronApp,
      exited: () => { electronApp = null; },
      appUrl: /^http:\/\/localhost:\d+/,
      appTitle: (window) => window.locator('#app-title'),
      sharedServer: false,
    });
  });
});

test.describe('Multi-App Launcher - brand', () => {
  // One R server starts in these.
  test.setTimeout(120000);

  const BRAND_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-multi-brand');
  const BRAND_PROJECT = path.join(BRAND_DIR, 'project');
  const BRAND_BUILD = path.join(BRAND_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    // The app replaces the startup screens once it is ready, so Alpha takes
    // long enough to start for both of them to be seen.
    const [alpha, beta] = BRANDED_APPS;
    createMultiAppProject(
      BRAND_PROJECT, [{ ...alpha, code: `Sys.sleep(5)\n${alpha.code}` }, beta], BRANDED_SUITE,
    );
    electronDir = buildApp({
      appdir: BRAND_PROJECT,
      destdir: BRAND_BUILD,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.beforeEach(async () => {
    electronApp = await launchApp(electronDir);
  });

  test.afterEach(async () => {
    if (electronApp) {
      await answerQuit(electronApp);
      await electronApp.close();
    }
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(BRAND_DIR)) {
      fs.rmSync(BRAND_DIR, { recursive: true });
    }
  });

  test("the launcher uses the suite's brand", async () => {
    const window = await electronApp.firstWindow();
    await window.waitForSelector('.app-card', { timeout: 10000 });
    expect(await bodyColours(window)).toEqual(SUITE_COLOURS);
  });

  test("each card uses its app's primary colour", async () => {
    const window = await electronApp.firstWindow();
    await window.waitForSelector('.app-card', { timeout: 10000 });
    const icons = await window.$$eval('.app-icon', (els) =>
      els.map((el) => getComputedStyle(el).backgroundColor));
    expect(icons).toEqual(['rgb(233, 69, 96)', 'rgb(55, 90, 127)']);
  });

  test('an app starts under the splash and preloader, in its own colours', async () => {
    const window = await electronApp.firstWindow();
    await window.waitForSelector('.app-card', { timeout: 10000 });
    await window.locator('.app-card').nth(0).click();
    await expectStartupScreens(window, ALPHA_COLOURS);

    await window.waitForURL(/^http:\/\/localhost:\d+/, { timeout: 120000 });
    await window.locator('#app-title').waitFor({ timeout: 120000 });
    await backToLauncher(electronApp, window);
    expect(await bodyColours(window)).toEqual(SUITE_COLOURS);
  });
});

test.describe('Multi-App Launcher - r-shiny shinylive', () => {
  // Shinylive conversion and webR startup can be slow
  test.setTimeout(180000);

  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-multi-shinylive');
  const PROJECT_DIR = path.join(TMP_DIR, 'project');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    test.skip(!shinyliveAvailable(), 'The shinylive R package is not installed');

    createMultiAppProject(PROJECT_DIR, BRANDED_APPS, BRANDED_SUITE);

    // The argument takes the place of the strategy in the project's file.
    electronDir = buildApp({
      appdir: PROJECT_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'shinylive',
    });
  });

  test.beforeEach(async () => {
    electronApp = await launchApp(electronDir);
  });

  test.afterEach(async () => {
    if (electronApp) {
      // The quit question tests answer Cancel, which would keep the app open.
      await answerQuit(electronApp);
      await electronApp.close();
    }
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  test('every app starts under the splash and preloader, in its own colours', async () => {
    const window = await electronApp.firstWindow();
    // The second app opens on a server that is already running.
    for (const [card, colours] of [[0, ALPHA_COLOURS], [1, SUITE_COLOURS]]) {
      await window.waitForSelector('.app-card', { timeout: 10000 });
      await window.locator('.app-card').nth(card).click();
      await expectStartupScreens(window.frameLocator('#shinyelectron-startup'), colours);

      await window.frameLocator('#root iframe').locator('#app-title').waitFor({ timeout: 120000 });
      await expect(window.locator('#shinyelectron-startup')).toHaveCount(0);
      if (card === 0) await backToLauncher(electronApp, window);
    }
  });

  quitQuestionTests({
    app: () => electronApp,
    exited: () => { electronApp = null; },
    // Every shinylive app of a suite has its own folder on one server.
    appUrl: /^http:\/\/127\.0\.0\.1:\d+\/app-(alpha|beta)\//,
    // Shinylive draws the app inside an iframe on the app's own address.
    appTitle: (window) => window.frameLocator('#root iframe').locator('#app-title'),
    sharedServer: true,
  });
});

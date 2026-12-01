// @ts-check
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp, createTestApp, createMultiAppProject, shinyliveAvailable } = require('./helpers');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// The R app every build here runs. The test sets E2E_PID_FILE to learn R's
// process id, and E2E_HOLD_START to keep R from ever starting the server.
const APP = `
  if (nzchar(Sys.getenv("E2E_PID_FILE"))) writeLines(as.character(Sys.getpid()), Sys.getenv("E2E_PID_FILE"))
  if (nzchar(Sys.getenv("E2E_HOLD_START"))) Sys.sleep(600)
  library(shiny)
  shinyApp(fluidPage(h1("ready", id = "ready")), function(input, output) {})
`;
const HOLD = { E2E_HOLD_START: '1' };

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const CPU = /^\d+\.\d %$/;
const MEMORY = /^(\d+ MB|\d+\.\d GB)$/;
// A memory cell's text in MB, or null while it holds no amount.
const megabytes = (text) => {
  const m = /^([\d.]+) (MB|GB)$/.exec(text || '');
  return m ? Number(m[1]) * (m[2] === 'GB' ? 1024 : 1) : null;
};

// Help > Resource Usage, as picked from the menu. Playwright cannot click a
// native menu, so the main process clicks the item.
const chooseResourceUsage = (electronApp) => electronApp.evaluate(({ Menu }) =>
  Menu.getApplicationMenu().getMenuItemById('resource-usage').click());

// Choose Resource Usage and wait for its window to show a first reading.
// The page starts with a Measuring... row, which a reading replaces.
async function openUsage(electronApp) {
  const opened = electronApp.waitForEvent('window');
  await chooseResourceUsage(electronApp);
  const page = await opened;
  await page.waitForURL(/\/usage\.html$/);
  await page.waitForSelector('[data-row="window"]');
  return page;
}

const row = (page, key) => page.locator(`[data-row="${key}"]`);

const windowCount = (electronApp) =>
  electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test.describe('Resource usage - r-shiny system', () => {
  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-usage');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    createTestApp(APP_DIR, APP);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  async function appWindow(app) {
    const window = await app.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 30000 });
    await window.waitForSelector('#ready', { timeout: 15000 });
    return window;
  }

  test('Help lists Resource Usage right after View Logs', async () => {
    electronApp = await launchApp(electronDir);
    await electronApp.firstWindow();

    const labels = await electronApp.evaluate(({ Menu }) =>
      Menu.getApplicationMenu().items.find((item) => item.label === 'Help')
        .submenu.items.map((item) => item.label));
    expect(labels).toContain('View Logs');
    expect(labels[labels.indexOf('View Logs') + 1]).toBe('Resource Usage');
  });

  test('the window shows the uptime and the R server with numbers', async () => {
    electronApp = await launchApp(electronDir);
    await appWindow(electronApp);
    const page = await openUsage(electronApp);

    await expect(page.locator('#uptime')).toHaveText(/^\d+ (s|min)$/);
    await expect(row(page, 'server').locator('.label')).toHaveText('R server');
    for (const key of ['window', 'server', 'total']) {
      await expect(row(page, key).locator('.cpu')).toHaveText(CPU, { timeout: 10000 });
      await expect(row(page, key).locator('.memory')).toHaveText(MEMORY);
    }

    // With all three rows the page still fits the window, which does not
    // resize, so nothing needs scrolling.
    const size = await page.evaluate(() => ({
      viewHeight: window.innerHeight,
      viewWidth: window.innerWidth,
      contentHeight: document.documentElement.scrollHeight,
      contentWidth: document.documentElement.scrollWidth,
      noteBottom: document.querySelector('.note').getBoundingClientRect().bottom,
    }));
    expect(size.contentHeight).toBeLessThanOrEqual(size.viewHeight);
    expect(size.contentWidth).toBeLessThanOrEqual(size.viewWidth);
    expect(size.noteBottom).toBeLessThanOrEqual(size.viewHeight);

    // The App window row leaves out this window's own page, which Electron's
    // own total of its processes includes. The row can be a refresh old, so
    // each try compares it with a fresh total; a row with no amount yet, or a
    // page process not among the metrics, is not an answer yet.
    await expect.poll(async () => {
      const shownMb = megabytes(await row(page, 'window').locator('.memory').textContent());
      const { usagePid, metrics } = await electronApp.evaluate(({ app, BrowserWindow }) => {
        const usageWindow = BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().endsWith('/usage.html'));
        return {
          usagePid: usageWindow ? usageWindow.webContents.getOSProcessId() : null,
          metrics: app.getAppMetrics().map((m) => ({ pid: m.pid, mb: m.memory.workingSetSize / 1024 })),
        };
      });
      const own = metrics.find((m) => m.pid === usagePid);
      if (shownMb === null || !own) return false;
      const totalMb = metrics.reduce((sum, m) => sum + m.mb, 0);
      return shownMb < totalMb - own.mb / 2;
    }, { timeout: 15000 }).toBe(true);

    // Text too large for the window, as with large system fonts, scrolls
    // to its last line instead of being cut off.
    await page.evaluate(() => { document.body.style.zoom = '2.5'; });
    expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
    await page.mouse.move(100, 100);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => page.evaluate(() =>
      document.querySelector('.note').getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });

  test('choosing it again brings the same window forward', async () => {
    electronApp = await launchApp(electronDir);
    await electronApp.firstWindow();
    await openUsage(electronApp);

    await chooseResourceUsage(electronApp);
    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(await windowCount(electronApp)).toBe(2);
    expect(electronApp.windows().filter((page) => page.url().endsWith('/usage.html'))).toHaveLength(1);
  });

  test('while R is starting the server row reads not running, with no Total', async () => {
    electronApp = await launchApp(electronDir, { env: HOLD });
    await electronApp.firstWindow();
    const page = await openUsage(electronApp);

    await expect(row(page, 'server').locator('.cpu')).toHaveText('not running');
    await expect(row(page, 'total')).toHaveCount(0);
  });

  test('closing the main window quits the app and stops R, even with Resource Usage open', async () => {
    const pidDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shinyelectron-e2e-usage-pid-'));
    try {
      const pidFile = path.join(pidDir, 'pid');
      const app = await launchApp(electronDir, { env: { ...HOLD, E2E_PID_FILE: pidFile } });
      electronApp = app;
      await app.firstWindow();
      // R writes its process id, then holds, so no server ever answers and
      // closing the window asks nothing.
      const readPid = () => {
        try {
          return Number(fs.readFileSync(pidFile, 'utf8').trim()) || null;
        } catch {
          return null;
        }
      };
      await expect.poll(readPid, { timeout: 30000 }).not.toBeNull();
      const rPid = readPid();
      await openUsage(app);

      const closed = app.waitForEvent('close', { timeout: 15000 });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .find((w) => !w.webContents.getURL().endsWith('/usage.html')).close());
      await closed;
      electronApp = null;

      await expect.poll(() => isRunning(rPid), { timeout: 10000 }).toBe(false);
    } finally {
      fs.rmSync(pidDir, { recursive: true, force: true });
    }
  });

  test('a crashed Resource Usage window closes and the app stays', async () => {
    electronApp = await launchApp(electronDir);
    const window = await appWindow(electronApp);
    await openUsage(electronApp);

    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().endsWith('/usage.html')).webContents.forcefullyCrashRenderer());
    await expect.poll(() => windowCount(electronApp), { timeout: 10000 }).toBe(1);

    // Had the main window taken the crash for its own, it would now be
    // loading its recovery screen.
    await window.waitForTimeout(1000);
    expect(window.url()).toMatch(/^http:\/\/localhost:/);
    await expect(window.locator('#ready')).toBeVisible();

    const again = await openUsage(electronApp);
    await expect(row(again, 'window').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });
    await expect(row(again, 'server').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });
  });

  test('closing Resource Usage leaves no helper process', async () => {
    test.skip(process.platform !== 'win32', 'Only Windows keeps a helper process running');
    // Each count starts PowerShell cold, which a slow runner can take
    // seconds to do.
    test.setTimeout(120000);
    electronApp = await launchApp(electronDir);
    await appWindow(electronApp);
    const page = await openUsage(electronApp);
    await expect(row(page, 'server').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });

    // On Windows Playwright starts Electron through a shell, so the app's
    // main process is asked for its own id.
    const mainPid = await electronApp.evaluate(() => process.pid);
    // The call blocks the worker, so it has a time limit of its own. A count
    // that fails or runs out of time is not an answer yet.
    const helpers = () => {
      try {
        return execFileSync('powershell.exe', ['-NoProfile', '-Command',
          `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${mainPid} AND Name='powershell.exe'" | Measure-Object).Count`],
        { encoding: 'utf8', timeout: 20000 }).trim();
      } catch {
        return null;
      }
    };
    await expect.poll(helpers, { timeout: 20000 }).toBe('1');

    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().endsWith('/usage.html')).close());
    await expect.poll(helpers, { timeout: 20000 }).toBe('0');
  });
});

test.describe('Resource usage - r-shiny shinylive', () => {
  // Shinylive conversion and webR startup can be slow
  test.setTimeout(180000);

  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-usage-shinylive');
  const APP_DIR = path.join(TMP_DIR, 'app');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    test.skip(!shinyliveAvailable(), 'The shinylive R package is not installed');

    createTestApp(APP_DIR, APP);

    electronDir = buildApp({
      appdir: APP_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'shinylive',
    });
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  test('a shinylive app shows the window row only', async () => {
    electronApp = await launchApp(electronDir);
    const window = await electronApp.firstWindow();
    await window.waitForURL(/localhost/, { timeout: 120000 });
    const page = await openUsage(electronApp);

    await expect(row(page, 'window').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });
    await expect(row(page, 'server')).toHaveCount(0);
    await expect(row(page, 'total')).toHaveCount(0);
  });
});

test.describe('Resource usage - suite', () => {
  const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-usage-suite');
  const PROJECT_DIR = path.join(TMP_DIR, 'project');
  const BUILD_DIR = path.join(TMP_DIR, 'build');

  /** @type {import('@playwright/test').ElectronApplication | null} */
  let electronApp = null;
  let electronDir;

  test.beforeAll(async () => {
    createMultiAppProject(PROJECT_DIR, [
      { id: 'app-alpha', name: 'Alpha App', code: APP },
      { id: 'app-beta', name: 'Beta App', code: APP },
    ]);

    electronDir = buildApp({
      appdir: PROJECT_DIR,
      destdir: BUILD_DIR,
      app_type: 'r-shiny',
      runtime_strategy: 'system',
    });
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
    electronApp = null;
  });

  test.afterAll(() => {
    if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true });
  });

  test('the launcher has no server row; the open app has one', async () => {
    electronApp = await launchApp(electronDir);
    // After Back to Launcher the shell still counts the app's server as
    // running, so closing the window asks whether to quit. Answer Quit, or
    // closing the app at the end of the test would wait on that question.
    await electronApp.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 0;
    });
    const window = await electronApp.firstWindow();
    await window.waitForSelector('.app-card', { timeout: 10000 });
    const page = await openUsage(electronApp);

    await expect(row(page, 'window').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });
    await expect(row(page, 'server')).toHaveCount(0);
    await expect(row(page, 'total')).toHaveCount(0);

    await window.locator('.app-card').first().click();
    await window.waitForURL(/localhost/, { timeout: 30000 });
    await window.waitForSelector('#ready', { timeout: 15000 });

    await expect(row(page, 'server').locator('.label')).toHaveText('R server');
    await expect(row(page, 'server').locator('.cpu')).toHaveText(CPU, { timeout: 10000 });

    // Apps > Back to Launcher, as picked from the menu.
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

    await expect(row(page, 'server')).toHaveCount(0, { timeout: 10000 });
    await expect(row(page, 'total')).toHaveCount(0);
    await expect(row(page, 'window').locator('.cpu')).toHaveText(CPU);
    await expect(row(page, 'window').locator('.memory')).toHaveText(MEMORY);
  });
});

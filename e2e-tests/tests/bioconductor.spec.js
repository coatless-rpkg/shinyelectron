// @ts-check
// Bioconductor packages are found with no configuration: none of these apps
// has a _shinyelectron.yml. The sequence tool (Biostrings) is built under
// each strategy that installs R packages on this computer, and the
// expression explorer, which needs an experiment-data package that
// Bioconductor offers as source only (airway), under bundled. The
// interactive heatmap (InteractiveComplexHeatmap, itself a Shiny toolkit)
// and an app whose only package is a CRAN package that needs Bioconductor
// (WGCNA) are each built under system.
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp } = require('./helpers');
const path = require('path');
const fs = require('fs');
const os = require('os');

const MINUTE = 60 * 1000;
// Time limits, in minutes. Each group gives its build, in its beforeAll
// hook, `build` minutes: a bundled build installs the packages, and their
// dependencies, into the bundled library. It gives its app's first start
// `firstLaunch` minutes: under auto-download and system, that start installs
// the packages. The test that opens the app has TEST_EXTRA minutes more, for
// the page to show its result and the app to close.
// test.describe.configure() sets the timeout of each test in a group, not
// of its hooks: a beforeAll hook has the project's timeout of one minute,
// so the hook that builds the app sets its own, HOOK_EXTRA minutes more than
// the build's.
// The groups' limits add up to 217 minutes; the Bioconductor job's
// timeout-minutes in .github/workflows/e2e.yaml leaves room for them all and
// for its setup, so a step that runs too long stops at its own limit.
const TEST_EXTRA = 3;
const HOOK_EXTRA = 1;

const DEMO_DIR = path.resolve(__dirname, '..', '..', 'inst', 'demos', 'demo-bioc');
const APPS_DIR = path.resolve(__dirname, '..', 'apps');
const TMP_DIR = path.join(os.tmpdir(), 'shinyelectron-e2e-bioc');

// Each group removes its own build as it ends; this removes the folder that
// held them.
test.afterAll(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true, maxRetries: 5 });
  } catch { /* best-effort: the folder is in the temp directory */ }
});

/**
 * Wait for the window to leave the startup page for the Shiny app. Fails as
 * soon as the startup page shows an error, with its message and details,
 * instead of waiting out the whole time.
 * @param {import('@playwright/test').Page} window - The app window.
 * @param {number} timeout - Milliseconds to wait.
 */
async function waitForShinyApp(window, timeout) {
  const loaded = window.waitForURL(/localhost/, { timeout });
  const failed = window.waitForSelector('#state-error.active', { timeout })
    .then(async () => {
      const text = async (selector) => ((await window.textContent(selector)) || '').trim();
      const details = (await text('#error-logs')).slice(-3000);
      throw new Error(
        `The app showed an error: ${await text('#error-title')}\n` +
        `${await text('#error-message')}\n${details}`
      );
    });
  // Whichever loses keeps waiting until the page changes or closes.
  loaded.catch(() => {});
  failed.catch(() => {});
  await Promise.race([loaded, failed]);
}

/**
 * The dependency file a build writes into the app.
 * @param {string} electronDir - Path to the electron-app directory.
 * @returns {any} The parsed file.
 */
function readDependencyFile(electronDir) {
  const file = path.join(electronDir, 'src', 'app', 'dependencies.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// The sequence tool under bundled, auto-download and system. auto-download
// and system install the packages when the app first opens: auto-download
// into the library of the R it downloads, system into the first R library
// it finds. The system launch gets an empty R library of its own
// (R_LIBS_USER): the app installs what that R does not hold in its own
// library, Biostrings included, from Bioconductor, and installs nothing
// into the user library of the computer running the tests.
// The bundled build gets more than the 30 minutes a bundled build gives its
// package installs, so a slow install stops with the build's own message.
const strategies = [
  { strategy: 'bundled', build: 35, firstLaunch: 10, ownLibrary: false },
  { strategy: 'auto-download', build: 10, firstLaunch: 15, ownLibrary: false },
  { strategy: 'system', build: 10, firstLaunch: 15, ownLibrary: true },
];

for (const { strategy, build, firstLaunch, ownLibrary } of strategies) {
  test.describe(`Bioconductor sequence tool - ${strategy}`, () => {
    test.describe.configure({ timeout: (firstLaunch + TEST_EXTRA) * MINUTE });

    const buildDir = path.join(TMP_DIR, `demo-bioc-${strategy}`);
    const libraryDir = path.join(TMP_DIR, `demo-bioc-${strategy}-library`);

    /** @type {import('@playwright/test').ElectronApplication | undefined} */
    let electronApp;
    /** @type {string} */
    let electronDir;

    test.beforeAll(() => {
      test.setTimeout((build + HOOK_EXTRA) * MINUTE);
      electronDir = buildApp({
        appdir: DEMO_DIR,
        destdir: buildDir,
        app_type: 'r-shiny',
        runtime_strategy: strategy,
        timeout: build * MINUTE,
      });
    });

    test.afterEach(async () => {
      if (electronApp) await electronApp.close();
      electronApp = undefined;
    });

    test.afterAll(() => {
      for (const dir of [buildDir, libraryDir]) {
        try {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
        } catch { /* best-effort: the folder is in the temp directory */ }
      }
    });

    test('the build records where Biostrings comes from', async () => {
      // It only reads the build.
      test.setTimeout(MINUTE);
      if (strategy === 'bundled') {
        // Installed into the app's own library at build time.
        const installed = path.join(electronDir, 'runtime', 'R', 'library', 'Biostrings');
        expect(fs.existsSync(installed)).toBe(true);
        return;
      }
      const deps = readDependencyFile(electronDir);
      expect(deps.packages).toContain('Biostrings');
      if (strategy === 'auto-download') {
        // The app's R version is fixed, so its Bioconductor release is too.
        expect(deps.repos.some((url) => /bioconductor\.org\/packages\/\d+\.\d+\/bioc/.test(url)))
          .toBe(true);
      } else {
        // Each user's R picks its own release when the app first opens.
        expect(deps.bioconductor.per_user).toBe(true);
      }
    });

    test('the window shows the reverse complement and the translation', async () => {
      let env;
      if (ownLibrary) {
        fs.mkdirSync(libraryDir, { recursive: true });
        env = { R_LIBS_USER: libraryDir };
      }
      electronApp = await launchApp(electronDir, { env });
      const window = await electronApp.firstWindow();
      await waitForShinyApp(window, firstLaunch * MINUTE);

      await expect(window.locator('#revcomp'))
        .toHaveText('TCAGCGGCCCATTACAATGGCCAT', { timeout: 2 * MINUTE });
      await expect(window.locator('#protein')).toHaveText('MAIVMGR*');
    });
  });
}

// The other apps, each under one strategy. The expression explorer needs an
// experiment-data package and is built under bundled; it fits DESeq2 before
// its server starts. The interactive heatmap and the WGCNA app are built
// under system, which opened each of them faster on a Mac than
// auto-download did. Like the sequence tool's system launch, each system
// launch gets an empty R library of its own. The WGCNA app names no
// Bioconductor package, so its build has to find that WGCNA needs some.
const apps = [
  {
    title: 'Bioconductor expression explorer - bundled',
    dir: 'bioc-expression',
    strategy: 'bundled',
    // More than the 30 minutes a bundled build gives its package installs,
    // so a slow install stops with the build's own message.
    build: 35,
    firstLaunch: 10,
    shows: 'the gene with the smallest adjusted p-value',
    check: async (window) => {
      await expect(window.locator('#top-gene')).toHaveText(/^ENSG/, { timeout: 2 * MINUTE });
    },
  },
  {
    title: 'Bioconductor interactive heatmap - system',
    dir: 'bioc-heatmap',
    strategy: 'system',
    build: 10,
    firstLaunch: 15,
    needs: 'InteractiveComplexHeatmap',
    shows: 'the heatmap',
    check: async (window) => {
      // The app says "ready" once the heatmap image has arrived.
      await expect(window.locator('#heatmap-ready')).toHaveText('ready', { timeout: 2 * MINUTE });
    },
  },
  {
    title: 'CRAN package that needs Bioconductor - system',
    dir: 'bioc-cran-needs-bioc',
    strategy: 'system',
    build: 10,
    firstLaunch: 15,
    needs: 'WGCNA',
    shows: 'the correlation that WGCNA computed',
    check: async (window) => {
      await expect(window.locator('#cor-value')).toHaveText('0.887', { timeout: 2 * MINUTE });
    },
  },
];

for (const { title, dir, strategy, build, firstLaunch, needs, shows, check } of apps) {
  test.describe(title, () => {
    test.describe.configure({ timeout: (firstLaunch + TEST_EXTRA) * MINUTE });

    const buildDir = path.join(TMP_DIR, `${dir}-${strategy}`);
    const libraryDir = path.join(TMP_DIR, `${dir}-${strategy}-library`);

    /** @type {import('@playwright/test').ElectronApplication | undefined} */
    let electronApp;
    /** @type {string} */
    let electronDir;

    test.beforeAll(() => {
      test.setTimeout((build + HOOK_EXTRA) * MINUTE);
      electronDir = buildApp({
        appdir: path.join(APPS_DIR, dir),
        destdir: buildDir,
        app_type: 'r-shiny',
        runtime_strategy: strategy,
        timeout: build * MINUTE,
      });
    });

    test.afterEach(async () => {
      if (electronApp) await electronApp.close();
      electronApp = undefined;
    });

    test.afterAll(() => {
      for (const folder of [buildDir, libraryDir]) {
        try {
          fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
        } catch { /* best-effort: the folder is in the temp directory */ }
      }
    });

    test(`the window shows ${shows}`, async () => {
      let env;
      if (strategy === 'system') {
        // The build asks each user's R for its Bioconductor release.
        const deps = readDependencyFile(electronDir);
        expect(deps.packages).toContain(needs);
        expect(deps.bioconductor.per_user).toBe(true);
        fs.mkdirSync(libraryDir, { recursive: true });
        env = { R_LIBS_USER: libraryDir };
      }
      electronApp = await launchApp(electronDir, { env });
      const window = await electronApp.firstWindow();
      await waitForShinyApp(window, firstLaunch * MINUTE);
      await check(window);
    });
  });
}

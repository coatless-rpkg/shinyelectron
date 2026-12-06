// @ts-check
// Bioconductor packages are found with no configuration: none of these apps
// has a _shinyelectron.yml. The sequence tool (Biostrings) is built under
// each strategy that installs R packages on this computer, and the
// expression explorer, which needs an experiment-data package that
// Bioconductor offers as source only (airway), under bundled.
const { test, expect } = require('@playwright/test');
const { buildApp, launchApp } = require('./helpers');
const path = require('path');
const fs = require('fs');
const os = require('os');

const MINUTE = 60 * 1000;
// A build installs the Bioconductor packages, and their dependencies, into
// the bundled library.
const BUILD_TIMEOUT = 2400000;
// For each test, and for each build: a beforeAll hook has a timeout of its
// own, which test.describe.configure() does not set.
const DESCRIBE_TIMEOUT = 45 * MINUTE;

const DEMO_DIR = path.resolve(__dirname, '..', '..', 'inst', 'demos', 'demo-bioc');
const EXPRESSION_DIR = path.resolve(__dirname, '..', 'apps', 'bioc-expression');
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
const strategies = [
  { strategy: 'bundled', firstLaunch: 10 * MINUTE, ownLibrary: false },
  { strategy: 'auto-download', firstLaunch: 30 * MINUTE, ownLibrary: false },
  { strategy: 'system', firstLaunch: 30 * MINUTE, ownLibrary: true },
];

for (const { strategy, firstLaunch, ownLibrary } of strategies) {
  test.describe(`Bioconductor sequence tool - ${strategy}`, () => {
    test.describe.configure({ timeout: DESCRIBE_TIMEOUT });

    const buildDir = path.join(TMP_DIR, `demo-bioc-${strategy}`);
    const libraryDir = path.join(TMP_DIR, `demo-bioc-${strategy}-library`);

    /** @type {import('@playwright/test').ElectronApplication | undefined} */
    let electronApp;
    /** @type {string} */
    let electronDir;

    test.beforeAll(() => {
      test.setTimeout(DESCRIBE_TIMEOUT);
      electronDir = buildApp({
        appdir: DEMO_DIR,
        destdir: buildDir,
        app_type: 'r-shiny',
        runtime_strategy: strategy,
        timeout: BUILD_TIMEOUT,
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
      await waitForShinyApp(window, firstLaunch);

      await expect(window.locator('#revcomp'))
        .toHaveText('TCAGCGGCCCATTACAATGGCCAT', { timeout: 2 * MINUTE });
      await expect(window.locator('#protein')).toHaveText('MAIVMGR*');
    });
  });
}

// An app that needs an experiment-data package, under bundled.
test.describe('Bioconductor expression explorer - bundled', () => {
  test.describe.configure({ timeout: DESCRIBE_TIMEOUT });

  const buildDir = path.join(TMP_DIR, 'bioc-expression-bundled');

  /** @type {import('@playwright/test').ElectronApplication | undefined} */
  let electronApp;
  /** @type {string} */
  let electronDir;

  test.beforeAll(() => {
    test.setTimeout(DESCRIBE_TIMEOUT);
    electronDir = buildApp({
      appdir: EXPRESSION_DIR,
      destdir: buildDir,
      app_type: 'r-shiny',
      runtime_strategy: 'bundled',
      timeout: BUILD_TIMEOUT,
    });
  });

  test.afterEach(async () => {
    if (electronApp) await electronApp.close();
    electronApp = undefined;
  });

  test.afterAll(() => {
    try {
      fs.rmSync(buildDir, { recursive: true, force: true, maxRetries: 5 });
    } catch { /* best-effort: the folder is in the temp directory */ }
  });

  test('the window shows the gene with the smallest adjusted p-value', async () => {
    electronApp = await launchApp(electronDir);
    const window = await electronApp.firstWindow();
    // The app fits DESeq2 before its server starts.
    await waitForShinyApp(window, 10 * MINUTE);

    await expect(window.locator('#top-gene')).toHaveText(/^ENSG/, { timeout: 2 * MINUTE });
  });
});

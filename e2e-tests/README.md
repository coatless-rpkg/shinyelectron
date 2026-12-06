# shinyelectron End-to-End Tests

Playwright-based end-to-end tests for the shinyelectron Electron app, covering all app types and runtime strategies.

## Prerequisites

- Node.js >= 18
- R >= 4.5.0 with the shinyelectron package (loaded via `devtools::load_all()`)
- Strategy-specific requirements (see table below)

## Setup

```bash
cd e2e-tests
npm install
```

## Running Tests

```bash
# Run ALL tests (all app types + strategies -- takes 30+ min)
npm test

# Run only fast tests (r-shiny system, ~2 min)
npm run test:fast

# Individual test suites
npm run test:single         # r-shiny system: single app
npm run test:multi          # r-shiny system: multi-app launcher
npm run test:error          # r-shiny system: crash/error recovery
npm run test:timeout        # r-shiny system: error screen after a startup timeout
npm run test:updates        # r-shiny system: update check against a local feed
npm run test:r-shinylive    # r-shinylive: WebR in browser
npm run test:py-shinylive   # py-shinylive: Pyodide in browser
npm run test:py-system      # py-shiny system: native Python
npm run test:r-bundled      # r-shiny bundled: embedded portable R
npm run test:r-autodownload # r-shiny auto-download: first-launch download
npm run test:r-container    # r-shiny container: Docker/Podman
npm run test:bioconductor   # Bioconductor apps: bundled, auto-download and system
```

## Coverage Matrix

| Test File | App Type | Strategy | Prerequisites | Time |
|-----------|----------|----------|---------------|------|
| `single-app.spec.js` | r-shiny | system | R + shiny | ~1 min |
| `multi-app-launcher.spec.js` | r-shiny | system | R + shiny | ~1 min |
| `error-recovery.spec.js` | r-shiny | system | R | ~5 min |
| `startup-timeout.spec.js` | r-shiny | system | R + shiny | ~2 min |
| `update-check.spec.js` | r-shiny | system | R + shiny | ~2 min |
| `r-shinylive.spec.js` | r-shinylive | shinylive | R + shinylive pkg | ~3 min |
| `py-shinylive.spec.js` | py-shinylive | shinylive | Python + shinylive | ~3 min |
| `py-shiny-system.spec.js` | py-shiny | system | Python + shiny | ~2 min |
| `r-shiny-bundled.spec.js` | r-shiny | bundled | R (downloads portable R) | ~10 min |
| `r-shiny-auto-download.spec.js` | r-shiny | auto-download | R + network | ~5 min |
| `r-shiny-container.spec.js` | r-shiny | container | R + Docker | ~10 min |
| `bioconductor.spec.js` | r-shiny | bundled, auto-download, system | R + network | ~30 min |

## How It Works

1. `beforeAll` calls `buildApp()` which runs `shinyelectron::export()` via `Rscript` to build a real Electron app in a temp directory
2. `beforeEach` launches the built app with Playwright's Electron support, with a temporary user data folder (`--user-data-dir`) in place of the app's folder in `~/Library/Application Support`, `%APPDATA%` or `~/.config`
3. Tests interact with the app windows (click buttons, fill inputs, check text)
4. Closing the app removes its user data folder, and `afterAll` cleans up temp directories

## Test Helpers

| Function | Description |
|----------|-------------|
| `buildApp({ appdir, destdir, app_type, runtime_strategy, timeout })` | Build an Electron app from a Shiny app directory, within `timeout` milliseconds (default ten minutes) |
| `launchApp(electronDir)` | Launch the built Electron app with Playwright in a temporary user data folder, removed when the app closes |
| `createTestApp(dir, rCode)` | Create a temp R Shiny app with given code |
| `createPythonTestApp(dir, pyCode)` | Create a temp Python Shiny app with given code |
| `createMultiAppProject(dir, apps)` | Create a multi-app project with YAML config |

## Test apps

`apps/` holds Bioconductor apps with no `_shinyelectron.yml`, which show that a build finds Bioconductor packages with no configuration: `bioc-expression` (DESeq2 with the `airway` experiment data), `bioc-heatmap` (InteractiveComplexHeatmap) and `bioc-cran-needs-bioc` (WGCNA, a CRAN package that imports the Bioconductor packages impute and preprocessCore).

`bioconductor.spec.js` builds and opens two apps: the `inst/demos/demo-bioc` sequence tool under `bundled`, `auto-download` and `system`, and `bioc-expression` under `bundled`. In CI it runs in a job of its own on Windows. No spec opens `bioc-heatmap` or `bioc-cran-needs-bioc`; they are checked only with `app_check()`, run by hand from the package root, for example `Rscript -e 'devtools::load_all(); app_check("e2e-tests/apps/bioc-heatmap", runtime_strategy = "bundled")'`.

## Update rehearsal

`update-rehearsal/` holds the scripts of the `update-rehearsal` workflow, which follows "Rehearse an update locally" in `vignettes/auto-updates.qmd` on Windows and Linux. `build.R` exports 1.0.0 and 1.1.0 with the guide's calls; the job installs 1.0.0, serves 1.1.0 with the guide's `npx` command, and chooses Help > About > Check for Updates, Download and Restart in the installed app, then checks that 1.1.0 replaced 1.0.0 and runs. The packaged app cannot be driven by Playwright, so `windows.ps1` uses UI Automation and `linux.sh` uses `xdotool` on a virtual screen, one stage per call in the order the workflow lists them. They install the app and change system settings, so they belong on a CI runner.

## Usage helper under Windows Defender

`defender/` holds the scripts of the `Usage helper under Windows Defender` job in `.github/workflows/e2e.yaml`. `protection.ps1` turns Microsoft Defender's protection and its script and process attack surface reduction rules on, `canary.ps1` proves the scanning is live with the AMSI test string, `usage-helper.js` runs the Resource Usage helper as the app starts it, and `records.ps1` fails the job if Defender or PowerShell recorded anything against the helper or the `resource-usage` spec. Like the rehearsal, they belong on a CI runner.

## Notes

- The `beforeAll` build step downloads dependencies and can take minutes per test file
- Bundled and auto-download tests download ~200MB portable R on first run
- Container tests require Docker Desktop running
- Shinylive tests require the `shinylive` R/Python package
- Tests use extended timeouts (up to 10 min) for slow strategies
- Each test in a file gets a fresh Electron launch but shares the same build

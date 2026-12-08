# Getting Started with shinyelectron

Turn a Shiny app into a desktop application. R or Python, macOS,
Windows, or Linux. Your users double-click an `.app`, `.exe`, or
AppImage. No server, no browser tab, no deployment.

![Flow diagram showing three steps: Shiny App containing app.R or app.py
passes through shinyelectron (convert and package via electron-builder)
to produce a Desktop App distributed as .app, .exe, or
AppImage.](../reference/figures/pipeline-overview.svg)![Flow diagram
showing three steps: Shiny App containing app.R or app.py passes through
shinyelectron (convert and package via electron-builder) to produce a
Desktop App distributed as .app, .exe, or
AppImage.](../reference/figures/pipeline-overview-dark.svg)

The shinyelectron export pipeline: a Shiny app (R or Python) is
converted and packaged into a standalone desktop application.

## Install the package

Install the released version from CRAN.

``` r

install.packages("shinyelectron")
```

Or install the development version from GitHub.

``` r

# install.packages("pak")
pak::pak("coatless-rpkg/shinyelectron")
```

## Run a pre-flight check

Diagnose before you build. It saves hours later.

``` r

library(shinyelectron)
sitrep_shinyelectron()
```

[`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md)
verifies Node.js (\>= 22.12.0), npm, required R packages, Python, and
platform build tools. If Node.js is missing, install it locally without
admin rights.

``` r

install_nodejs()
```

## Build a demo end to end

Build a bundled example before touching your own app. It confirms the
toolchain works.

``` r

# List available demos
available_examples()

# Export the R single-app demo to your Desktop
export(
  appdir = example_app("r"),
  destdir = "~/Desktop/my-first-app",
  run_after = TRUE
)
```

One call converts the demo to shinylive, wraps it in Electron, builds a
distributable, and launches it. Roughly a minute on a small app.

## Try a prebuilt demo

Prefer to see the result before building your own? Grab a prebuilt demo.
These are `shinylive` builds, so they need no R, Python, or internet:
download the installer for your platform, run it, and launch the app (on
Linux the download is a portable AppImage you can run directly). The
[Download Prebuilt Demos
guide](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/download-demos.html)
has a build of every demo for every runtime strategy and platform, or
you can browse the [releases
page](https://github.com/coatless-rpkg/shinyelectron/releases/latest).

## Export your Shiny app

### Shinylive: runs in the browser

The default runtime strategy compiles your app to WebAssembly. R uses
WebR. Python uses Pyodide. Either way, the app runs in the browser, and
the browser runs inside Electron. The user installs nothing.

Use this strategy whenever your dependencies allow it. shinyelectron
detects the app language from the files in `appdir`, so you usually only
need to point at the directory.

``` r

# R (language autodetected from app.R, shinylive is the default strategy)
export(
  appdir = "path/to/my-app",       # directory containing app.R
  destdir = "my-electron-app",
  app_name = "My App"
)

# Python (language autodetected from app.py)
export(
  appdir = "path/to/my-py-app",    # directory containing app.py
  destdir = "my-py-electron-app",
  app_name = "My App"
)
```

### Native: runs a real R or Python process

Some packages do not compile to WebAssembly. For those, run a real R or
Python process behind the Electron window by picking a non-shinylive
`runtime_strategy`.

``` r

# R Shiny with auto-download (downloads R on first launch)
export(
  appdir = "path/to/my-app",
  destdir = "my-native-app",
  runtime_strategy = "auto-download"
)

# Python Shiny with a bundled runtime (includes Python inside the app)
export(
  appdir = "path/to/my-py-app",
  destdir = "my-bundled-py-app",
  runtime_strategy = "bundled"
)
```

![Architecture diagram comparing three modes. Shinylive: Electron window
contains a Chromium browser running WebR or Pyodide with the app
compiled to WebAssembly. Native: Electron window loads localhost, a
child R or Python process runs the Shiny server, runtime sourced from
bundled, auto-download, or system install. Container: Electron window
loads localhost, a Docker or Podman container runs the app with full
isolation and all system
dependencies.](../reference/figures/app-types.svg)![Architecture diagram
comparing three modes. Shinylive: Electron window contains a Chromium
browser running WebR or Pyodide with the app compiled to WebAssembly.
Native: Electron window loads localhost, a child R or Python process
runs the Shiny server, runtime sourced from bundled, auto-download, or
system install. Container: Electron window loads localhost, a Docker or
Podman container runs the app with full isolation and all system
dependencies.](../reference/figures/app-types-dark.svg)

Three execution modes: Shinylive runs entirely in-browser, Native starts
a real R or Python process, and Container runs inside Docker or Podman.

## Choose an app type and runtime strategy

Two dials drive every shinyelectron build: the app language (`app_type`)
and how the runtime reaches the user (`runtime_strategy`). shinyelectron
autodetects `app_type` from the files in `appdir`, so you usually set
only the strategy.

| App Type   | Entry File | Best For          |
|------------|------------|-------------------|
| `r-shiny`  | `app.R`    | R Shiny apps      |
| `py-shiny` | `app.py`   | Python Shiny apps |

`runtime_strategy` decides how your code actually runs. All five
strategies work with both `r-shiny` and `py-shiny`.

| Strategy | Behavior | App Size | First Launch | Best For |
|----|----|----|----|----|
| `shinylive` | Compiles app to WebAssembly, runs in-browser | Medium | Instant, offline | Simple apps whose deps run in WebR or Pyodide (default) |
| `auto-download` | Downloads R/Python on first launch | Small | Needs internet | Public distribution, smaller download |
| `bundled` | Bundles R/Python inside the app | Large (~200MB+) | Instant, offline | Public distribution, offline first run |
| `system` | Uses R/Python already installed | Smallest | Requires pre-install | Internal tools for users who already have R or Python |
| `container` | Runs inside Docker/Podman | Small | Needs Docker | Complex system dependencies, reproducibility |

See [Runtime
Strategies](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/runtime-strategies.md)
for when to pick each.

## What export produces

[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
writes two siblings into `destdir`: the prepared app and the Electron
project that wraps it. The app is then copied into
`electron-app/src/app/`, which is the path Electron actually loads at
runtime.

    my-electron-app/
    ├── shinylive-app/          # shinylive strategy: WebAssembly bundle
    │   (or shiny-app/)         # other strategies: app source plus a manifest
    └── electron-app/
        ├── src/app/            # Copy of the sibling above (what Electron loads)
        ├── main.js             # Electron entry point
        ├── renderer.html
        ├── package.json
        ├── node_modules/
        └── dist/               # Ready-to-distribute binaries
            ├── my-app-1.0.0-arm64.dmg          # macOS disk image
            ├── mac-arm64/
            │   └── My App.app
            ├── my-app-Setup-1.0.0-x64.exe      # Windows installer
            └── my-app-1.0.0-x86_64.AppImage    # Linux app

Give your users the installer in `dist/`. The rest is build scaffolding,
though the sibling app directory is useful when you want to inspect
exactly what Electron is serving. Installer names use the app’s slug
(`my-app`, derived from `"My App"`), its version, and the architecture;
the installed app shows the display name.

## Build for several platforms in one call

Pass vectors to `platform` and `arch` to produce several targets in one
call.

``` r

export(
  appdir = "my-app",
  destdir = "my-electron-app",
  platform = c("mac", "win", "linux"),
  arch = c("x64", "arm64"),
  overwrite = TRUE
)
```

Not every combination is portable. Two rules to keep in mind:

- **macOS apps build only on macOS.** Apple’s signing and `.app`
  packaging run through native tools, so
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  stops when asked for a `mac` target on Windows or Linux. Windows and
  Linux installers are not reliably cross-compiled from a macOS host;
  each platform’s installer is most reliably produced by building on
  that platform’s own OS.
- **The `bundled` and `auto-download` strategies need a per-platform
  build.** Both embed a single platform-specific runtime (or a manifest
  pointing to one) at export time and abort when more than one platform
  or architecture is requested. Build each target separately, or use
  `system`, `container`, or `shinylive` for multi-platform builds from a
  single host.

In practice, if you want a single workstation to emit installers for
every OS, reach for `system`, `container`, or `shinylive`. If you want
`bundled` everywhere, hand the job to CI (see the [GitHub
Actions](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/github-actions.md)
article).

## Give the app a custom icon

Point `icon` at a single file. A PNG of 1024×1024 pixels or larger works
for every platform: electron-builder converts it to `.icns` for macOS
and `.ico` for Windows. An `.icns` file works everywhere too. An `.ico`
file serves only Windows; the other platforms then show the default
Electron icon.

``` r

export(
  appdir = "my-app",
  destdir = "my-electron-app",
  icon = "icon.png"
)
```

## Capture build settings in a config file

Once your build options are settled, move them out of the function call
and into `_shinyelectron.yml` alongside your app.

``` r

init_config("my-app")
```

``` yaml
app:
  name: "My Dashboard"
  slug: "my-dashboard"
  version: "1.0.0"

build:
  type: "r-shiny"
  runtime_strategy: "shinylive"
```

[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
picks it up automatically.

``` r

export(appdir = "my-app", destdir = "output")
```

Without `platforms` and `architectures` in the file,
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
builds for the machine it runs on. List them to build several targets in
one call. The rules above still apply, so this example needs a Mac:

``` yaml
build:
  platforms: [mac, win]
  architectures: [x64, arm64]
```

Leave out `architectures` and every platform is built for the
architecture of the machine you are on. On an Apple Silicon Mac, that
means Windows installers for arm64, which most Windows PCs cannot run.
The `platform` and `arch` arguments override these lists, each its own,
so adding `platform = "win"` to the call builds only the Windows
installers, still for both architectures.

See the [Configuration
Guide](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.md)
for every option.

## Where to go next

- [Configuration
  Guide](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.md):
  every `_shinyelectron.yml` option
- [Runtime
  Strategies](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/runtime-strategies.md):
  bundled, system, auto-download, container
- [Multi-App
  Suites](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/multi-app-suites.md):
  bundle several apps in one shell
- [Code
  Signing](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/code-signing.md):
  sign for macOS GateKeeper and Windows SmartScreen
- [Troubleshooting](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting.md):
  common issues and fixes

## Function cheat sheet

| Function | Purpose |
|----|----|
| [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md) | Convert and build Shiny app to Electron |
| [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md) | Pre-flight validation of an app or suite without building |
| [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md) | Interactive config generator |
| [`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md) | Full system diagnostics |
| [`install_nodejs()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/install_nodejs.md) | Install Node.js locally |
| [`available_examples()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/available_examples.md) | List bundled demo apps |
| [`example_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/example_app.md) | Get path to a demo app |
| [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md) | Launch a built Electron app |
| [`cache_clear()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_clear.md) | Clear cached runtimes and assets |

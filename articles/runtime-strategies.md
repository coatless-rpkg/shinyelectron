# Runtime Strategies

The runtime strategy decides how your Shiny app actually runs inside the
Electron shell. Five options, five tradeoffs. The right one depends on
your audience, your package dependencies, and whether you can assume
internet access on first launch.

All five strategies work with both `r-shiny` and `py-shiny`. `shinylive`
is the default when you do not set one explicitly.

Set the strategy either as the `runtime_strategy` argument to
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
or as `build.runtime_strategy` in `_shinyelectron.yml`. Function
arguments override the config file, so passing
`runtime_strategy = "bundled"` wins even if the config says something
else.

In a multi-app suite, each app may set its own `runtime_strategy`,
subject to one rule: each language uses a single native strategy across
the suite. See the [Multi-App
Suites](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/multi-app-suites.md)
guide.

## Picking a strategy

The matrix below lays out what each strategy includes in the exported
bundle, what happens on first launch, and how the pieces fit together
once the app is running. Start here if you want the shape of each option
at a glance.

![Five-row matrix comparing the shinylive, bundled, auto-download,
system, and container runtime strategies across three columns: what the
exported package includes, what happens on first launch, and the running
architecture. Shinylive includes an Electron plus WASM bundle, opens
offline, and runs the app in the browser. Bundled includes Electron plus
a portable R or Python runtime, opens offline, and starts the bundled
runtime. Auto-download includes Electron plus a small downloader,
fetches and caches the runtime on first launch, and then starts the
cached runtime. System includes Electron only, finds Rscript or python3
on PATH at first launch, and starts the system runtime. Container
includes Electron plus container config, pulls the configured image or
builds the app's own and starts a container on first launch, and then
talks to the containerized app over
localhost.](../reference/figures/strategy-comparison.svg)![Five-row
matrix comparing the shinylive, bundled, auto-download, system, and
container runtime strategies across three columns: what the exported
package includes, what happens on first launch, and the running
architecture. Shinylive includes an Electron plus WASM bundle, opens
offline, and runs the app in the browser. Bundled includes Electron plus
a portable R or Python runtime, opens offline, and starts the bundled
runtime. Auto-download includes Electron plus a small downloader,
fetches and caches the runtime on first launch, and then starts the
cached runtime. System includes Electron only, finds Rscript or python3
on PATH at first launch, and starts the system runtime. Container
includes Electron plus container config, pulls the configured image or
builds the app's own and starts a container on first launch, and then
talks to the containerized app over
localhost.](../reference/figures/strategy-comparison-dark.svg)

The five runtime strategies side by side: what each one includes in the
exported bundle, what happens on first launch, and how the pieces fit
together at steady state.

If you want to be walked through the choice one question at a time
(packages, audience, system dependencies, internet access), follow the
decision tree below. Each branch ends at the strategy that fits.

![Flowchart with branching decisions. Top node asks if packages run in
WebR or Pyodide; yes leads to Shinylive. No leads to whether the user
has R or Python installed; yes leads to the system strategy. No leads to
whether the app has complex system dependencies; yes leads to container.
No leads to whether the user has internet on first launch; yes leads to
auto-download, no leads to
bundled.](../reference/figures/runtime-decision.svg)![Flowchart with
branching decisions. Top node asks if packages run in WebR or Pyodide;
yes leads to Shinylive. No leads to whether the user has R or Python
installed; yes leads to the system strategy. No leads to whether the app
has complex system dependencies; yes leads to container. No leads to
whether the user has internet on first launch; yes leads to
auto-download, no leads to
bundled.](../reference/figures/runtime-decision-dark.svg)

Decision tree for picking a shinyelectron runtime strategy. Start by
asking whether your packages compile to WebAssembly; if not, walk
through audience, system dependencies, and internet access to reach a
strategy.

Once you have narrowed it down, the table below compares the five
strategies on the dimensions that usually drive the final call: how
large the app is, what the first launch costs, and what the end user
needs on their machine.

|  | Shinylive | System | Bundled | Auto-download | Container |
|----|----|----|----|----|----|
| **App size** | 50 to 100 MB | ~5 MB | 150 to 300 MB | ~5 MB | ~5 MB |
| **First launch** | Fast | Fast | Fast | Slow (downloads runtime) | Medium (pulls or builds image) |
| **Offline support** | Full | Full | Full | First launch needs internet | First launch needs internet |
| **User requirements** | None | R or Python installed | None | Internet on first run | Docker or Podman |
| **Dependency isolation** | WebR/Pyodide sandbox | None | Full | Full | Full |
| **Package compatibility** | Limited (WebR/Pyodide) | Complete | Complete | Complete | Complete |
| **Linux support** | Yes | Yes | R: No; Python: Yes | R: No; Python: Yes | Yes |

## Shinylive strategy

Shinylive compiles your app to WebAssembly and runs it entirely in the
browser. WebR handles R. Pyodide handles Python. Either way, no
server-side process ever starts: the browser runs inside Electron and
the whole thing runs without a real R or Python runtime.

![Three-column diagram for the shinylive strategy. Includes column shows
the Electron shell containing a WebAssembly bundle (WebR or Pyodide) and
static app assets. First launch column shows a green check badge labeled
opens instantly, with notes that there is no download and no process to
start. Running column shows the Electron window running Chromium with
WebR or Pyodide executing the app client-side and no R or Python process
behind it.](../reference/figures/strategy-shinylive.svg)![Three-column
diagram for the shinylive strategy. Includes column shows the Electron
shell containing a WebAssembly bundle (WebR or Pyodide) and static app
assets. First launch column shows a green check badge labeled opens
instantly, with notes that there is no download and no process to start.
Running column shows the Electron window running Chromium with WebR or
Pyodide executing the app client-side and no R or Python process behind
it.](../reference/figures/strategy-shinylive-dark.svg)

Shinylive includes an Electron shell with a WebAssembly bundle and
static app assets, opens instantly offline, and runs the app client-side
inside the browser window with no server process.

`shinylive` is the default strategy, so a bare call with no explicit
strategy picks it automatically.

``` r

# Language autodetected from files in appdir; shinylive is the default strategy
export(
  appdir = "my-app",
  destdir = "output"
)

# Equivalent, fully explicit
export(
  appdir = "my-app",
  destdir = "output",
  app_type = "r-shiny",
  runtime_strategy = "shinylive"
)

# Python
export(
  appdir = "my-py-app",
  destdir = "output",
  app_type = "py-shiny",
  runtime_strategy = "shinylive"
)
```

### The export flow

1.  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
    calls the [shinylive](https://posit-dev.github.io/r-shinylive/) R
    package (for R) or the `shinylive` CLI (for Python) to convert your
    app to static assets.
2.  The Electron app serves those assets over a local Express server
    with COOP and COEP headers. Those headers enable the
    `SharedArrayBuffer` that WebR needs.
3.  WebR or Pyodide boots inside the browser and runs your code.

### Tradeoffs

You pay for zero runtime management in app size (around 50 to 100 MB on
disk for R, a bit less for Python) and in a slower first paint while
WebR or Pyodide boots. Package compatibility is the real catch: anything
with C or Fortran needs a WebR-compatible build, and Python packages
must exist in Pyodide. In exchange, the end user installs nothing, the
same build runs identically on Windows, macOS, and Linux, and there is
no native child process to crash or clean up.

Start here whenever your dependencies allow it. Only move to a native
strategy when a package actually fails to load in the browser.

## System strategy

The system strategy assumes R or Python is already installed. The
Electron app starts `Rscript` or `python3` from the user’s `PATH`.

![Three-column diagram for the system strategy. Includes column shows
the Electron shell with app source and an amber dashed box noting no
runtime is embedded. First launch column shows two outcomes: Found,
which starts the runtime and continues, or Missing, which raises a clear
error with install instructions. Running column shows the Electron
window connecting over localhost to the user's own Rscript or python3
started from
PATH.](../reference/figures/strategy-system.svg)![Three-column diagram
for the system strategy. Includes column shows the Electron shell with
app source and an amber dashed box noting no runtime is embedded. First
launch column shows two outcomes: Found, which starts the runtime and
continues, or Missing, which raises a clear error with install
instructions. Running column shows the Electron window connecting over
localhost to the user's own Rscript or python3 started from
PATH.](../reference/figures/strategy-system-dark.svg)

System includes only the Electron shell and app source, locates Rscript
or python3 on PATH at launch (failing with a clear message if missing),
and starts the user’s own runtime to serve Shiny over localhost.

``` r

export(
  appdir = "my-app",
  destdir = "output",
  runtime_strategy = "system"
)
```

### The launch flow

1.  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
    packages your app files into the Electron project. No runtime is
    embedded.
2.  At launch, the Electron backend (`native-r.js` or `native-py.js`)
    starts `Rscript` or `python3` as a child process.
3.  That child starts the Shiny server. Electron connects to it.

Before starting it, the backend checks the resolved runtime version. On
the end user’s machine, the system strategy requires R 4.4.0 or newer
for R apps, or Python 3.9 or newer for Python apps. If the user’s
runtime is older, the app stops at launch with a clear message naming
the version found and the version required, instead of failing later
with an opaque error. This end-user floor is lower than the R 4.5.0 or
newer that shinyelectron itself needs on the build machine where you run
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).
The packaged app never loads shinyelectron, so it does not pass that
requirement on to end users.

### Tradeoffs

System gives you the smallest possible build: the Electron shell, your
app, and nothing else. There is no download, no container engine, no
runtime embedding. Whatever R or Python the user has already installed
is what runs.

The cost is that the end user must have a working R or Python on `PATH`,
and different users may be running different versions of your package
dependencies. Reach for `system` for internal tools distributed to
developers or data scientists who already have the language installed,
or for your own local development loop.

## Bundled strategy

Bundled embeds a complete portable R or Python runtime inside the
Electron app at build time. The user needs nothing beyond the app
itself.

Think of it as a laptop that comes with the OS pre-installed: heavy
download, then everything works offline. Auto-download (the next
section) is the other extreme: a setup script that fetches the OS on
first boot.

![Three-column diagram for the bundled strategy. Includes column shows
the Electron shell containing a portable runtime under runtime/ with a
private package library, plus the app source. First launch column shows
a green check badge noting the app opens instantly with no download
because the runtime is already on disk. Running column shows the
Electron window connecting over localhost to a bundled Rscript or
python3 started as a child process from the packaged runtime/
directory.](../reference/figures/strategy-bundled.svg)![Three-column
diagram for the bundled strategy. Includes column shows the Electron
shell containing a portable runtime under runtime/ with a private
package library, plus the app source. First launch column shows a green
check badge noting the app opens instantly with no download because the
runtime is already on disk. Running column shows the Electron window
connecting over localhost to a bundled Rscript or python3 started as a
child process from the packaged runtime/
directory.](../reference/figures/strategy-bundled-dark.svg)

Bundled includes the Electron shell together with a portable R or Python
runtime and the app source, opens instantly offline, and runs by
starting the bundled Rscript or python3 from the packaged runtime/
directory.

``` r

export(
  appdir = "my-app",
  destdir = "output",
  runtime_strategy = "bundled"
)
```

### The build flow

1.  During
    [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md),
    shinyelectron downloads a portable runtime and writes it into the
    Electron project’s `runtime/` directory.
2.  Your app dependencies are installed into that runtime’s library.
3.  For R, package test suites and R’s own tests, manuals, and news are
    then removed to keep the installer smaller. Set
    `dependencies.r.prune: false` in `_shinyelectron.yml` to keep them;
    see [Pruning the bundled R
    runtime](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.html#pruning-the-bundled-r-runtime).
4.  At launch, the Electron backend uses the bundled `Rscript` or
    `python3` instead of anything on the user’s system.

### Local R packages

An R app that needs packages from outside a repository, such as your own
in-house packages, can list their source folders or `.tar.gz` source
tarballs under `dependencies.r.local_packages` in `_shinyelectron.yml`.
Only the bundled strategy supports this. Relative paths resolve against
the app directory. In a multi-app suite they resolve against the suite
root, and only the root `_shinyelectron.yml` is read. Each source folder
is first built into a tarball with the bundled R’s `R CMD build`. The
packages then install into the bundled library after the repository
packages, in dependency order among themselves, and each must load in a
fresh R session or the build stops. `Remotes:` fields are not read. The
[Configuration
Guide](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.html#local-r-packages)
covers the details.

### Tradeoffs

Bundled gets you full native package compatibility with zero
dependencies on the end user’s machine, and the app works offline from
the very first launch. The price is a much larger installer (150 to 300
MB depending on runtime and packages) and a longer build because the
runtime has to be downloaded and populated with packages during
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).

The one platform hole is Linux. Portable R is unavailable there today,
so an R app targeting Linux has to fall back to `system` or `container`.
Python apps can bundle on every platform.

Choose bundled for public-facing apps when you cannot assume internet on
first launch and the end user probably does not have R or Python
installed.

## Auto-download strategy

Auto-download is the compromise between `system` and `bundled`. The
installer stays small because the app includes no runtime, and the end
user needs nothing pre-installed because the runtime arrives on first
launch. After that, every launch uses a cached copy on disk.

![Three-column diagram for the auto-download strategy. Includes column
shows the Electron shell with app source and a downloader module
(runtime-downloader.js), with no runtime embedded. First launch column
shows three numbered steps: check cache directory, download portable
runtime, extract and install packages, with the cache path noted as
tilde slash dot shinyelectron slash runtimes. Running column shows the
Electron window connecting over localhost to a cached Rscript or python3
started from the runtimes directory that is shared across all
shinyelectron
apps.](../reference/figures/strategy-auto-download.svg)![Three-column
diagram for the auto-download strategy. Includes column shows the
Electron shell with app source and a downloader module
(runtime-downloader.js), with no runtime embedded. First launch column
shows three numbered steps: check cache directory, download portable
runtime, extract and install packages, with the cache path noted as
tilde slash dot shinyelectron slash runtimes. Running column shows the
Electron window connecting over localhost to a cached Rscript or python3
started from the runtimes directory that is shared across all
shinyelectron
apps.](../reference/figures/strategy-auto-download-dark.svg)

Auto-download includes the Electron shell, the app source, and a
downloader module but no runtime; on first launch it checks the local
cache, downloads a portable runtime, and installs packages, then later
launches start the cached runtime shared across shinyelectron apps.

``` r

export(
  appdir = "my-app",
  destdir = "output",
  runtime_strategy = "auto-download"
)
```

### The launch flow

1.  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
    packages the app without a runtime and includes the
    `runtime-downloader.js` backend.
2.  On first launch, the downloader checks a local cache directory. If
    it finds no runtime, it downloads a portable build, verifies it
    against the SHA-256 checksum recorded in the runtime manifest at
    build time, and extracts it.
3.  The runtime is cached per-user at `~/.shinyelectron/runtimes/` on
    all platforms.
4.  Subsequent launches skip the download and reuse the cached runtime.

The download sources are the same ones bundled uses: portable-r for R,
python-build-standalone for Python. Downloads are SHA-256 verified
before extraction; see [Security
Considerations](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/security.md)
for details.

### Tradeoffs

Auto-download wins on download size (essentially the Electron shell plus
your app) and on package compatibility, since the user ends up with a
real R or Python behind the window. The cached runtime is shared across
every shinyelectron app installed on the same machine, so the cost
amortizes after the first install.

The price lands on first-launch UX. The user sees a progress screen
while the runtime downloads, and offline first-runs do not work at all.
Same Linux limitation as bundled: no portable R there today.

This is the middle ground when download size matters (a GitHub release,
a landing-page link) and you can reasonably assume the user has internet
the first time they open the app.

## Container strategy

The container strategy runs your Shiny app inside a Docker or Podman
container. The Electron shell talks to the containerized app over a
local port.

![Three-column diagram for the container strategy. Includes column shows
the Electron shell with the app source and container configuration
(engine, image, tag from \_shinyelectron.yml plus container.js), with
the container image pulled or built later rather than included. First
launch column shows three numbered steps: detect Docker or Podman, pull
the configured image if pull_on_start is true or build the app's own
image, and start container with a mapped port, plus a note that Docker
or Podman is required. Running column shows the Electron window
connecting over localhost on a mapped host port into a Docker or Podman
container holding R or Python with system dependencies, which is stopped
on window
close.](../reference/figures/strategy-container.svg)![Three-column
diagram for the container strategy. Includes column shows the Electron
shell with the app source and container configuration (engine, image,
tag from \_shinyelectron.yml plus container.js), with the container
image pulled or built later rather than included. First launch column
shows three numbered steps: detect Docker or Podman, pull the configured
image if pull_on_start is true or build the app's own image, and start
container with a mapped port, plus a note that Docker or Podman is
required. Running column shows the Electron window connecting over
localhost on a mapped host port into a Docker or Podman container
holding R or Python with system dependencies, which is stopped on window
close.](../reference/figures/strategy-container-dark.svg)

Container includes the Electron shell with the app source and container
config; on first launch it detects Docker or Podman, pulls the
configured image or builds the app’s own, and starts a container. At
steady state, Electron talks to the containerized Shiny app over a
mapped localhost port and stops the container when the window closes.

``` r

export(
  appdir = "my-app",
  destdir = "output",
  runtime_strategy = "container"
)
```

Configure the engine and image in `_shinyelectron.yml`:

``` yaml
build:
  type: "r-shiny"
  runtime_strategy: "container"

container:
  engine: "docker"       # or "podman"
  image: "my-org/my-app"
  tag: "latest"
  pull_on_start: true
```

### The launch flow

1.  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
    packages the app and includes the `container.js` backend.
2.  At launch, Electron detects Docker or Podman.
3.  It pulls the configured image if `pull_on_start` is true, or, for an
    app without `container.image`, builds the app’s own image from the
    Dockerfile inside it. Then it starts a container with the app
    directory mounted.
4.  The Shiny server runs inside the container. Electron connects to the
    exposed port.
5.  When the Electron window closes, the container is stopped and
    removed.

### Tradeoffs

Containers buy you OS-level isolation rather than just package-level,
which is the right answer for apps with complex system dependencies (C
libraries, database drivers, geospatial tools) that are awkward or
impossible to bundle portably. Reproducibility is exact across machines.

In return, the end user must have Docker or Podman installed and
running, first launch can be slow while the image is pulled or built,
and images tend to be large. Docker Desktop also requires a commercial
license at larger organizations.

Reach for containers when the dependencies demand it, or when your team
already distributes software this way.

## Platform considerations

Most strategy choices are platform-neutral, but a few constraints are
worth calling out before you commit to a build target.

### Portable runtime coverage

Portable R comes from the [portable-r](https://github.com/portable-r)
project. It covers Windows (x64 and aarch64) and macOS (arm64 and
x86_64), and includes Rtools on Windows so the user does not install R
separately. There is no portable-r Linux build today, which is why
`bundled` and `auto-download` are unavailable for R apps on Linux. Use
`system` or `container` for Linux R targets.

Portable Python comes from
[python-build-standalone](https://github.com/astral-sh/python-build-standalone)
by Astral and covers all three platforms. Python apps can use every
strategy everywhere.

### Cross-platform builds

The `bundled` and `auto-download` strategies each embed a single
platform-specific runtime (or a manifest pointing to one) at export time
and abort when more than one platform or architecture is requested. To
build installers for Windows, macOS, and Linux from one machine, use
`system`, `container`, or `shinylive` on a Mac, since macOS apps build
only on macOS, or build each platform separately. The [GitHub
Actions](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/github-actions.md)
vignette shows how to fan out per-platform builds across matrix runners
in CI.

### macOS code signing

`bundled` and `auto-download` embed or download a runtime that may need
re-signing for macOS notarization. Pass `sign = TRUE` to
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
and set up your signing credentials; see the [Code
Signing](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/code-signing.md)
vignette for specifics.

## Next steps

- **[Container
  Strategy](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/container-strategy.md)**:
  Docker and Podman setup, custom Dockerfiles, platform-specific issues.
- **[Code Signing and
  Distribution](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/code-signing.md)**:
  macOS notarization, Windows SmartScreen, signing credentials.
- **[Security
  Considerations](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/security.md)**:
  Electron’s security model, secure defaults, common pitfalls.

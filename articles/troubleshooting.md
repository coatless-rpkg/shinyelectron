# Troubleshooting for Developers

This guide is for developers building apps with shinyelectron: the
diagnostic functions, and the install, build, signing and debugging
problems they find. Start with the situation report, then go to the card
for the stage that failed. For the screens people see when they run your
app, and what to ask them for, see [Troubleshooting for App
Users](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting-app-users.md).

![Troubleshooting map in two parts. Top, Running an app, for anyone
using the app: what you see is an error screen, an app that crashed, the
app blocked by macOS or Windows, or the Packages Required screen; send
the developer the Show details text and Help, View Logs. Below, Building
an app, for developers, in four cards. Developer tools, before the first
build: sitrep_electron_system(), sitrep_electron_dependencies(), and
sitrep_electron_build_tools(); common problems Node.js not found, R
package missing, build tools missing, and Python or shinylive CLI.
Building, during export(): sitrep_electron_project(); common problems
node_modules missing, container pull failure, EBUSY on Windows, and slow
npm install. Signing, on macOS and Windows: warnings from export(sign =
TRUE) and app_check(sign = TRUE); common problems missing credentials,
the Apple agreement error HTTP 403, timestamp not found, and signed but
not notarized. Debugging, after packaging: SHINYELECTRON_DEBUG=1 and
cache_clear(); common problems R not on PATH on Windows, --inspect doing
nothing, and a stale or partial cache. Caption: start from what you see;
developers run sitrep_shinyelectron()
first.](../reference/figures/troubleshooting-phases.svg)![Troubleshooting
map in two parts. Top, Running an app, for anyone using the app: what
you see is an error screen, an app that crashed, the app blocked by
macOS or Windows, or the Packages Required screen; send the developer
the Show details text and Help, View Logs. Below, Building an app, for
developers, in four cards. Developer tools, before the first build:
sitrep_electron_system(), sitrep_electron_dependencies(), and
sitrep_electron_build_tools(); common problems Node.js not found, R
package missing, build tools missing, and Python or shinylive CLI.
Building, during export(): sitrep_electron_project(); common problems
node_modules missing, container pull failure, EBUSY on Windows, and slow
npm install. Signing, on macOS and Windows: warnings from export(sign =
TRUE) and app_check(sign = TRUE); common problems missing credentials,
the Apple agreement error HTTP 403, timestamp not found, and signed but
not notarized. Debugging, after packaging: SHINYELECTRON_DEBUG=1 and
cache_clear(); common problems R not on PATH on Windows, --inspect doing
nothing, and a stale or partial cache. Caption: start from what you see;
developers run sitrep_shinyelectron()
first.](../reference/figures/troubleshooting-phases-dark.svg)

People using an app start at the top, in [Troubleshooting for App
Users](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting-app-users.md).
Developers start below with a situation report, then the card for the
stage that went wrong.

## Start with a full report

When something goes wrong, run the full diagnostic first.

``` r

sitrep_shinyelectron()
```

On a working Mac it starts and ends like this:

    -- Complete shinyelectron Diagnostic Report ----------------------------------
    -------------------------------------------------------------------------------

    -- System Requirements Report -----------------------------------------------
    v Platform: mac
    v Architecture: arm64
    v Local Node.js (shinyelectron): v22.12.0
    v Active Node.js: v22.12.0 (local)
    v npm: v11.5.0
    v R: v4.6.1

    -- Overall Summary ----------------------------------------------------------
    v All systems ready! You should be able to build Electron apps successfully

This runs every check and ranks any issues by priority. A red `x` is a
hard failure; a yellow `!` is a warning the build will probably get
past.

### Targeted diagnostics

To check one area, run its function directly.

| Function | What it checks |
|----|----|
| [`sitrep_electron_system()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_electron_system.md) | Node.js, npm, platform, R, Python (plus the `shinylive` and `shiny` Python packages), container engine, cached runtimes |
| [`sitrep_electron_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_electron_dependencies.md) | Required and optional R packages |
| [`sitrep_electron_build_tools()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_electron_build_tools.md) | Platform-specific build tools |
| [`sitrep_electron_project()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_electron_project.md) | Electron project structure |

> **Local versus system Node.js**
>
> shinyelectron prefers its own Node.js install whenever one exists. See
> [Node.js
> Management](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/nodejs-management.md)
> for the full resolution order.

## Developer tools

These break before you run a build. The figure pairs each message from
[`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md)
or
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
with its fix, for this section and the next.

![Common install and build problems and their fixes, in two cards.
Developer tools, before the first build: x Node.js: Not found, run
install_nodejs() or install from nodejs.org. Node.js 18.20.0 is too old;
22.12.0 or newer is required, install_nodejs() gets the latest LTS. x
npm: Not found, install_nodejs(force = TRUE) reinstalls Node.js and npm.
x fs: Not installed, install.packages() the package it names. Xcode
Command Line Tools: Not found, xcode-select --install. Visual Studio
Build Tools: Not found, install the Desktop development with C++
workload. Build tools: Incomplete, build-essential on Debian or
Development Tools on Fedora. Python: not found, Python 3.9 or newer on
PATH. No module named shinylive.\_\_main\_\_, reinstall shinylive and
put pip's Scripts folder on PATH. Python shiny: not usable, pip install
shiny. Docker/Podman: not found, install Docker Desktop or Podman, then
docker info. Building, during export() and npm install: first
run_electron_app() offline, connect once because Electron downloads on
the first run. x package.json: Not found, point
sitrep_electron_project() at electron-app. node_modules: Not found, npm
install in the electron-app folder. manifest unknown or image not found,
check container.image, docker pull, docker login. Cannot connect to C:
resolve failed, put C:\Windows\System32\tar.exe first, check with where
tar. EBUSY: resource busy or locked, close the running app, then
rebuild. Slow builds on Windows, exclude the project and cache folders
from Defender. Footer: run sitrep_shinyelectron() to see which of these
apply.](../reference/figures/build-problems.svg)![Common install and
build problems and their fixes, in two cards. Developer tools, before
the first build: x Node.js: Not found, run install_nodejs() or install
from nodejs.org. Node.js 18.20.0 is too old; 22.12.0 or newer is
required, install_nodejs() gets the latest LTS. x npm: Not found,
install_nodejs(force = TRUE) reinstalls Node.js and npm. x fs: Not
installed, install.packages() the package it names. Xcode Command Line
Tools: Not found, xcode-select --install. Visual Studio Build Tools: Not
found, install the Desktop development with C++ workload. Build tools:
Incomplete, build-essential on Debian or Development Tools on Fedora.
Python: not found, Python 3.9 or newer on PATH. No module named
shinylive.\_\_main\_\_, reinstall shinylive and put pip's Scripts folder
on PATH. Python shiny: not usable, pip install shiny. Docker/Podman: not
found, install Docker Desktop or Podman, then docker info. Building,
during export() and npm install: first run_electron_app() offline,
connect once because Electron downloads on the first run. x
package.json: Not found, point sitrep_electron_project() at
electron-app. node_modules: Not found, npm install in the electron-app
folder. manifest unknown or image not found, check container.image,
docker pull, docker login. Cannot connect to C: resolve failed, put
C:\Windows\System32\tar.exe first, check with where tar. EBUSY: resource
busy or locked, close the running app, then rebuild. Slow builds on
Windows, exclude the project and cache folders from Defender. Footer:
run sitrep_shinyelectron() to see which of these
apply.](../reference/figures/build-problems-dark.svg)

Install and build problems as
[`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md)
and
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
report them, with the fix for each.

- **Node.js not found, or too old.** shinyelectron needs Node.js 22.12.0
  or newer, because Electron 45 does.
  [`sitrep_electron_system()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_electron_system.md)
  warns
  `! Node.js: v18.20.0 (version 22.12.0 or higher required by Electron 45)`;
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md)
  stop before they run npm, and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  reports the same error. Install a local copy with
  [`install_nodejs()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/install_nodejs.md)
  for the latest LTS, or `install_nodejs(version = "22.12.0")` to pin
  one, or install from <https://nodejs.org/>.
- **npm not found.** Node.js includes npm, so the install is broken.
  Reinstall it with `install_nodejs(force = TRUE)`.
- **Missing R packages.** A required package shows as
  `x <package>: Not installed`: install it, for example
  `install.packages("fs")`. `i shinylive: Not installed (optional)`
  matters only for the shinylive strategy:
  `install.packages("shinylive")`.
- **Xcode Command Line Tools missing (macOS).** Run
  `xcode-select --install` in Terminal.
- **Visual Studio Build Tools missing (Windows).** Install them from
  <https://visualstudio.microsoft.com/downloads/> with the “Desktop
  development with C++” workload, then restart R.
- **Build tools missing (Linux).** Run
  `sudo apt-get update && sudo apt-get install build-essential` on
  Ubuntu and Debian, or `sudo dnf groupinstall "Development Tools"` on
  Fedora and RHEL.
- **Python `shiny` package not installed.** Run `pip install shiny`.
  `py-shiny` apps need it under every strategy except `shinylive`, which
  uses the `shinylive` Python package instead.
- **Docker or Podman not found.** Install [Docker
  Desktop](https://docs.docker.com/get-started/get-docker/) or
  [Podman](https://podman.io/getting-started/installation), then confirm
  the engine runs with `docker info` or `podman info`.

### Python not found

`py-shiny` apps need Python 3.9 or newer from
<https://www.python.org/downloads/>. On Windows, tick “Add python.exe to
PATH” when installing, or add the install folder yourself (usually
`C:\Users\<you>\AppData\Local\Programs\Python\Python3XX\`). On macOS,
the `python3` from the Xcode Command Line Tools usually works; otherwise
run `brew install python`. Check that R can see it:

``` r

Sys.which("python3")
# On Windows, Sys.which("python") is also checked
```

### Python `shinylive` CLI not working

    x The shinylive Python package CLI is required for the shinylive strategy with Python apps
      ... cannot be directly executed
      ... No module named shinylive.__main__

`shinylive` provides a console script, not a `__main__.py`, so
`python -m shinylive` fails. The real problem is that the script is not
on `PATH`. Reinstall it with
`pip install --upgrade --force-reinstall shinylive`. On Windows, also
add pip’s scripts folder to your user `PATH` and restart R:

``` powershell
$scriptsDir = python -c "import sysconfig; print(sysconfig.get_path('scripts'))"
[Environment]::SetEnvironmentVariable('Path', "$env:Path;$scriptsDir", 'User')
```

Then check with `shinylive --version`.

> **Docker on Parallels and other nested virtualization**
>
> Docker Desktop needs hardware virtualization, which a Parallels VM
> (common on Apple Silicon) does not pass to the guest. Use the
> `system`, `bundled`, or `auto-download` runtime strategy instead, or
> run the Docker build on the host.

## Building

These appear during
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md),
`npm install`, or packaging. The figure above lists them; the notes
below add what it leaves out.

- **The first
  [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md)
  needs the network.** The `electron` npm package downloads its binary
  on first use, not during `npm install`, so a first run offline or
  behind a proxy can fail.
- **`package.json` not found.** Point the check at the Electron
  sub-project: `sitrep_electron_project("my-export/electron-app")`.
- **`node_modules` not found.** Run `npm install` in
  `my-export/electron-app`.
- **`EBUSY: resource busy or locked` (Windows).** A running Electron app
  locks `electron.exe` and its DLLs. Close it, end `electron.exe` in
  Task Manager if it lingers, and build again.

### An R package is not on the repositories

    A package the app uses is not on dependencies.r.repos:
    ✖ mypkg: installed here from GitHub (jdoe/mypkg)
    ℹ mypkg is installed here from jdoe/mypkg. If jdoe has an r-universe, add its
      address (https://jdoe.r-universe.dev) to dependencies.r.repos. Otherwise list
      its source under dependencies.r.local_packages.
    ℹ If the app runs without it, set dependencies.auto_detect to "false" and list
      the packages it needs under dependencies.r.packages.

[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops, and
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
fails, when a package the app uses is on neither `dependencies.r.repos`
nor the Bioconductor release for the app’s R. Bioconductor packages are
found without any setup, so this is usually a package from GitHub, an
r-universe, or a folder on your computer. The message names each package
and where your installed copy came from, and says what to do for that
source. For a repository address, such as an r-universe, it gives the
`_shinyelectron.yml` lines to paste. For GitHub, GitLab, or Bitbucket,
it suggests the owner’s r-universe, or `dependencies.r.local_packages`
in a `bundled` build. When your copy came from Bioconductor, the package
has left Bioconductor or your copy is from another release: update it,
or set `dependencies.r.version` to an R whose Bioconductor release has
the package. [R packages that are not on the
repositories](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.html#r-packages-that-are-not-on-the-repositories)
in the Configuration Guide has the details.

A package that only another package needs gets the same advice in a
warning, headed
`A package the app needs through other packages is not on dependencies.r.repos`,
which names the package that needs it. The export goes on, and the app
may fail when it uses that package.

### The Bioconductor release does not go with the app’s R

    dependencies.r.bioconductor is "3.22", the Bioconductor release for R 4.5,
    but the app uses R 4.6.
    ℹ Remove the setting to use the release for R 4.6, or set
      dependencies.r.version to an R 4.5 version.

Each Bioconductor release goes with one R version. Without
`dependencies.r.bioconductor`, the export picks the release for the
app’s R itself, so these messages come from a pinned release, or from an
R that Bioconductor has no finished release for.
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on the errors, and
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
fails on them.

- **A pinned release for another R**, as above. Remove
  `dependencies.r.bioconductor`, or set `dependencies.r.version` to the
  R version the message names. A pin that is not a Bioconductor release
  at all stops with `which is not a Bioconductor release`.
- **A pinned release in a `system` app**:
  `under the "system" strategy each user's R decides the Bioconductor release`.
  The app picks the release for each user’s R when it first starts, so
  remove the setting, or build with a strategy that provides R, such as
  `bundled`.
- **`Bioconductor has no release for R 4.8.`** Bioconductor has nothing
  for the app’s R, not even its development version. This stops the
  export when `dependencies.r.repos` lists a Bioconductor address.
  Otherwise the error for a package that is not on the repositories says
  that Bioconductor was not searched for it. Set
  `dependencies.r.version` to an R version that Bioconductor supports.
- **A warning that the release
  `is Bioconductor's development version, whose packages can change from day to day`.**
  Bioconductor has only its development version for the app’s R, as in
  the weeks between a new version of R and Bioconductor’s matching
  release. The export goes on with it. To build against a finished
  release, set `dependencies.r.version` to an earlier R.

### A package with compiled code has no ready-made build

    Package which is only available in source form, and may need
      compilation of C/C++/Fortran: ‘newpkg’
      These will not be installed

On macOS and Windows, a `bundled` build and the install at an app’s
first launch take ready-made builds of packages and do not compile any.
A package with C, C++, or Fortran code that has only its source on the
repositories, such as a Bioconductor package that is new in its release
and not yet built for the platform, is left out with the message above.
A `bundled` build then stops with
`Failed to install bundled R packages: newpkg`. At first launch, the app
shows Package installation failed, ending with
`Packages that did not install: newpkg`. Wait until the repository has a
ready-made build, then build again, or click Retry in the app. In a
`bundled` or `auto-download` build you can also pin the earlier
Bioconductor release for the same R, if it has the package, such as
`dependencies.r.bioconductor: "3.23"` for R 4.6.

### Container image pull failure

    Error: ... manifest unknown ... or image not found

An app with `container.image` set pulls that image. Check
`container.image` and `container.tag` in `_shinyelectron.yml`, then pull
that image and tag by hand to rule out the network or a login, for
example `docker pull ghcr.io/myorg/myapp:v1.2.0`. For a private
registry, run `docker login` first.

An app with `image: null` does not pull an image of its own: it builds
one from the Dockerfile inside it (see [Container
Strategy](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/container-strategy.md)),
and pulls only the base image that Dockerfile starts from, such as
`rocker/r-ver:4.6.2`. Pull that one by hand to check it.

### GNU `tar` versus `bsdtar` on Windows

A runtime archive fails to extract with
`Cannot connect to C: resolve failed`. Git for Windows puts GNU `tar` on
the `PATH`, and GNU `tar` reads `C:\...` as a remote host, not a drive.
shinyelectron already calls Windows’ own `tar` by its full path, so if
you still see this, check what `where tar` lists first: it should be
`C:\Windows\System32\tar.exe`, not
`C:\Program Files\Git\usr\bin\tar.exe`.

### Slow builds (Windows)

Windows Defender scans every one of the thousands of files `npm` writes
into `node_modules`. Add Defender exclusions (Settings \> Privacy &
Security \> Virus & threat protection \> Manage settings \> Exclusions)
for the project folder and for the shinyelectron cache, which
[`cache_dir()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_dir.md)
shows (on Windows, usually under
`%LOCALAPPDATA%\shinyelectron\Cache\assets\`).

## Signing

Unsigned apps work, but macOS and Windows warn your users before opening
them (see [Your computer blocked the
app](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting-app-users.html#your-computer-blocked-the-app)).
To set signing up, see [Code Signing and
Distribution](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/code-signing.md);
this section covers what goes wrong.

![Map from each code signing warning or failure to what is missing and
how to fix it. Columns: source, you see, what is missing, fix. macOS
rows: from export(), APPLE_APP_SPECIFIC_PASSWORD is not set, so
notarization will fail: half of the Apple ID pair is missing; set both
APPLE_ID and APPLE_APP_SPECIFIC_PASSWORD. From export(), no Apple team
ID, so notarization will fail: set signing.mac.team_id or APPLE_TEAM_ID.
From export(), APPLE_API_KEY_ID and APPLE_API_ISSUER are not set, so
notarization will fail: part of the API key set is missing; set
APPLE_API_KEY, APPLE_API_KEY_ID, and APPLE_API_ISSUER. From export(), no
notarization credentials, so notarization will be skipped: the app is
signed but not notarized, so downloads are still blocked; add one set of
credentials. From export(), no signing identity configured,
electron-builder will attempt keychain auto-discovery: set
signing.mac.identity, or let CSC_LINK supply the certificate. From
Apple, HTTP status code 403, a required agreement is missing or has
expired: not a credential problem; the Account Holder accepts the
agreement at developer.apple.com. From codesign, a timestamp was
expected but was not found: nothing is missing; Apple's timestamp server
failed briefly, so re-run the build. Windows rows: from export(), no
signing certificate, so Windows builds will be unsigned: set
signing.win.certificate_file, WIN_CSC_LINK, or CSC_LINK. From export(),
CSC_LINK is set but empty: an empty variable hides the next one; unset
it or give it the certificate. From export(), no certificate password,
so signing may fail: set WIN_CSC_KEY_PASSWORD or CSC_KEY_PASSWORD. From
export(), CSC_KEY_PASSWORD is set but empty, so signing may fail: an
empty variable hides the next one; unset it or give it the password.
Footer: the warnings come from export(sign = TRUE) and app_check(sign =
TRUE); setup is in the Code Signing
article.](../reference/figures/signing-failures.svg)![Map from each code
signing warning or failure to what is missing and how to fix it.
Columns: source, you see, what is missing, fix. macOS rows: from
export(), APPLE_APP_SPECIFIC_PASSWORD is not set, so notarization will
fail: half of the Apple ID pair is missing; set both APPLE_ID and
APPLE_APP_SPECIFIC_PASSWORD. From export(), no Apple team ID, so
notarization will fail: set signing.mac.team_id or APPLE_TEAM_ID. From
export(), APPLE_API_KEY_ID and APPLE_API_ISSUER are not set, so
notarization will fail: part of the API key set is missing; set
APPLE_API_KEY, APPLE_API_KEY_ID, and APPLE_API_ISSUER. From export(), no
notarization credentials, so notarization will be skipped: the app is
signed but not notarized, so downloads are still blocked; add one set of
credentials. From export(), no signing identity configured,
electron-builder will attempt keychain auto-discovery: set
signing.mac.identity, or let CSC_LINK supply the certificate. From
Apple, HTTP status code 403, a required agreement is missing or has
expired: not a credential problem; the Account Holder accepts the
agreement at developer.apple.com. From codesign, a timestamp was
expected but was not found: nothing is missing; Apple's timestamp server
failed briefly, so re-run the build. Windows rows: from export(), no
signing certificate, so Windows builds will be unsigned: set
signing.win.certificate_file, WIN_CSC_LINK, or CSC_LINK. From export(),
CSC_LINK is set but empty: an empty variable hides the next one; unset
it or give it the certificate. From export(), no certificate password,
so signing may fail: set WIN_CSC_KEY_PASSWORD or CSC_KEY_PASSWORD. From
export(), CSC_KEY_PASSWORD is set but empty, so signing may fail: an
empty variable hides the next one; unset it or give it the password.
Footer: the warnings come from export(sign = TRUE) and app_check(sign =
TRUE); setup is in the Code Signing
article.](../reference/figures/signing-failures-dark.svg)

The macOS and Windows signing warnings shinyelectron prints, and the two
failures Apple’s tools add, with what is missing and how to fix it.

### Warnings from `export()`

`export(sign = TRUE)` and `app_check(sign = TRUE)` check your
credentials before electron-builder runs, following its own lookup, and
warn about anything missing:

    macOS: `APPLE_APP_SPECIFIC_PASSWORD` is not set, so notarization will fail.
    ℹ Notarizing with an Apple ID needs both `APPLE_ID` and
      `APPLE_APP_SPECIFIC_PASSWORD`.

The figure pairs each warning with its fix. Most mean the build will
fail at signing or come out unsigned. Three need a closer look:

- `macOS: No signing identity configured -- electron-builder will attempt keychain auto-discovery`
  is often harmless: electron-builder usually finds the identity in your
  keychain or in the certificate `CSC_LINK` points to. Set
  `signing.mac.identity` when you have more than one Developer ID
  certificate.
- `macOS: no notarization credentials, so notarization will be skipped.`
  The app is signed but not notarized, so Gatekeeper still blocks
  downloaded copies, as it does for an unsigned build.
- `` Windows: `CSC_LINK` is set but empty, so Windows builds will be unsigned. ``
  electron-builder reads `WIN_CSC_LINK` before `CSC_LINK` and stops at
  the first one that is set, even an empty one. Unset the empty variable
  or fill it.

On Linux, `` Linux: `GPG_KEY` not set `` appears when
`signing.linux.gpg_sign` is true. GPG signing has no effect yet, so the
build is unaffected.

### Notarization stops with HTTP 403

    HTTP status code: 403. A required agreement is missing or has expired.

This is not a credential problem: your team has not accepted Apple’s
updated Program License Agreement. The Account Holder, not any other
team member, signs in at <https://developer.apple.com/account>, accepts
it, and checks Agreements in App Store Connect. Then build again.

### Signing stops with “A timestamp was expected but was not found”

`codesign` asks Apple’s timestamp server for a time for each of the
hundreds of files in the Electron framework, and now and then one
request fails. Your certificate is fine: run the build again. In GitHub
Actions, rerun only the failed jobs with
`gh run rerun <run-id> --failed`.

### Check a signed build

On a Mac, confirm the app is signed, notarized, and has its notarization
ticket attached:

``` bash
codesign -dvvv "My App.app"          # Authority=Developer ID Application: ...
spctl -a -vvv "My App.app"           # accepted, source=Notarized Developer ID
xcrun stapler validate "My App.app"  # The validate action worked!
```

If `spctl` reports `rejected` with `source=Unnotarized Developer ID`,
the app is signed but notarization did not run or did not finish.

### Unsigned builds while you test

Downloaded copies of your unsigned build, such as CI artifacts or files
sent by email or chat, get the same dialogs as your users. A build you
made on the same computer opens without them. For a downloaded copy,
follow [Your computer blocked the
app](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting-app-users.html#your-computer-blocked-the-app);
on a Mac you can also clear the quarantine mark:

``` bash
xattr -dr com.apple.quarantine "/Applications/My App.app"
```

To distribute, sign: [Code Signing and
Distribution](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/code-signing.md)
has the `_shinyelectron.yml` settings. Keep certificate passwords out of
that file, in `CSC_KEY_PASSWORD`. Signed installers build SmartScreen
reputation over time; whether an EV certificate skips that wait has
changed over time, so check Microsoft’s current guidance before paying
extra for one.

## Debugging

A packaged app prints only warnings and errors. To watch it find a
runtime, install packages, and start the server, launch it with
`SHINYELECTRON_DEBUG=1`:

``` bash
# macOS / Linux
SHINYELECTRON_DEBUG=1 /path/to/YourApp.app/Contents/MacOS/YourApp

# Windows (PowerShell)
$env:SHINYELECTRON_DEBUG = "1"; & "C:\Path\To\YourApp.exe"
```

Debug lines start with `[shinyelectron]` and show the runtime found, the
command that started R or Python, port retries, and when the server was
ready. Without the variable, each status the app shows is still written
to the log files under Help \> View Logs, as
`[lifecycle] <phase>: <message>`.

### `--inspect` does nothing on the packaged app

The packaged app is built with the debugger switch turned off, so
`--inspect` and `--inspect-brk` print no “Debugger listening” line and
nothing can attach. It also ignores `ELECTRON_RUN_AS_NODE` and
`NODE_OPTIONS`. This is intended.

Debug the unpackaged app instead, which still accepts `--inspect`. From
the `electron-app` folder that
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
wrote, run `npx electron --inspect=9229 .` and attach your debugger to
port 9229.

### R not on `PATH` (Windows)

A packaged app using the `system` runtime looks for `Rscript` on `PATH`
and in the standard install folders, `C:\Program Files\R\R-*\bin` and
`C:\Program Files (x86)\R\R-*\bin`. R installed anywhere else, such as a
per-user install under `AppData`, is found only through `PATH`; without
it the app shows `Failed to start Rscript`.

1.  During R installation, tick the option to add R to `PATH`.

2.  After installation, add the R `bin` directory manually, for example:

        C:\Users\<you>\AppData\Local\Programs\R\R-4.4.2\bin

3.  For production, use the `bundled` or `auto-download` runtime
    strategy so end users do not need R pre-installed.

### Clear the cache

When nothing else explains a problem, clear the cache: a stale or
partial download of Node.js, a runtime, or npm assets often causes
failures with no clear error.

``` r

# Clear everything
cache_clear("all")

# Or only the relevant subset
cache_clear("nodejs")
cache_clear("npm")
```

Reinstall Node.js after a clear:

``` r

install_nodejs()
```

Run
[`cache_dir()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_dir.md)
to see the exact path on your machine. See the [Node.js
Management](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/nodejs-management.md)
vignette for the full layout.

## Reading sitrep results in code

Every `sitrep_*` function returns its results invisibly. Capture them to
automate checks, for example in CI:

``` r

results <- sitrep_shinyelectron(verbose = FALSE)

# Surface system issues
if (length(results$system$issues) > 0) {
  cat("System issues found:\n")
  print(results$system$issues)
}

# Inspect Node.js status
if (results$system$node$installed) {
  cat("Node.js version:", results$system$node$version, "\n")
}
```

Each result is a list with `installed`, `version`, `issues`, and
`recommendations` slots where they apply.

## Note: shinylive as an app type

Earlier releases treated shinylive as an app type; it is now a runtime
strategy, and the default when nothing sets `runtime_strategy`.
`app_type` is optional, since shinyelectron detects `r-shiny` or
`py-shiny` from the files in `appdir`. The old values still work but
print a deprecation warning. Rewrite calls as below, and in
`_shinyelectron.yml` replace `build.type: "r-shinylive"` with
`build.runtime_strategy: "shinylive"`, or set `build.type: "r-shiny"`
alongside it if you want the type explicit.

| Old API | New API |
|----|----|
| `app_type = "r-shinylive"` | `app_type = "r-shiny"`, `runtime_strategy = "shinylive"` |
| `app_type = "py-shinylive"` | `app_type = "py-shiny"`, `runtime_strategy = "shinylive"` |
| `app_type = "r-shiny"` | `app_type = "r-shiny"` (pick any `runtime_strategy`) |
| `app_type = "py-shiny"` | `app_type = "py-shiny"` (pick any `runtime_strategy`) |

## Getting help

If every diagnostic is green but something still breaks:

1.  Read the exact error message, turn on `SHINYELECTRON_DEBUG=1`, and
    ask the person who had the problem for the items in [What to send
    the
    developer](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/troubleshooting-app-users.html#what-to-send-the-developer).
2.  Confirm your Shiny app runs locally with `shiny::runApp()` (R) or
    `shiny run` (Python).
3.  Check file permissions on your project directory.
4.  Open an issue at
    <https://github.com/coatless-rpkg/shinyelectron/issues>.

When you file an issue, include the output of:

``` r

sitrep_shinyelectron()
```

## Next steps

- **[Getting
  Started](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/getting-started.md)**:
  first-time walkthrough.
- **[Configuration](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.md)**:
  customise your builds.
- **[Node.js
  Management](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/nodejs-management.md)**:
  manage Node.js installs and the cache.

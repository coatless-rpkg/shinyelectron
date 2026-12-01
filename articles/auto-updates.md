# Automatic Updates

Auto-updates ship by publishing a signed artifact and a matching
`latest.yml` to a place the app knows to check. shinyelectron wires your
project up to
[electron-updater](https://www.electron.build/docs/features/auto-update/),
which does the checking, downloading, and swap-on-quit.

![Three panels. A version 1.0.0 app on the left requests latest.yml from
a publish host in the middle, which lists a manifest and signed
installers. An arrow on the right shows the app updated to version
1.1.0.](../reference/figures/update-flow.svg)![Three panels. A version
1.0.0 app on the left requests latest.yml from a publish host in the
middle, which lists a manifest and signed installers. An arrow on the
right shows the app updated to version
1.1.0.](../reference/figures/update-flow-dark.svg)

Update flow: the installed app reads a manifest, fetches a signed
artifact, then swaps in on the next quit.

## Pick a publish host

GitHub Releases is the only provider currently supported. S3 and Generic
HTTP are planned for a future release and are not yet wired into the
build.

| Provider | Status | Best for | Requirements |
|----|----|----|----|
| GitHub Releases | Supported | Open source projects | Public or private GitHub repo |
| S3 | Planned | Enterprise deployments | AWS S3 bucket |
| Generic HTTP | Planned | Custom infrastructure | Any HTTP server |

## Quick start

Point the app at a GitHub repo and re-export. Everything else follows
from configuration.

``` r

enable_auto_updates(
  "path/to/app",
  provider = "github",
  owner = "your-username",
  repo = "your-app-repo"
)
```

[`enable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/enable_auto_updates.md)
writes the settings to `_shinyelectron.yml`. Verify them at any time
with:

``` r

check_auto_update_status("path/to/app")
```

## GitHub Releases

GitHub Releases is the default, and the right choice for most
open-source projects.

### Configure the app

Tell the app where to look, and choose whether it prompts the user
before downloading.

``` r

enable_auto_updates(
  "path/to/app",
  provider = "github",
  owner = "myorg",
  repo = "my-shiny-dashboard",
  check_on_startup = TRUE,
  auto_download = FALSE   # Prompt user before downloading
)
```

### Build the app

Build as usual.

``` r

export("path/to/app", destdir = "build")
```

### Publish a release

1.  Go to your repo on GitHub.
2.  Click Releases, then Create a new release.
3.  Create a tag such as `v1.0.0`.
4.  Upload the built installers and update manifests. For an app whose
    slug is `my-app`:
    - `my-app-1.0.0-arm64.dmg` and `my-app-1.0.0-x64.dmg` (macOS)
    - `my-app-Setup-1.0.0-x64.exe` (Windows)
    - `my-app-1.0.0-x86_64.AppImage` (Linux)
    - `latest-mac.yml` (macOS update manifest)
    - `latest.yml` (Windows update manifest)
    - `latest-linux.yml` (Linux update manifest)
5.  Publish the release.

> **Note**
>
> Upload the files under the names electron-builder gave them.
> electron-updater downloads the file that `latest.yml`,
> `latest-mac.yml`, or `latest-linux.yml` names. Those names are built
> from the app’s slug, version, and architecture
> (`<slug>-<version>-<arch>.<ext>`, with `Setup` in the Windows
> installer’s name), so they are safe to upload to GitHub Releases as
> they are.

### What the user sees

On the next launch, a version higher than the installed one triggers the
update cycle:

1.  The app checks on startup when `check_on_startup = TRUE`.
2.  A notification tells the user an update is available.
3.  The installer downloads, silently if `auto_download = TRUE`,
    otherwise on consent.
4.  The app prompts to restart and install.

Users can also check at any time from Help \> About \> Check for Updates
on Windows and Linux, which reports the result in a dialog. The button
is left out on macOS, where a build ships only a disk image and
electron-updater needs a zip archive to update the app.

## Configuration

The full `updates` block in `_shinyelectron.yml`:

``` yaml
updates:
  enabled: true
  provider: "github"
  check_on_startup: true    # Check when app starts
  auto_download: false      # Download without prompting
  auto_install: false       # Install on app quit

  github:
    owner: "your-username"
    repo: "your-repo"
    private: false          # Set true for private repos
```

### Three knobs, one pipeline

Three flags drive three stages. `check_on_startup` asks whether an
update exists. `auto_download` fetches it. `auto_install` applies it on
quit.

| Setting                  | Behavior                                        |
|--------------------------|-------------------------------------------------|
| `check_on_startup: true` | Checks for updates when app launches            |
| `auto_download: true`    | Downloads updates silently in the background    |
| `auto_install: true`     | Installs the update when the user quits the app |

Sensible default: check automatically, but let the user choose when to
download and restart.

``` yaml
updates:
  check_on_startup: true
  auto_download: false    # Let user decide
  auto_install: false     # Let user decide when to restart
```

Security patches and regressions benefit from the aggressive posture:

``` yaml
updates:
  check_on_startup: true
  auto_download: true     # Download immediately
  auto_install: true      # Install on next quit
```

## Private repositories

Private repos require a token in the user’s environment.

``` yaml
updates:
  github:
    owner: "my-org"
    repo: "private-app"
    private: true
```

Export `GH_TOKEN` before launch.

``` bash
# macOS/Linux
export GH_TOKEN=ghp_xxxxxxxxxxxx

# Windows
set GH_TOKEN=ghp_xxxxxxxxxxxx
```

Apps opened from Finder, the Dock, or the Start menu do not see a
variable set this way in a terminal; see [Secrets and per-user
credentials](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/security.html#secrets-and-per-user-credentials)
for how environment variables reach a launched app.

## S3

> **Important**
>
> S3 is planned but not yet supported.
> [`enable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/enable_auto_updates.md)
> currently accepts only `"github"` as the provider, and S3
> configuration in `_shinyelectron.yml` is not consumed by the build.
> This section documents the intended design for when S3 support is
> added.

Point at a bucket for enterprise distribution.

``` yaml
updates:
  enabled: true
  provider: "s3"
  s3:
    bucket: "my-app-updates"
    region: "us-east-1"
    path: "/releases"
```

The bucket should mirror the pattern GitHub Releases produces:
per-platform manifests beside the installers.

    my-app-updates/
    └── releases/
        ├── latest.yml           # Update manifest
        ├── latest-mac.yml       # macOS manifest
        ├── latest-linux.yml     # Linux manifest
        ├── my-app-1.0.0-arm64.dmg
        ├── my-app-Setup-1.0.0-x64.exe
        └── my-app-1.0.0-x86_64.AppImage

AWS credentials come from the environment.

``` bash
export AWS_ACCESS_KEY_ID=xxx
export AWS_SECRET_ACCESS_KEY=xxx
```

## Generic HTTP

> **Important**
>
> Generic HTTP is planned but not yet supported.
> [`enable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/enable_auto_updates.md)
> currently accepts only `"github"` as the provider, and generic HTTP
> configuration in `_shinyelectron.yml` is not consumed by the build.
> This section documents the intended design for when Generic HTTP
> support is added.

Anything that can serve static files works.

``` yaml
updates:
  enabled: true
  provider: "generic"
  generic:
    url: "https://updates.example.com/releases"
```

Your server must deliver:

1.  Update manifests (`latest.yml`, `latest-mac.yml`,
    `latest-linux.yml`).
2.  The matching binaries.
3.  CORS headers if the assets are cross-origin.

A minimal `latest.yml` looks like this:

``` yaml
version: 1.1.0
files:
  - url: my-app-Setup-1.1.0-x64.exe
    sha512: abc123...
    size: 75000000
path: my-app-Setup-1.1.0-x64.exe
sha512: abc123...
releaseDate: '2024-01-15T12:00:00.000Z'
```

## Code signing

> **Warning**
>
> Unsigned apps trigger Gatekeeper and SmartScreen warnings. Sign
> production builds.

### macOS

Supply a certificate, its password, and an Apple ID for notarization.

``` bash
export CSC_LINK=/path/to/certificate.p12
export CSC_KEY_PASSWORD=your-password
export APPLE_ID=your@email.com
export APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
```

### Windows

A PFX certificate and password are enough.

``` bash
export CSC_LINK=/path/to/certificate.pfx
export CSC_KEY_PASSWORD=your-password
```

## Turning updates off

``` r

disable_auto_updates("path/to/app")
```

Or edit the config directly.

``` yaml
updates:
  enabled: false
```

## Troubleshooting

### The check fails

Symptom: “Error checking for updates.”

1.  Confirm the machine is online.
2.  Confirm the GitHub repo exists and is reachable.
3.  For private repos, confirm `GH_TOKEN` is set.
4.  Check firewall rules.

### Downloads, never installs

Symptom: the update arrives but the app does not swap in on restart.

1.  The app needs write permission to its own install directory.
2.  On macOS, the app must live in Applications.
3.  Antivirus software can quarantine the new artifact.

### Always “No updates available”

Symptom: the app never sees a newer version.

1.  `package.json` version must match the release tag.
2.  The uploaded files must keep the names electron-builder gave them,
    which the `latest*.yml` manifests list.
3.  The release must be published, not saved as a draft.

### Debug logging

Turn on verbose logs.

``` bash
export ELECTRON_ENABLE_LOGGING=1
```

Logs land per platform, in a folder named after the app’s slug:

- macOS: `~/Library/Logs/{slug}/`
- Windows: `%USERPROFILE%\AppData\Roaming\{slug}\logs\`
- Linux: `~/.config/{slug}/logs/`

## Publishing from CI

The same tag that cuts a release can build every installer. A minimal
workflow:

``` yaml
name: Release

on:
  push:
    tags: ['v*']

jobs:
  build:
    runs-on: ${{ matrix.os }}
    strategy:
      matrix:
        os: [macos-latest, windows-latest, ubuntu-latest]

    steps:
      - uses: actions/checkout@v7

      - name: Setup R
        uses: r-lib/actions/setup-r@v2

      - name: Build app
        run: |
          Rscript -e "shinyelectron::export('app', destdir = 'build')"

      - name: Upload to Release
        uses: softprops/action-gh-release@v3
        with:
          files: build/electron-app/dist/*
```

See the [GitHub Actions
vignette](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/github-actions.md)
for the full template.

## Next steps

- [Configuration](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/configuration.md):
  full reference for `_shinyelectron.yml`.
- [GitHub
  Actions](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/github-actions.md):
  the CI template that ships releases.
- [Customizations](https://r-pkg.thecoatlessprofessor.com/shinyelectron/articles/customizations.md):
  splash screen, system tray, application menu.

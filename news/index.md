# Changelog

## shinyelectron (development version)

### New features

- The launcher and the startup, progress and error screens now take
  their colours and font from `_brand.yml`
  ([\#76](https://github.com/coatless-rpkg/shinyelectron/issues/76)).

- A Bootswatch theme named under `defaults: shiny: theme: preset` in
  `_brand.yml` fills in the colours and font the brand leaves out
  ([\#76](https://github.com/coatless-rpkg/shinyelectron/issues/76)).

- In a suite, each app’s own `_brand.yml` sets its launcher card and
  startup screens
  ([\#76](https://github.com/coatless-rpkg/shinyelectron/issues/76)).

- Bioconductor packages now work with no setup.
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  find a package that is not on `dependencies.r.repos` on the
  Bioconductor release for the app’s R, and every runtime strategy
  installs it from there. `system` apps choose the release for each
  user’s R at first launch
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- New `dependencies.r.bioconductor` pins a Bioconductor release, such as
  `"3.24"`, or turns the lookup off with `false`
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now checks a multi-app suite from its root, with a result for each app
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- `container` apps without `container.image` now get an image of their
  own, named after the app, and rebuild it when an update changes the
  app’s packages
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

### Minor improvements and fixes

- The splash and preloader now show while a shinylive app starts, in
  place of shinylive’s own white loading page
  ([\#77](https://github.com/coatless-rpkg/shinyelectron/issues/77)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now warn about `splash` and `preloader` settings in `_brand.yml`,
  since they belong in `_shinyelectron.yml`
  ([\#77](https://github.com/coatless-rpkg/shinyelectron/issues/77)).

- `splash.background`, `splash.text_color` and `preloader.background`
  must now be CSS colours. Any other value is left out with a warning,
  since it could break the startup page
  ([\#76](https://github.com/coatless-rpkg/shinyelectron/issues/76)).

- Bioconductor addresses in `dependencies.r.repos` now follow the
  release for the app’s R
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now also check the packages that the app’s packages need
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- The error for a package that cannot be found now shows the
  `_shinyelectron.yml` lines that add its source, such as its r-universe
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now find the packages of an app in a folder that an enclosing git
  repository ignores
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now fails on every dependency error that stops
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- First-launch installs in `auto-download` and `system` apps are faster:
  they skip suggested packages, download the repository indexes once,
  and install each package once
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- First-launch installs now build a package from source when it has no
  ready-made build, so they also work with Homebrew’s R on macOS
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- First-launch installs now update an installed package that another
  package needs in a newer version
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- First-launch installs now stop with R’s own error when a package does
  not install or load, instead of the app failing when it opens
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- `auto-download` apps now retry a runtime download that stalls or loses
  its connection, up to three tries in all
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- `bundled` builds now stop when any package the app needs fails to
  install
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- A `container` app whose container stops before the app is ready now
  fails at once, with the container’s last log lines
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- A `container` app whose image cannot be built or pulled now shows the
  error screen instead of staying on the progress screen
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- Quitting a `container` app now removes its container
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- `container` images now install Bioconductor packages from Posit
  Package Manager’s ready-made Linux builds
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- A suite’s `container` image now holds the packages of all its
  container apps
  ([\#74](https://github.com/coatless-rpkg/shinyelectron/issues/74)).

- The troubleshooting guide is now two articles, one for app users and
  one for developers
  ([\#73](https://github.com/coatless-rpkg/shinyelectron/issues/73)).

## shinyelectron 0.3.0

CRAN release: 2026-12-03

### Breaking changes

- shinyelectron now requires R 4.5.0 or newer, though `system` apps
  still run with R 4.4.0 or newer on users’ machines
  ([\#22](https://github.com/coatless-rpkg/shinyelectron/issues/22),
  [\#26](https://github.com/coatless-rpkg/shinyelectron/issues/26)).

- Installer file names now come from the app slug and always include the
  architecture, as in `my-app-1.0.0-arm64.dmg`,
  `my-app-Setup-1.0.0-x64.exe`, and `my-app-1.0.0-x86_64.AppImage`.
  Update release scripts that look for the old names
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- The installed app now takes its name from `app_name`, or from
  `app.name` when `app_name` is not given, instead of from the slug.
  Existing installs still update, but on macOS delete the old
  `<slug>.app` by hand
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now builds for `build.platforms` and `build.architectures`, which were
  ignored before, for single apps and suites alike. The `platform` and
  `arch` arguments each override their own list. Remove `platforms` from
  a `bundled` configuration copied from the guides, and the
  `platforms: mac` that earlier versions of
  [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  wrote on Windows or Linux
  ([\#46](https://github.com/coatless-rpkg/shinyelectron/issues/46)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now stops early when a target is `mac` on a machine that is not a Mac,
  when a target platform or architecture is invalid, or when a `bundled`
  or `auto-download` build has more than one target.
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  reports the same problems
  ([\#46](https://github.com/coatless-rpkg/shinyelectron/issues/46)).

- The `logging` section now takes effect, and wins with a
  `shinyelectron_logging_conflict` warning when `app.log_dir` or
  `app.log_level` sets a different value. Remove any
  `log_dir: "/var/log/my-app"` copied from an older Configuration Guide,
  since the app usually cannot write there
  ([\#27](https://github.com/coatless-rpkg/shinyelectron/issues/27)).

- Node.js 22.12.0 or newer is required to build.
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md)
  now stop with a message on an older Node.js
  ([\#52](https://github.com/coatless-rpkg/shinyelectron/issues/52),
  [\#58](https://github.com/coatless-rpkg/shinyelectron/issues/58)).

- Links to other sites now open in the user’s default browser instead of
  replacing the app in its window
  ([\#53](https://github.com/coatless-rpkg/shinyelectron/issues/53)).

- Links to schemes other than `http`, `https` and `mailto` are now
  blocked, so `tel:` and custom app links no longer reach the operating
  system
  ([\#53](https://github.com/coatless-rpkg/shinyelectron/issues/53)).

- End users of a macOS app now need macOS 13 or newer, since Electron 44
  ([\#52](https://github.com/coatless-rpkg/shinyelectron/issues/52)).

- Launching an app that is already running now focuses its window
  instead of starting a second copy
  ([\#54](https://github.com/coatless-rpkg/shinyelectron/issues/54)).

- The default R is no longer a fixed version. Exports now use the newest
  portable R unless `dependencies.r.version` is set, and fall back to
  the built-in version when offline
  ([\#62](https://github.com/coatless-rpkg/shinyelectron/issues/62)).

### New features

- New `app.description`, `app.author`, `app.homepage`, and
  `app.copyright` settings fill the installer metadata and Help \>
  About. `app.homepage` must start with `http://` or `https://`, and a
  `$` in the app name, description, author, or copyright stops a Windows
  build
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- Help \> About offers Check for Updates on Windows and Linux when
  auto-updates are on
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- New `installer.allow_to_change_installation_directory` lets Windows
  users choose the installation folder. It needs
  `installer.one_click: false`, or the build stops
  ([\#30](https://github.com/coatless-rpkg/shinyelectron/issues/30)).

- New `installer.per_machine` installs the Windows app for all users,
  which needs administrator rights
  ([\#30](https://github.com/coatless-rpkg/shinyelectron/issues/30)).

- New `dependencies.r.local_packages` installs R packages from source
  directories or `.tar.gz` files into a `bundled` build, and stops the
  build if one fails to load
  ([\#32](https://github.com/coatless-rpkg/shinyelectron/issues/32)).

- New `dependencies.r.prune`, on by default, leaves package test suites
  and R’s own tests, manuals, and news files out of bundled R builds
  ([\#31](https://github.com/coatless-rpkg/shinyelectron/issues/31)).

- New `lifecycle.startup_timeout` sets how many milliseconds an app
  waits for its server to start. The default is three minutes, up from
  one minute for R and Python apps and two for containers
  ([\#29](https://github.com/coatless-rpkg/shinyelectron/issues/29)).

- Help \> Resource Usage opens a window with the app’s uptime and the
  CPU and memory used by its window and by its R or Python server or
  container
  ([\#63](https://github.com/coatless-rpkg/shinyelectron/issues/63)).

- [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md)
  gains `update_version`, which runs the app against a local update feed
  offering that version, so the update check can be tried without
  publishing a release
  ([\#64](https://github.com/coatless-rpkg/shinyelectron/issues/64)).

- [`enable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/enable_auto_updates.md)
  now accepts `provider = "generic"` with a `url`, so an app can update
  from any static HTTP server. An `http://` address warns unless it is
  `localhost` or `127.0.0.1`
  ([\#64](https://github.com/coatless-rpkg/shinyelectron/issues/64)).

### Minor improvements and fixes

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now warn when the Electron version an app will use is out of support,
  which means more than two major versions behind the newest. The check
  is skipped when the registry cannot be reached
  ([\#57](https://github.com/coatless-rpkg/shinyelectron/issues/57)).

- Packaged apps can no longer be run as Node.js with
  `ELECTRON_RUN_AS_NODE`, take options from `NODE_OPTIONS`, or accept a
  debugger with `--inspect`
  ([\#56](https://github.com/coatless-rpkg/shinyelectron/issues/56)).

- The control actions of the startup and launcher pages are now accepted
  only from those pages, not from the app
  ([\#53](https://github.com/coatless-rpkg/shinyelectron/issues/53)).

- Browser permissions such as camera, microphone and location are now
  granted only while the window shows the app
  ([\#53](https://github.com/coatless-rpkg/shinyelectron/issues/53)).

- A crashed app window now shows an error screen instead of staying
  blank, and Retry brings the app back without restarting a server that
  still answers
  ([\#55](https://github.com/coatless-rpkg/shinyelectron/issues/55)).

- An unexpected error in the app shell now stops the app’s process or
  container before the shell exits, instead of leaving it running
  ([\#55](https://github.com/coatless-rpkg/shinyelectron/issues/55)).

- Apps now build with Electron 45.5.0, electron-builder 26.18.0,
  electron-updater 6.8.11, and electron-log 5.4.4, and bundle R 4.6.2
  and Python 3.14.10
  ([\#52](https://github.com/coatless-rpkg/shinyelectron/issues/52)).

- `dependencies.python.version: "latest"` now gives the newest Python in
  the release
  ([\#52](https://github.com/coatless-rpkg/shinyelectron/issues/52)).

- The update notice logs a warning when the system cannot show it, which
  on macOS happens when the app is not signed
  ([\#52](https://github.com/coatless-rpkg/shinyelectron/issues/52)).

- [`read_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_config.md)
  and
  [`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md)
  now stop when updates are enabled with `provider: s3`, which is not
  supported yet, instead of failing later in the build
  ([\#64](https://github.com/coatless-rpkg/shinyelectron/issues/64)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now stops early, and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  fails, when an R app uses a package that is not on
  `dependencies.r.repos`, such as one installed from GitHub. Add the
  package’s repository, such as an r-universe, to
  `dependencies.r.repos`, or for a `bundled` build list the package
  under `dependencies.r.local_packages`. `shinylive` apps are not
  checked, and a repository that cannot be reached warns about the
  packages it left unchecked
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- `container` images now install R packages from the non-CRAN
  repositories in `dependencies.r.repos`, such as an r-universe, as well
  as from CRAN
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- Bundled R builds now install packages with the portable R’s own
  startup files. `R_ENVIRON` and `R_PROFILE`, which could make binary
  packages crash on macOS, are ignored, as is a project `.Rprofile` or
  `.Renviron` such as renv’s. `~/.Rprofile` and `~/.Renviron` still
  apply
  ([\#35](https://github.com/coatless-rpkg/shinyelectron/issues/35)).

- Python apps now install the versions their requirements give, with
  their environment markers, so `pandas==2.2.3` no longer installs the
  newest `pandas`. At launch, `system` and `auto-download` apps keep a
  package that is already installed at its version
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- `requirements.txt` files from `pip-compile` or
  `uv export --no-emit-project` are now read, with their hashes dropped.
  `uv.lock` is not read, so convert it with
  `uv export --no-hashes --no-dev --no-emit-project -o requirements.txt`
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now stops, and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  fails, when a Python requirement, an `-e` line, or a
  `[tool.uv.sources]` entry takes a package from a URL, a git
  repository, a path, or a uv workspace. Before, the app installed the
  PyPI package of the same name, or nothing. `shinylive` apps are not
  checked, nor is an app that sets `dependencies.auto_detect` to `false`
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now stops when the apps of a `bundled` Python suite pin one package to
  different versions, since they share one Python library
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now warns that it does not read pip options in `requirements.txt` or
  `[tool.uv.sources]` entries that point at a uv index
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- `dependencies.python.index_urls` now uses every URL, the first as the
  main index and the rest as extra ones, and `container` images use it
  instead of PyPI
  ([\#49](https://github.com/coatless-rpkg/shinyelectron/issues/49)).

- `pyproject.toml` dependencies after an entry with extras, such as
  `"uvicorn[standard]>=0.30"`, are no longer dropped, and single-quoted
  entries are now read
  ([\#41](https://github.com/coatless-rpkg/shinyelectron/issues/41)).

- Versions in parentheses, such as `"shiny (>=1.0)"` as Poetry 2 writes
  them, are now read in `pyproject.toml` and `requirements.txt`. Before,
  none of the app’s Python packages were installed
  ([\#41](https://github.com/coatless-rpkg/shinyelectron/issues/41)).

- Only the `dependencies` of the `[project]` table in `pyproject.toml`
  are now read, and an empty list gives a warning
  ([\#41](https://github.com/coatless-rpkg/shinyelectron/issues/41)).

- Unknown keys in `_shinyelectron.yml`, such as `window.widht`, now give
  a `shinyelectron_unknown_config_key` warning. `nodejs.auto_install`,
  which has no effect yet, is one of them, and
  [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md)
  no longer suggests it
  ([\#27](https://github.com/coatless-rpkg/shinyelectron/issues/27)).

- `installer.one_click`,
  `installer.allow_to_change_installation_directory`,
  `installer.per_machine`, and `dependencies.r.prune` now take only
  `true` or `false`. A quoted `"true"`, `"false"`, `"yes"`, or `"no"` is
  read with a warning, and anything else stops the build
  ([\#30](https://github.com/coatless-rpkg/shinyelectron/issues/30),
  [\#31](https://github.com/coatless-rpkg/shinyelectron/issues/31)).

- [`read_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_config.md)
  now stops when any other true/false setting, such as
  `updates.enabled`, holds anything else. Before, a quoted `"yes"` could
  turn on only part of a feature, and a quoted `"false"` could turn one
  on ([\#66](https://github.com/coatless-rpkg/shinyelectron/issues/66)).

- `lifecycle.startup_timeout` and `lifecycle.shutdown_timeout` now fall
  back to the default with a warning unless they are whole numbers from
  1000 to 2147483647
  ([\#29](https://github.com/coatless-rpkg/shinyelectron/issues/29)).

- Paths in `_shinyelectron.yml` now resolve against the app directory,
  or the suite root, instead of the working directory. A suite’s
  launcher now shows each app’s icon
  ([\#38](https://github.com/coatless-rpkg/shinyelectron/issues/38)).

- A missing app icon now stops
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and fails
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md),
  and other missing files, such as `splash.image`, give a warning
  ([\#38](https://github.com/coatless-rpkg/shinyelectron/issues/38)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  now shows the app’s slug and stops early when `app.slug` is invalid or
  no slug can be made. When `app_name` has no ASCII letters or digits,
  the slug comes from the directory name.
  [`show_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/show_config.md)
  no longer fails on a non-ASCII `app.name`
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md)
  and
  [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  now write `app.slug`, and
  [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md)
  warns when the file it replaces gave a different slug
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  now asks for a single platform for `bundled` and `auto-download` apps,
  and writes `build.platforms` only when you name platforms
  ([\#46](https://github.com/coatless-rpkg/shinyelectron/issues/46)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md),
  [`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md),
  [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md),
  and
  [`show_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/show_config.md)
  now use the directory’s name for the app when the app directory is
  `"."` or `".."`. When it is a symbolic link,
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md),
  [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md),
  and
  [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  take the slug from the link’s name, as
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  does
  ([\#45](https://github.com/coatless-rpkg/shinyelectron/issues/45)).

- The app icon now reaches every platform that can use it, where before
  a PNG icon reached only Linux. A platform gets the default icon and a
  warning when the icon is an `.ico` (outside Windows) or is under
  512x512 pixels for macOS or 256x256 for Windows. A `tray.icon` named
  `icon.png` no longer replaces a PNG app icon
  ([\#47](https://github.com/coatless-rpkg/shinyelectron/issues/47)).

- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now warn about unused `icons` entries. A single export uses its first
  target’s entry for every platform, so export each platform separately
  to give it its own icon
  ([\#47](https://github.com/coatless-rpkg/shinyelectron/issues/47)).

- The system tray now falls back to the app icon, then to a built-in
  icon, instead of showing a blank icon.
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  gives a `shinyelectron_tray_icon_unsupported` warning when a target
  platform cannot read the tray icon. Set `tray.icon` to a PNG to avoid
  it ([\#42](https://github.com/coatless-rpkg/shinyelectron/issues/42)).

- `installer.license_file` now shows as the Windows installer’s license
  page instead of failing every build, and
  [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  reports a missing one
  ([\#30](https://github.com/coatless-rpkg/shinyelectron/issues/30)).

- [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  now fails on the configuration errors that stop
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  instead of listing them as warnings
  ([\#30](https://github.com/coatless-rpkg/shinyelectron/issues/30)).

- `signing.win.certificate_file` no longer makes signed builds fail on
  every platform with electron-builder 26
  ([\#37](https://github.com/coatless-rpkg/shinyelectron/issues/37)).

- The Windows signing checks now follow electron-builder’s lookup order,
  so setting only the `WIN_CSC_*` variables no longer gives a warning,
  and setting one to an empty value does
  ([\#37](https://github.com/coatless-rpkg/shinyelectron/issues/37)).

- `signing.mac.team_id` is now passed to electron-builder, so notarizing
  with an Apple ID works when the team ID is set only in
  `_shinyelectron.yml`. An `APPLE_TEAM_ID` that is already set still
  takes precedence
  ([\#44](https://github.com/coatless-rpkg/shinyelectron/issues/44)).

- `export(sign = TRUE)` and `app_check(sign = TRUE)` now check
  credentials even when `signing.sign` is off, and accept an App Store
  Connect API key or `APPLE_KEYCHAIN_PROFILE`
  ([\#44](https://github.com/coatless-rpkg/shinyelectron/issues/44)).

- R and Python apps with a slow UI no longer fail to start, and an app
  that crashes or exits while starting shows its error at once
  ([\#29](https://github.com/coatless-rpkg/shinyelectron/issues/29)).

- An app that does not start in time now stops only its own process or
  container, and going back to the launcher cancels a start in progress
  ([\#29](https://github.com/coatless-rpkg/shinyelectron/issues/29)).

- Restarting to install an update now waits for the app’s process or
  container to exit, and a dialog asks the user to restart the app if
  the install fails. Esc in the Update Ready dialog now means Later
  ([\#29](https://github.com/coatless-rpkg/shinyelectron/issues/29)).

- Restart in the update notice no longer freezes a Windows app that runs
  R or Python on the user’s machine
  ([\#68](https://github.com/coatless-rpkg/shinyelectron/issues/68)).

- With `updates.auto_download` on, the update notification now says the
  update is downloading
  ([\#33](https://github.com/coatless-rpkg/shinyelectron/issues/33)).

- Settings with quotes or backslashes, such as “Children’s Dashboard”,
  no longer break the generated app, and dialogs and the tray tooltip
  show `&` instead of `&amp;`
  ([\#28](https://github.com/coatless-rpkg/shinyelectron/issues/28)).

- A suite’s launcher no longer breaks when an app name or description
  contains `<!--` followed by `<script>`
  ([\#28](https://github.com/coatless-rpkg/shinyelectron/issues/28)).

- Closing a suite from its launcher no longer asks to confirm after an
  app has been opened and left
  ([\#66](https://github.com/coatless-rpkg/shinyelectron/issues/66)).

- Help \> Documentation now appears only when `menu.help_url` is set,
  and opens URLs with query strings correctly
  ([\#28](https://github.com/coatless-rpkg/shinyelectron/issues/28)).

- shinyelectron now imports rlang, so its errors and warnings no longer
  turn into “there is no package called ‘rlang’”
  ([\#26](https://github.com/coatless-rpkg/shinyelectron/issues/26)).

- [`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md)
  and the other `sitrep_*()` functions no longer report Node.js, npm, or
  Python as missing when withr is not installed
  ([\#34](https://github.com/coatless-rpkg/shinyelectron/issues/34)).

- The Security Considerations guide gains a section on secrets and
  per-user credentials
  ([\#36](https://github.com/coatless-rpkg/shinyelectron/issues/36)).

- Diagrams in the installed vignettes no longer show as broken images in
  dark mode, and the vignettes gain an Auto, Light, and Dark theme
  switch. The dark GitHub Actions and multi-app suite diagrams now show
  their labels
  ([\#50](https://github.com/coatless-rpkg/shinyelectron/issues/50)).

## shinyelectron 0.2.1

CRAN release: 2026-08-07

- Examples for functions that install a runtime, launch an app, or clear
  the cache now run only in interactive sessions.

- The Download Prebuilt Demos guide moved from a bundled vignette to the
  package website, and outdated external documentation links were
  refreshed.

- [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  now requires the `appdir` argument instead of defaulting to the
  working directory.

## shinyelectron 0.2.0

This release grows shinyelectron from an R shinylive exporter into a
general Shiny-to-desktop toolkit, adding Python apps, five runtime
strategies, and multi-app suites.

### Breaking changes

- `app_type` now takes only `"r-shiny"`, `"py-shiny"`, or `NULL`
  (autodetected), and shinylive is a `runtime_strategy` rather than an
  app type. The old `"r-shinylive"` and `"py-shinylive"` values still
  work with a deprecation warning and will be removed in a future
  release.

### New features

- Python Shiny apps are supported alongside R. `app_type` autodetects
  `"r-shiny"` or `"py-shiny"` from `appdir`, so
  `export(appdir, destdir)` works with no other arguments.
- `runtime_strategy` selects how an app runs, and all five strategies
  work with both languages: `shinylive` (the default; compiled to
  WebAssembly and run offline in the browser), `bundled` (embeds a
  portable R or Python runtime), `system` (uses an installed
  interpreter), `auto-download` (fetches the runtime on first launch),
  and `container` (runs in Docker or Podman).
- Multi-app suites bundle several apps into one Electron shell with a
  launcher. An `apps` array in `_shinyelectron.yml` lists them, and each
  app can set its own `runtime_strategy`.
- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  and
  [`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md)
  gain a `sign` argument for macOS signing and notarization and Windows
  Authenticode, driven by the usual `CSC_*` and `APPLE_*` environment
  variables.
- [`enable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/enable_auto_updates.md),
  [`disable_auto_updates()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/disable_auto_updates.md),
  and
  [`check_auto_update_status()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_auto_update_status.md)
  manage electron-updater configuration.
- [`install_r_portable()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/install_r_portable.md),
  [`install_python_standalone()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/install_python_standalone.md),
  and
  [`install_nodejs()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/install_nodejs.md)
  download and cache portable runtimes, and
  [`cache_dir()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_dir.md),
  [`cache_info()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_info.md),
  and
  [`cache_remove()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/cache_remove.md)
  inspect and prune the cache.
- `dependencies.r.version`, `dependencies.python.version`, and
  `dependencies.electron.version` pin the versions a build uses; each
  accepts `null`, `"latest"`, or an exact version.
- App dependencies are detected automatically for native, bundled, and
  container builds, from
  [`library()`](https://rdrr.io/r/base/library.html) and
  [`require()`](https://rdrr.io/r/base/library.html) calls for R and
  `requirements.txt` or `pyproject.toml` for Python.
- A configurable lifecycle splash and preloader report startup progress,
  and a system tray and application menu are set through
  `_shinyelectron.yml`.
- The Electron shell streams the renderer console (webR, Pyodide, and
  Shiny output) into the app log, so browser-side messages and errors
  appear alongside the main-process logs.
- [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
  validates an app before building,
  [`wizard()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/wizard.md)
  generates a config interactively,
  [`show_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/show_config.md)
  prints the merged configuration, and
  [`available_examples()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/available_examples.md)
  and
  [`example_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/example_app.md)
  browse the bundled demos.
- [`app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_dependencies.md)
  reports the R or Python packages a Shiny app or multi-app suite uses,
  which helps install an app’s dependencies before a shinylive build.
- Apps can supply a Posit `_brand.yml` for theming.
- Prebuilt demo installers are published for every strategy and
  platform, listed in the new Download Prebuilt Demos article.

### Minor improvements and fixes

- The `runtime_strategy` argument overrides a suite’s
  `build.runtime_strategy` for apps that set no per-app strategy, so a
  suite built as `shinylive` really is shinylive rather than falling
  back to the config default.
- A `_brand.yml` that names palette colors (for example `primary: plum`)
  resolves those references before theming the shell.
- Error screens allow selecting and copying the message and log details.
- Building with the shinylive strategy checks that the app’s R packages
  are installed and names any that are missing, since
  [`shinylive::export()`](https://posit-dev.github.io/r-shinylive/reference/export.html)
  compiles the WebAssembly bundle from installed packages.
- [`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md)
  refuses to overwrite protected directories such as `~`, `/`, and
  [`R.home()`](https://rdrr.io/r/base/Rhome.html).
- [`convert_shiny_to_shinylive()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/convert_shiny_to_shinylive.md)
  removes its temporary copy on every exit path.
- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  cleans up partial output when a build fails, so a retry no longer
  needs `overwrite = TRUE`, for single apps and multi-app suites alike.
- [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  no longer aborts or deletes a finished build when a `run_after` or
  `open_after` step fails; those steps now only warn.
- [`init_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/init_config.md)
  escapes app names so the generated YAML round-trips, and `build.type`
  may be omitted and autodetected.
- [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md)
  reports the real exit code and stderr on failure and returns `NULL`
  when interrupted.
- [`sitrep_shinyelectron()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/sitrep_shinyelectron.md)
  also checks the Python shinylive CLI and shiny package.
- Directory copying keeps consistent cross-platform semantics on
  Windows.
- Python subprocesses start without `LD_LIBRARY_PATH`, fixing a Linux
  `No module named shinylive` error.
- Portable runtimes extract with the system `tar` on macOS and Linux and
  bsdtar on Windows, handling archives R’s internal tar cannot read.
- Native apps bind to an OS-assigned free port to avoid collisions, and
  native startup failures surface in the lifecycle splash.
- The `system` strategy checks for R \>= 4.4.0 or Python \>= 3.9.0 and
  fails with an actionable message.
- Invalid configuration values warn and fall back to defaults instead of
  aborting later in the build.
- Configuration keys that were never read (`splash.width`,
  `splash.height`, `preloader.enabled`, `lifecycle.splash_min_duration`)
  are removed, and `menu.template` accepts only `"default"` and
  `"minimal"`.
- Downloaded runtimes are verified against upstream SHA-256 checksums
  before extraction.
- Vignettes cover getting started, configuration, runtime strategies,
  multi-app suites, code signing, containers, security, and
  auto-updates.

## shinyelectron 0.1.0

- Initial release with `r-shinylive` support.
- Export R Shiny apps as standalone Electron desktop applications via
  WebR.
- Cross-platform builds for macOS, Windows, and Linux.
- Node.js local installation and management.
- Configuration via `_shinyelectron.yml`.
- Automatic updates via `electron-updater`.

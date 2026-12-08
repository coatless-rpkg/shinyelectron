# Check Shiny Application Readiness for Export

Validates that a Shiny application can be built as an Electron app.
Checks app structure, configuration, build targets, runtime
availability, dependencies, and signing credentials. Reports issues
without aborting.

## Usage

``` r
app_check(
  appdir = ".",
  app_type = NULL,
  runtime_strategy = NULL,
  platform = NULL,
  sign = NULL,
  verbose = TRUE
)
```

## Arguments

- appdir:

  Character string. Path to the app directory, or to the root of a
  multi-app suite. Default ".".

- app_type:

  Character string or NULL. App type override. If NULL, reads from
  config or autodetects from files in `appdir`. Not used for a suite,
  whose apps take their type from their `apps` entries and `build.type`,
  as in
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).

- runtime_strategy:

  Character string or NULL. Runtime strategy override. For a suite, the
  strategy of each app that sets none of its own, as in
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).

- platform:

  Character vector or NULL. Target platforms override. If NULL, uses
  `build.platforms` from `_shinyelectron.yml`, then the current
  platform, as
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  does. The architectures come from `build.architectures`, then the
  current architecture.

- sign:

  Logical or NULL. Signing override.

- verbose:

  Logical. Whether to print the report. Default TRUE.

## Value

Invisible list with:

- pass:

  Logical. TRUE if no errors found.

- errors:

  Character vector of fatal issues.

- warnings:

  Character vector of non-fatal issues.

- info:

  Character vector of informational notes.

- apps:

  For a suite only. A list named by app id, with one entry for each app
  whose `apps` entry gives a `path`. Each entry holds the app's `type`
  and `runtime_strategy`, and its own `pass`, `errors`, `warnings` and
  `info`. The top-level `errors`, `warnings` and `info` also hold these,
  each starting with "App" and the app's id.

## Details

Files named in `_shinyelectron.yml`, such as `icon` or `splash.image`,
are looked up relative to `appdir`, as
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
does. A missing icon is an error, because
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on it; other missing files are warnings. So is an icon that a
target platform cannot use, because of its format or the size of its
image, since that platform's build shows the default Electron icon, and
an `icons` entry that the build leaves out, since it gives one icon to
every target platform.

A dependency problem that
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on is an error too: an R package the app uses that is on neither
`dependencies.r.repos` nor the Bioconductor release, a Bioconductor
release that does not suit the app's R, or a Python requirement that
points at a URL, a git repository, or a path. So are
`dependencies.r.local_packages` entries that cannot be read, and any
such entries when no R app uses the `bundled` strategy. Other dependency
problems are warnings.

## Suites

When `appdir` holds a `_shinyelectron.yml` with an `apps` list, it is
the root of a multi-app suite, as for
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).
The check then reports on the suite's configuration first: each entry
needs an `id`, a `name` and a `path`, the ids must differ, the list
needs at least two apps, and the native apps of one language must share
a runtime strategy. The settings that apply to the whole suite, such as
its build targets, icon, signing and slug, are checked once, as for a
single app. Each app is then checked in its own folder with its own type
and runtime strategy: its structure, the runtime it needs, and its
dependencies. The report lists each app's result under its id, and the
check fails when any app fails.

## Examples

``` r
# \donttest{
# Check a bundled example app
app_check(example_app("r"))
#> 
#> ── App Check: demo-single ──────────────────────────────────────────────────────
#> ℹ Config: no _shinyelectron.yml (using defaults)
#> ℹ Type: "r-shiny"
#> ℹ Runtime strategy: "shinylive"
#> ℹ Platform(s): "linux"
#> ℹ Architecture(s): "x64"
#> ✔ App structure: app.R found
#> ✔ Node.js: 24.22.3 + npm 11.19.1
#> ✔ shinylive R package: installed
#> ✔ Dependencies: bslib, shiny
#> ℹ Code signing: "disabled"
#> ℹ Icon: not configured (default Electron icon)
#> ✔ App slug: "demo-single"
#> 
#> ── Result ──
#> 
#> ✔ Ready to build! Run: `export("/home/runner/work/_temp/Library/shinyelectron/demos/demo-single", "output")`

# Check with explicit overrides
app_check(example_app("r"), app_type = "r-shiny", runtime_strategy = "system")
#> 
#> ── App Check: demo-single ──────────────────────────────────────────────────────
#> ℹ Config: no _shinyelectron.yml (using defaults)
#> ℹ Type: "r-shiny"
#> ℹ Runtime strategy: "system"
#> ℹ Platform(s): "linux"
#> ℹ Architecture(s): "x64"
#> ✔ App structure: app.R found
#> ✔ Node.js: 24.22.3 + npm 11.19.1
#> ✔ R: available at /usr/local/bin/Rscript
#> ✔ Dependencies: bslib, shiny
#> ℹ Code signing: "disabled"
#> ℹ Icon: not configured (default Electron icon)
#> ✔ App slug: "demo-single"
#> 
#> ── Result ──
#> 
#> ✔ Ready to build! Run: `export("/home/runner/work/_temp/Library/shinyelectron/demos/demo-single", "output")`
# }
```

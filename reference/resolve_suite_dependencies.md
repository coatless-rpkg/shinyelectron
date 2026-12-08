# Resolve the dependencies of every app in a suite

The Python apps of a suite share one runtime, so they share the
requirements at the suite root (`requirements.txt` or `pyproject.toml`)
when it lists any. An R app, or a Python app in a suite without root
requirements, is read on its own. Shinylive apps manage their own
packages and are skipped, and the suite's requirements are not read when
every Python app is one.

## Usage

``` r
resolve_suite_dependencies(
  appdir,
  app_type,
  config,
  verbose = TRUE,
  platform = NULL
)
```

## Arguments

- appdir:

  Character. The suite root.

- app_type:

  Character. The suite's default app type.

- config:

  List. The suite configuration, with its paths resolved.

- verbose:

  Logical. Whether to report the suite-level packages.

- platform:

  Character or `NULL`. The first target platform, as for
  [`resolve_app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/resolve_app_dependencies.md).

## Value

A list named by app id, each entry `NULL` or as
[`resolve_app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/resolve_app_dependencies.md)
returns.

## Details

Stops when the bundled Python apps pin one package to different
versions, as
[`check_py_pin_conflicts()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_py_pin_conflicts.md)
describes.

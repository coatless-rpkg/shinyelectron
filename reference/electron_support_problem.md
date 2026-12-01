# Describe why the Electron version an export uses is out of support

Electron supports only its newest `ELECTRON_SUPPORTED_MAJORS` major
versions. The newest is looked up with
[`electron_latest_version()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/electron_latest_version.md)
under a five-second timeout, which is restored on exit. The check is
advisory, so it returns `NULL` when the version is `"latest"`, cannot be
read as a version number, or the lookup fails.

## Usage

``` r
electron_support_problem(config)
```

## Arguments

- config:

  Full app configuration list.

## Value

A single sentence, or `NULL` when there is no problem to report.

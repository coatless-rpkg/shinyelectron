# Query Linux system package names for a set of R packages

Resolves the distribution system packages required by `pkgs` and their
recursive dependencies using the Posit Package Manager
system-requirements service. Returns `character(0)` on any failure so
callers degrade gracefully (a user can still name packages via
`dependencies.system_packages`).

## Usage

``` r
query_sysreqs(
  pkgs,
  distribution = "ubuntu",
  release = "24.04",
  bioc_release = NULL
)
```

## Arguments

- pkgs:

  Character vector of R package names.

- distribution:

  Linux distribution, e.g. `"ubuntu"` or `"redhat"`.

- release:

  Distribution release, e.g. `"24.04"` or `"9"`.

- bioc_release:

  Bioconductor release, such as `"3.24"`, whose packages are among
  `pkgs`, or `NULL` when the app uses no Bioconductor packages.

## Value

Character vector of system package names (sorted, de-duplicated).

## Details

Queried over HTTP directly rather than through
[`pak::pkg_sysreqs()`](https://pak.r-lib.org/reference/pkg_sysreqs.html),
whose resolver returns an empty mapping in common configurations even
when the underlying data is available.

Package Manager rejects a whole query that names one package it does not
know, and its CRAN and Bioconductor sources each know only their own
packages. With `bioc_release`, the packages on that Bioconductor release
are asked of the Bioconductor source, and the rest of CRAN. The
Bioconductor source does not include the CRAN packages that Bioconductor
packages need, so those are added to the CRAN query. When the service
rejects that query, CRAN is asked again for the app's own CRAN packages,
but not when the service could not be reached at all.

# Resolve application dependencies

Top-level function that detects, merges, and returns the final list of
package dependencies for an app. Called from export() for native app
types.

## Usage

``` r
resolve_app_dependencies(
  appdir,
  app_type,
  runtime_strategy,
  config,
  platform = NULL
)
```

## Arguments

- appdir:

  Character string. Path to the app directory.

- app_type:

  Character string. The app type (`"r-shiny"` or `"py-shiny"`).

- runtime_strategy:

  Character string. The resolved runtime strategy. Returns NULL when
  `"shinylive"`, since shinylive manages its own deps.

- config:

  List. The effective configuration.

- platform:

  Character or `NULL`. The first target platform, whose newest portable
  R the app uses when `dependencies.r.version` sets none. `NULL` for the
  build machine.

## Value

List with `packages`, `language`, `repos` and `bioconductor` (the
release the check chose, or `NULL`), or for Python `requirements` and
`index_urls`; NULL for the shinylive strategy.

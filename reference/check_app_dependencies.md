# Check an app's dependencies for [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

Check an app's dependencies for
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

## Usage

``` r
check_app_dependencies(
  appdir,
  app_type,
  runtime_strategy,
  config,
  verbose,
  resolve = NULL,
  platform = NULL
)
```

## Arguments

- appdir:

  Character. The app directory.

- app_type:

  Character. `"r-shiny"` or `"py-shiny"`.

- runtime_strategy:

  Character. The app's runtime strategy.

- config:

  List. The configuration.

- verbose:

  Logical. Whether to print the result.

- resolve:

  Function of no arguments that resolves the app's dependencies, as
  [`resolve_app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/resolve_app_dependencies.md)
  does. A suite passes one that resolves them as
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
  does for that app of the suite.

- platform:

  Character or `NULL`. The first target platform, whose newest portable
  R the app uses when `dependencies.r.version` sets none, as in
  [`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md).

## Value

A list of the `errors`, `warnings` and `info` found, and `deps`, the
resolved dependencies or `NULL`.

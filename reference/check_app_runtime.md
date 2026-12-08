# Check the runtime and tooling an app needs for [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

A `system` app needs R, or Python with Shiny for Python, on this
computer; a `container` app needs a container engine, whose absence is a
warning; a `shinylive` app needs the shinylive package of its language.

## Usage

``` r
check_app_runtime(app_type, runtime_strategy, config, verbose)
```

## Arguments

- app_type:

  Character. `"r-shiny"` or `"py-shiny"`.

- runtime_strategy:

  Character. The app's runtime strategy.

- config:

  List. The configuration.

- verbose:

  Logical. Whether to print the result.

## Value

A list of the `errors`, `warnings` and `info` found.

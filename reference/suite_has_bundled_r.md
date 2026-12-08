# Whether a suite has an R app that uses the bundled strategy

Local R packages go into the bundled R library that such an app has, so
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on `dependencies.r.local_packages` in a suite without one.

## Usage

``` r
suite_has_bundled_r(config)
```

## Arguments

- config:

  List. The suite configuration.

## Value

Logical.

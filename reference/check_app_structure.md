# Check an app's structure for [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

Check an app's structure for
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

## Usage

``` r
check_app_structure(appdir, app_type, verbose)
```

## Arguments

- appdir:

  Character. The app directory.

- app_type:

  Character. `"r-shiny"` or `"py-shiny"`.

- verbose:

  Logical. Whether to print the result.

## Value

A list of the `errors`, `warnings` and `info` found.

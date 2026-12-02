# Abort unless a version can be offered by a development update feed

Accepts one string of three numbers separated by dots, such as
`"2.0.0"`, and nothing else: no leading `v`, no pre-release part, no
`NA`.

## Usage

``` r
check_update_version(version)
```

## Arguments

- version:

  Value given as `update_version` to
  [`run_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/run_electron_app.md).

## Value

`version`, invisibly.

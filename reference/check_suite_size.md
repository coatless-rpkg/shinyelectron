# Stop on a suite of one app

An `apps:` list of one entry is not a suite.
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on it rather than building the single app at the suite root, which
would ignore the entry and usually stop later with a confusing error.

## Usage

``` r
check_suite_size(config)
```

## Arguments

- config:

  List. Configuration.

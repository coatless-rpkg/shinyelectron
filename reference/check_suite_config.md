# Check a suite's apps list for [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

Reports what
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
stops on before it builds any app of a suite: a list of one app, an
entry without an `id`, `name` or `path`, two entries with one id, and
native apps of one language with different runtime strategies.

## Usage

``` r
check_suite_config(config, verbose)
```

## Arguments

- config:

  List. The suite configuration, with its paths resolved.

- verbose:

  Logical. Whether to print the result.

## Value

A list of the `errors`, `warnings` and `info` found.

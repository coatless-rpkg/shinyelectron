# Run a build call without repeating the `http://` address warning

[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
wraps its call to
[`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md)
or
[`build_multi_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_multi_app.md)
in this, since its
[`read_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_config.md)
has already given the warning. Only that warning class is muffled.

## Usage

``` r
without_repeated_update_url_warning(expr)
```

## Arguments

- expr:

  The build call.

## Value

The value of `expr`.

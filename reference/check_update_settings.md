# Check the update settings a build will use

Only while `updates.enabled` is true: the generic provider needs a
usable address
([`check_generic_update_url()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_generic_update_url.md)),
and the S3 provider stops, since the build does not support it yet.
Called from three places: by
[`validate_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/validate_config.md),
so for every
[`read_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_config.md);
by
[`build_electron_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_electron_app.md);
and by
[`build_multi_app()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/build_multi_app.md).
The two build functions take a configuration list that may not have come
through
[`read_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_config.md),
and check it before any output is deleted.
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
has already read the configuration, so it muffles the second `http://`
warning from its build call.

## Usage

``` r
check_update_settings(config)
```

## Arguments

- config:

  List. The configuration, or `NULL`.

## Value

`config`, invisibly. Aborts with class
`shinyelectron_invalid_update_url` or
`shinyelectron_unsupported_update_provider`, and warns with class
`shinyelectron_insecure_update_url`.

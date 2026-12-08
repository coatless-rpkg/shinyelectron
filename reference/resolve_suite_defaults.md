# Resolve a suite's default app type and runtime strategy

The type and runtime strategy that a suite gives its apps that set none,
as
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
and
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
read them: `build.type`, which may be a legacy type, and the
`runtime_strategy` argument, else `build.runtime_strategy`.

## Usage

``` r
resolve_suite_defaults(config, runtime_strategy = NULL)
```

## Arguments

- config:

  List. The suite configuration.

- runtime_strategy:

  Character string or NULL. The runtime strategy argument, which
  replaces `build.runtime_strategy`.

## Value

List with `app_type` and `runtime_strategy`.

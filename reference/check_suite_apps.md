# Check each app of a suite for [`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)

Checks each app whose `apps` entry gives a `path`, in its own folder
with its own type and runtime strategy: its structure, the runtime and
tooling it needs, and its dependencies, which are resolved as
[`export()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/export.md)
resolves them for a suite. An entry without an `id` gets no dependency
check, since that needs the id;
[`check_suite_config()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_suite_config.md)
reports the missing id. The bundled Python apps must not pin one package
to different versions.

## Usage

``` r
check_suite_apps(appdir, suite_type, config, verbose, platform = NULL)
```

## Arguments

- appdir:

  Character. The suite root.

- suite_type:

  Character. The suite's default app type.

- config:

  List. The suite configuration, with its paths resolved and
  `build.runtime_strategy` set to the suite's default strategy.

- verbose:

  Logical. Whether to print the result.

- platform:

  Character or `NULL`. The first target platform, as for
  [`check_app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_app_dependencies.md).

## Value

A list of the `errors`, `warnings` and `info` found, each starting with
"App" and the app's id, and `apps`, each app's own result, named by id.

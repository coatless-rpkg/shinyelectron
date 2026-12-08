# The requirement specs of a suite's bundled Python apps

The bundled Python apps of a suite share one library, so
[`check_py_pin_conflicts()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/check_py_pin_conflicts.md)
compares their pins.

## Usage

``` r
suite_py_pin_specs(apps, deps, types, strategies)
```

## Arguments

- apps:

  List. The suite's `apps` entries.

- deps:

  List. Each app's dependencies, as
  [`resolve_app_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/resolve_app_dependencies.md)
  returns them, or `NULL`, in the order of `apps`.

- types, strategies:

  Character vectors. Each app's type and runtime strategy, in the order
  of `apps`.

## Value

A list with the specs of each bundled Python app whose dependencies are
given, named by the app's name, or by its id when its name is not one
piece of text, as in an entry
[`app_check()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/app_check.md)
reports.

# Stop when apps pin one Python package to different versions

The apps of a bundled suite share one Python library, and pip installs
none of their packages when two exact pins of a package disagree. Pins
under different environment markers are left to pip, since both can
hold.

## Usage

``` r
check_py_pin_conflicts(specs_by_app)
```

## Arguments

- specs_by_app:

  Named list. Each app's requirement specs, named by the app's name, as
  [`suite_py_pin_specs()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/suite_py_pin_specs.md)
  gives them. Two apps may share a name.

## Value

Invisibly, `NULL`.

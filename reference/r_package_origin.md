# Where the installed copy of an R package came from

Reads the fields that remotes, pak and R repositories write into an
installed package's DESCRIPTION.

## Usage

``` r
r_package_origin(package, lib.loc = NULL)
```

## Arguments

- package:

  Character. A package name.

- lib.loc:

  Character vector or `NULL`. Libraries to look in.

## Value

A phrase such as `"installed here from GitHub (user/repo)"`.

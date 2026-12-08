# Where the installed copy of an R package came from

Reads the fields that remotes, pak and R repositories write into an
installed package's DESCRIPTION.

## Usage

``` r
r_package_source(package, lib.loc = NULL)
```

## Arguments

- package:

  Character. A package name.

- lib.loc:

  Character vector or `NULL`. Libraries to look in.

## Value

A list with `kind` (`"repository"`, `"bioconductor"`, `"github"`,
`"gitlab"`, `"bitbucket"`, `"git"`, `"cran"`, `"local"` or `"none"`),
`url` (the address of a repository or source, or `NULL`), `label` (a
phrase such as `"installed here from GitHub (user/repo)"`) and, for
`"bioconductor"`, `release` (such as `"Bioconductor 3.23"`).

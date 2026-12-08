# Find the Bioconductor release for an R version

Uses the release row for the R version, else the newest out-of-date row,
else the development row.

## Usage

``` r
bioc_release_for_r(r_version, map)
```

## Arguments

- r_version:

  R version, such as "4.6.2" or "4.6".

- map:

  Release table from
  [`bioc_version_map_safe()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_version_map_safe.md).

## Value

A list with `release` and `status`, or `NULL` when `map` is `NULL`.
Aborts as
[`bioc_r_minor()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_r_minor.md)
does when `r_version` has no minor number, and with class
`shinyelectron_bioc_no_release` when the table has no row for the R
version; that condition holds the first line of its message, without the
full stop, in `headline`.

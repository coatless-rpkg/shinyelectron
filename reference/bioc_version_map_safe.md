# Read the Bioconductor release table

Reads the table that pairs each Bioconductor release with its R version
through pkgcache. This is the only place the table is read. Returns
`NULL` without an error when the table cannot be read, for example when
offline.

## Usage

``` r
bioc_version_map_safe()
```

## Value

A data frame with character columns `bioc_version`, `r_version` (both
"x.y") and `bioc_status`, or `NULL`.

# Find the R version of a Bioconductor release

Find the R version of a Bioconductor release

## Usage

``` r
bioc_release_r_version(release, map)
```

## Arguments

- release:

  Bioconductor release, such as "3.24".

- map:

  Release table from
  [`bioc_version_map_safe()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_version_map_safe.md).

## Value

The R version as "x.y", or `NULL` when unknown.

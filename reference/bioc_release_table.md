# Bioconductor releases for the dependency file

Drops `future` rows and releases for R versions older than `min_r`.

## Usage

``` r
bioc_release_table(map = bioc_version_map_safe(), min_r = "4.4")
```

## Arguments

- map:

  Release table from
  [`bioc_version_map_safe()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_version_map_safe.md).

- min_r:

  Oldest R version to keep, as "x.y".

## Value

A list of lists with `release`, `r_version` and `status`, or `NULL` when
`map` is `NULL`.

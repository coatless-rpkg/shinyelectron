# Find the current Bioconductor release

Find the current Bioconductor release

## Usage

``` r
bioc_current_release(map)
```

## Arguments

- map:

  Release table from
  [`bioc_version_map_safe()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_version_map_safe.md).

## Value

The version of the row with status `release`, or `NULL`.

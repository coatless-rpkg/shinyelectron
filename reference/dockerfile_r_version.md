# R version of a Dockerfile's rocker/r-ver image

R version of a Dockerfile's rocker/r-ver image

## Usage

``` r
dockerfile_r_version(lines)
```

## Arguments

- lines:

  Character vector. The Dockerfile's lines.

## Value

Character. The version in `ARG R_VERSION=`, or else in the tag of
`FROM rocker/r-ver:`, or `NULL` when it names neither.

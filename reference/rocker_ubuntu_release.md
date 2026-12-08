# Ubuntu release that rocker/r-ver builds an R version on

rocker/r-ver builds each R version on the Ubuntu LTS release that was
current when that R came out: 20.04 up to R 4.2.1, 22.04 from R 4.2.2,
24.04 from R 4.4.2 and 26.04 from R 4.6.2 (rocker-versioned2's
`build/args/history.tsv`). A version with fewer parts, such as `"4.5"`,
is a tag for the newest R of that series. `"latest"`, a version this
table does not reach and one that cannot be read take the newest release
here.

## Usage

``` r
rocker_ubuntu_release(r_version)
```

## Arguments

- r_version:

  Character. The R version in the image's tag, or `NULL`.

## Value

Character. The Ubuntu release, such as `"26.04"`.

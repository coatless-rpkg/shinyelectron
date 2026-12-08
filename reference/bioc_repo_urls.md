# Repository addresses for a Bioconductor release

Always on bioconductor.org, as the apps' first-launch installer builds
them, and never on a mirror set on the build machine with
`options(BioC_mirror)` or `R_BIOC_MIRROR`. The addresses go to the
users, and
[`is_bioc_repo_url()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/is_bioc_repo_url.md)
recognises Bioconductor by them.

## Usage

``` r
bioc_repo_urls(release)
```

## Arguments

- release:

  Bioconductor release, such as "3.24".

## Value

A named character vector with `BioCsoft`, `BioCann` and `BioCexp`.

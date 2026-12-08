# Recognise Bioconductor addresses other than the three the export keeps

The export replaces Bioconductor addresses with the software, annotation
and experiment repositories of one release. Addresses such as
`workflows` and `books` have no replacement.

## Usage

``` r
is_bioc_extra_repo_url(url)
```

## Arguments

- url:

  Character vector of repository addresses.

## Value

A logical vector.

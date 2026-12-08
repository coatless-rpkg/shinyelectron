# Package Manager address for a Bioconductor repository

Bioconductor's own repositories serve only sources on Linux. Posit
Package Manager serves Linux builds of each Bioconductor release for
each Ubuntu release, when R asks with its Linux user agent. The address
names the Ubuntu release with the shell variable `VERSION_CODENAME`,
which a Dockerfile `RUN` line sets by reading `/etc/os-release` before
it starts R.

## Usage

``` r
bioc_p3m_repo_url(url)
```

## Arguments

- url:

  Bioconductor repository addresses, such as
  `"https://bioconductor.org/packages/3.24/bioc"`.

## Value

The same repositories on Package Manager.

# Get the newest R version available as a portable-r build

The bundled and auto-download strategies download R from the portable-r
release repos, which can lag behind the newest R release (so the latest
R from
[`r_latest_version()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/r_latest_version.md)
may have no portable build yet, yielding a 404). For `"win"` and `"mac"`
this returns the newest release of the platform's portable-r repo, found
with
[`github_latest_release_tag()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/github_latest_release_tag.md).
For any other platform it returns
[`r_latest_version()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/r_latest_version.md),
given five seconds.

## Usage

``` r
r_portable_latest_version(platform = NULL)
```

## Arguments

- platform:

  Character string. Target platform: "win", "mac", "linux". `NULL` for
  the build machine.

## Value

Character string. The newest portable R version, or the fallback.

## Details

When the lookup fails, or does not give a `major.minor.patch` version,
this returns `SHINYELECTRON_DEFAULTS$runtime_versions$r` instead and
says so in a message of class `shinyelectron_r_version_fallback`. It
never aborts.

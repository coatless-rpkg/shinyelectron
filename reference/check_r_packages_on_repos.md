# Check that an app's R packages are on its repositories

The `system`, `auto-download` and `container` strategies install an
app's R packages from `dependencies.r.repos` when the app first starts,
and the `bundled` strategy installs them from there at build time. A
package the repositories lack, such as one installed on the build
machine from GitHub or a local folder, stops the export here, before
anything is downloaded.

## Usage

``` r
check_r_packages_on_repos(
  packages,
  repos,
  strategy,
  lib.loc = NULL,
  r_version = NULL,
  bioconductor = NULL,
  local_deps = character(0)
)
```

## Arguments

- packages:

  Character vector. The app's R packages, without the local packages of
  a bundled build.

- repos:

  Character vector or list. Repository URLs.

- strategy:

  Character. The runtime strategy, for the advice given and the
  Bioconductor release.

- lib.loc:

  Character vector or `NULL`. Libraries to look in for the installed
  copy of a missing package.

- r_version:

  Character, a function that returns one, or `NULL`. The app's R
  version, such as `"4.6.2"`, which chooses the Bioconductor release. A
  function is called only when the check looks on Bioconductor, so
  finding the newest R, which needs the network, waits until then.
  Ignored for `"system"`. When `NULL`, the current release is used.

- bioconductor:

  `NULL` or `TRUE` to look for missing packages on Bioconductor, `FALSE`
  not to, or a release such as `"3.24"` to look on that release.

- local_deps:

  Character vector. The packages the local packages of a bundled build
  need, from
  [`local_r_package_deps()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/local_r_package_deps.md).

## Value

Invisibly, a list with `repos`, the repository URLs to install from;
`bioconductor`, `NULL` when Bioconductor is not used, else a list with
its `release` and `per_user`, `TRUE` when each user's R chooses the
release; and `missing`, the packages needed through other packages that
were not found, and those that could not be checked.

## Details

Each repository's source index is read without R's filters for the build
machine's R version and operating system, since the app's R may differ.
The check follows each package's `Depends`, `Imports` and `LinkingTo`
through the indexes it reads, so the packages the app needs through
other packages are checked too. One of those that is missing warns
instead of stopping the export.

When packages are missing, or `repos` holds a Bioconductor address, the
check looks for them on the Bioconductor release for the app's R. When
that release has any of them, or a Bioconductor address was configured,
its software, annotation and experiment repositories replace the
configured Bioconductor addresses and go after the other repositories.
Under `system`, each user's R decides the release when the app first
starts, so the check uses the current release, leaves its addresses to
the app, and refuses a pinned release. When none of the configured
repositories could be read, the build is most likely offline, so the
check looks on Bioconductor only for an app that pins a release or lists
a Bioconductor address.

A repository that cannot be read is passed over. When a package is on
none of the repositories that were read and one could not be read, or
the Bioconductor release table could not be read, the check warns and
the export goes on, so an offline build still works.

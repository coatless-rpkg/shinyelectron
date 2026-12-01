# Check that an app's R packages are on its repositories

The `system`, `auto-download` and `container` strategies install an
app's R packages from `dependencies.r.repos` when the app first starts,
and the `bundled` strategy installs them from there at build time. A
package the repositories lack, such as one installed on the build
machine from GitHub or a local folder, stops the export here, before
anything is downloaded.

## Usage

``` r
check_r_packages_on_repos(packages, repos, strategy, lib.loc = NULL)
```

## Arguments

- packages:

  Character vector. The app's R packages, without the local packages of
  a bundled build.

- repos:

  Character vector or list. Repository URLs.

- strategy:

  Character. The runtime strategy, for the advice given.

- lib.loc:

  Character vector or `NULL`. Libraries to look in for the installed
  copy of a missing package.

## Value

Invisibly, the packages that were not found.

## Details

Each repository's source index is read without R's filters for the build
machine's R version and operating system, since the app's R may differ.
A repository that cannot be read is passed over. When a package is on
none of the repositories that were read and one could not be read, the
check warns and the export goes on, so an offline build still works.

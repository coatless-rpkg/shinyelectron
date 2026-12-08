# Detect R package dependencies from source files

Uses
[`renv::dependencies()`](https://rstudio.github.io/renv/reference/dependencies.html)
to scan R source files for package references. This catches
[`library()`](https://rdrr.io/r/base/library.html),
[`require()`](https://rdrr.io/r/base/library.html), `pkg::func()`,
[`loadNamespace()`](https://rdrr.io/r/base/ns-load.html), and other
patterns.

## Usage

``` r
detect_r_dependencies(appdir)
```

## Arguments

- appdir:

  Character string. Path to the app directory.

## Value

Character vector of unique package names (sorted), excluding base and
recommended R packages.

## Details

The app's folder is read as a project of its own: renv is given it as
the root, so the `.gitignore` and `.renvignore` files of an enclosing
git repository or project, in the folders above the app, do not apply.
Otherwise renv would miss the packages of any file they list, or of the
whole app when they list its folder, though the exported app holds those
files.

As for any project, renv skips the files that the `.gitignore` and
`.renvignore` files inside the app's folder list, and the folders whose
names start with a dot. This holds for an app outside any repository
too.

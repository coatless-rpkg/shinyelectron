# Resolve an app's Python dependencies for an export

Reads the app's requirements and merges them with the configured
packages. Stops when a requirement points at a URL, a version control
repository, or a path, since the built app installs its packages by name
from a package index. Warns about pip options in `requirements.txt`,
which are not read, and about packages that `[tool.uv.sources]` takes
from a uv index.

## Usage

``` r
resolve_py_dependencies(
  appdir,
  config_deps,
  reqs = read_py_requirements(appdir)
)
```

## Arguments

- appdir:

  Character string. Path to the app directory.

- config_deps:

  List from config\$dependencies.

- reqs:

  List. The app's requirements, as
  [`read_py_requirements()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_py_requirements.md)
  reads them.

## Value

List with `packages`, `requirements`, and `index_urls`, as
[`merge_py_dependencies()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/merge_py_dependencies.md)
returns.

## Details

When `dependencies.auto_detect` is off the app's requirements are not
installed, so they are not read or checked either.

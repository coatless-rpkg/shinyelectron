# Append app-specific package installs to the Dockerfile

Writes system dependencies (via the Posit Package Manager sysreqs API
and `config$dependencies$system_packages`) and R/Python package installs
into the image at build time so container launch does not have to
compile/install packages on the user's machine.

## Usage

``` r
bake_dockerfile_dependencies(
  output_dir,
  dockerfile_dest,
  config = NULL,
  manifests = NULL
)
```

## Arguments

- manifests:

  List of parsed dependency files, or `NULL` to read
  `src/app/dependencies.json`.

## Details

For R apps the base image is `rocker/r-ver`, which pre-wires P3M
binaries; packages are therefore installed via
[`install.packages()`](https://rdrr.io/r/utils/install.packages.html).
Bioconductor packages install from Package Manager's Linux builds of
their release (see
[`bioc_p3m_repo_url()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/bioc_p3m_repo_url.md)).

A suite passes the dependency files of its container apps as
`manifests`. The image installs the packages, repositories and index
addresses of all of them, once each.

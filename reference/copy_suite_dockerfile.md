# Copy the Dockerfile for a suite's container apps

A suite builds one image, because the container backend reads one
Dockerfile. The image is for the language of the default type when a
container app uses it, and otherwise for the first container app's
language. It installs the packages of every container app of that
language, read from their `dependencies.json` files. Container apps in
the other language of a mixed suite are not installed in the image.

## Usage

``` r
copy_suite_dockerfile(
  output_dir,
  config,
  app_types,
  app_strategies,
  default_type,
  verbose = TRUE
)
```

## Arguments

- output_dir:

  Character. The Electron project directory.

- config:

  List. The suite configuration.

- app_types, app_strategies:

  Character vectors, one entry per app.

- default_type:

  Character. The suite's default app type.

- verbose:

  Logical. Whether to show progress.

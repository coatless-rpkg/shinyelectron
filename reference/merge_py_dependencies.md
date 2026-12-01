# Merge detected Python dependencies with config declarations

Merge detected Python dependencies with config declarations

## Usage

``` r
merge_py_dependencies(detected, config_deps, requirements = detected)
```

## Arguments

- detected:

  Character vector of detected package names.

- config_deps:

  List from config\$dependencies.

- requirements:

  Character vector. The requirement specs behind `detected`, with their
  versions and environment markers.

## Value

List with `packages` (sorted package names), `requirements` (the specs
to install) and `index_urls` (list).

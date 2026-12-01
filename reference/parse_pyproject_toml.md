# Parse pyproject.toml dependencies section

Simple parser for the `[project] dependencies` array in pyproject.toml,
where PEP 621 lists runtime dependencies. `dependencies` arrays in other
tables, such as Hatch's `[tool.hatch.envs.*]` environments, are ignored.
Entries may use double or single quotes, and `#` comments are skipped.
Does not handle complex TOML such as multi-line strings, a quoted
`["project"]` header, or a dotted `project.dependencies` key.

## Usage

``` r
parse_pyproject_toml(path)
```

## Arguments

- path:

  Character string. Path to pyproject.toml.

## Value

A list as
[`read_py_requirements()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_py_requirements.md)
returns.

## Details

A dependency that `[tool.uv.sources]` takes from git, a URL, a path, or
a workspace member is a direct reference, and one it takes from a named
uv index is listed in `indexed`.

# Parse requirements.txt file

Lines that end in a backslash continue on the next line, as pip reads
them, and a `#` at the start of a line or after a space starts a
comment. Options that follow a requirement, such as the `--hash` options
that `uv export` and `pip-compile` write, are dropped from it.

## Usage

``` r
parse_requirements_txt(path)
```

## Arguments

- path:

  Character string. Path to requirements.txt.

## Value

A list as
[`read_py_requirements()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/read_py_requirements.md)
returns.

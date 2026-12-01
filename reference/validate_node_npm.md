# Validate Node.js and npm availability

Checks for Node.js and npm, preferring locally installed versions
managed by shinyelectron over system installations, and stops with class
`shinyelectron_node_too_old` when Node.js is older than
`NODE_MIN_VERSION`.

## Usage

``` r
validate_node_npm()
```

## Value

Invisibly returns a list with node and npm paths and versions.

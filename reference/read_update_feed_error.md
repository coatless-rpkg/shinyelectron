# Read what is left of the update feed server's standard error

Read what is left of the update feed server's standard error

## Usage

``` r
read_update_feed_error(process, err, wait = 2)
```

## Arguments

- process:

  The
  [processx::process](http://processx.r-lib.org/reference/process.md)
  running the server.

- err:

  Standard error read so far.

- wait:

  Seconds to wait for the end of the output.

## Value

`err` with the rest appended.

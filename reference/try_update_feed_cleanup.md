# Run one step of tearing down a development update feed

A failure is reported as a message instead of an error, so the other
steps still run and an exit handler never hides the error that ended the
run.

## Usage

``` r
try_update_feed_cleanup(expr, what)
```

## Arguments

- expr:

  The step.

- what:

  What the step does, as plain text.

## Value

`NULL`, invisibly.

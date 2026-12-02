# Stop the local update feed server

Kills the server if it is still running and closes R's ends of its
pipes. A server that already exited, for whatever reason, is only let go
of. Safe to call more than once and on `NULL`, and never throws, since
it runs from exit handlers. An interrupt that arrives meanwhile is held
until it is done.

## Usage

``` r
stop_update_feed_server(server)
```

## Arguments

- server:

  A list from
  [`start_update_feed_server()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/start_update_feed_server.md),
  or `NULL`.

## Value

`NULL`, invisibly.

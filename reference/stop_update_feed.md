# Tear down a development update feed

Removes `dev-app-update.yml` if the package wrote it, stops the server
and removes the feed folder. An author's own `dev-app-update.yml`,
including one put in place during the run, is left alone. Safe in any
state: twice, on `NULL`, on a feed whose server never started or already
exited, and with the folder already gone. A step that fails is reported
as a message and the others still run, so it never throws from an exit
handler. The steps run with interrupts suspended, so a second Ctrl+C
during teardown is held until every step has run.

## Usage

``` r
stop_update_feed(feed)
```

## Arguments

- feed:

  A list from
  [`start_update_feed()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/start_update_feed.md),
  or `NULL`.

## Value

`NULL`, invisibly.

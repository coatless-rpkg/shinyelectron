# Register the update feed server with the processx supervisor

The supervisor kills the server if R exits or dies without running exit
handlers. Registering can fail, for example when antivirus software
blocks the supervisor on Windows;
[`start_update_feed_server()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/start_update_feed_server.md)
then ends the server and reports it.

## Usage

``` r
supervise_update_feed_server(process)
```

## Arguments

- process:

  The
  [processx::process](http://processx.r-lib.org/reference/process.md)
  running the server.

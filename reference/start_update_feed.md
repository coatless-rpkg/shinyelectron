# Set up a development update feed for an app

Checks that the app folder holds no `dev-app-update.yml` of the author's
before anything is written or started, then writes the feed files to a
new temporary folder, starts the server on it, and writes
`dev-app-update.yml` pointing at the server. If a later step fails or is
interrupted, the earlier ones are undone.

## Usage

``` r
start_update_feed(app_dir, version, app_slug)
```

## Arguments

- app_dir:

  App folder.

- version:

  Version the feed offers, such as `"2.0.0"`.

- app_slug:

  Name of the app's `package.json`, as a slug.

## Value

A list with `app_dir`, `dir` (the feed folder) and `server` (from
[`start_update_feed_server()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/start_update_feed_server.md)).

## Details

The result holds the server's process object, and a collected process
object ends the server, so keep the result referenced until
[`stop_update_feed()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/stop_update_feed.md)
is called on it. Register that call with
[`on.exit()`](https://rdrr.io/r/base/on.exit.html) before starting the
feed, with the variable set to `NULL` first, which
[`stop_update_feed()`](https://r-pkg.thecoatlessprofessor.com/shinyelectron/reference/stop_update_feed.md)
accepts:

    feed <- NULL
    on.exit(stop_update_feed(feed), add = TRUE)
    feed <- start_update_feed(app_dir, version, app_slug)

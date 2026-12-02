empty_sha512 <- "z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg=="

write_author_file <- function(path, text) {
  writeBin(charToRaw(text), path)
  path
}

test_that("write_update_feed writes the file each platform asks for, offering the version", {
  dir <- file.path(withr::local_tempdir(), "feed")
  write_update_feed(dir, "2.0.0", "update-check")
  installers <- c(
    "latest.yml" = "update-check-Setup-2.0.0-x64.exe",
    "latest-mac.yml" = "update-check-2.0.0-arm64.dmg",
    "latest-linux.yml" = "update-check-2.0.0-x86_64.AppImage",
    "latest-linux-arm64.yml" = "update-check-2.0.0-arm64.AppImage"
  )
  expect_setequal(list.files(dir), names(installers))
  for (f in names(installers)) {
    feed <- yaml::read_yaml(file.path(dir, f))
    expect_identical(feed$version, "2.0.0")
    expect_equal(feed$files, list(list(url = installers[[f]], sha512 = empty_sha512, size = 0L)))
    expect_identical(feed$path, installers[[f]])
    expect_identical(feed$sha512, empty_sha512)
    expect_match(feed$releaseDate, "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$")
  }
})

test_that("write_update_feed returns the folder invisibly", {
  dir <- file.path(withr::local_tempdir(), "feed")
  expect_invisible(out <- write_update_feed(dir, "2.0.0", "app"))
  expect_identical(out, dir)
})

test_that("write_update_feed writes the version, timestamp and size so a YAML reader takes them as intended", {
  for (v in c("1.10.0", "10.0.0", "2.0.0", "0.0.1")) {
    dir <- file.path(withr::local_tempdir(), "feed")
    write_update_feed(dir, v, "app")
    text <- readLines(file.path(dir, "latest.yml"))
    expect_true(paste0("version: '", v, "'") %in% text)
    expect_true("    size: 0" %in% text)
    expect_match(text[grepl("^releaseDate:", text)], "^releaseDate: '[^']+'$")
    expect_identical(yaml::read_yaml(file.path(dir, "latest.yml"))$version, v)
  }
})

test_that("write_update_feed writes LF line endings", {
  dir <- file.path(withr::local_tempdir(), "feed")
  write_update_feed(dir, "2.0.0", "app")
  bytes <- readBin(file.path(dir, "latest.yml"), "raw", 10000)
  expect_false(as.raw(13) %in% bytes)
})

test_that("write_dev_update_config points the generic provider at the feed and marks the file", {
  app <- withr::local_tempdir()
  path <- write_dev_update_config(app, "http://127.0.0.1:43210/", "update-check")
  expect_identical(readLines(path, n = 1), DEV_UPDATE_CONFIG_MARKER)
  expect_equal(yaml::read_yaml(path), list(provider = "generic",
    url = "http://127.0.0.1:43210/", updaterCacheDirName = "update-check-updater"))
  expect_identical(basename(path), "dev-app-update.yml")
})

test_that("write_dev_update_config keeps names that look like other YAML types as strings", {
  app <- withr::local_tempdir()
  path <- write_dev_update_config(app, "http://127.0.0.1:1/", "true")
  expect_identical(yaml::read_yaml(path)$updaterCacheDirName, "true-updater")
  path <- write_dev_update_config(app, "http://127.0.0.1:1/", "123")
  expect_identical(yaml::read_yaml(path)$updaterCacheDirName, "123-updater")
})

test_that("write_dev_update_config replaces its own file but never an author's", {
  app <- withr::local_tempdir()
  write_dev_update_config(app, "http://127.0.0.1:43210/", "app")
  path <- write_dev_update_config(app, "http://127.0.0.1:43211/", "app")
  expect_identical(yaml::read_yaml(path)$url, "http://127.0.0.1:43211/")

  other <- withr::local_tempdir()
  authors <- "provider: generic\nurl: https://example.org/"
  path <- write_author_file(file.path(other, "dev-app-update.yml"), authors)
  before <- readBin(path, "raw", 10000)
  expect_error(check_dev_update_config_free(other), class = "shinyelectron_dev_update_config_exists")
  expect_error(write_dev_update_config(other, "http://127.0.0.1:1/", "app"),
    class = "shinyelectron_dev_update_config_exists")
  expect_identical(readBin(path, "raw", 10000), before)
})

test_that("check_dev_update_config_free returns the path when free or ours", {
  app <- withr::local_tempdir()
  expect_invisible(p <- check_dev_update_config_free(app))
  expect_identical(p, file.path(app, "dev-app-update.yml"))
  write_dev_update_config(app, "http://127.0.0.1:1/", "app")
  expect_identical(check_dev_update_config_free(app), p)
})

test_that("a file is the package's only when its first line is exactly the marker", {
  m <- DEV_UPDATE_CONFIG_MARKER
  ours <- list(
    marker_lf = paste0(m, "\nprovider: generic\n"),
    marker_crlf = paste0(m, "\r\nprovider: generic\r\n"),
    only_marker = paste0(m, "\n"),
    only_marker_no_newline = m
  )
  not_ours <- list(
    empty = "",
    trailing_space = paste0(m, " \nprovider: generic\n"),
    trailing_tab_crlf = paste0(m, "\t\r\nprovider: generic\n"),
    lone_cr = paste0(m, "\rprovider: generic\r"),
    marker_then_single_cr = paste0(m, "\r"),
    very_long_first_line = paste0(m, strrep("x", 5000), "\n"),
    double_cr = paste0(m, "\r\r\nprovider: generic\n"),
    second_line = paste0("provider: generic\n", m, "\n"),
    blank_first_line = paste0("\n", m, "\n"),
    bom = paste0("﻿", m, "\n"),
    prefix_only = substr(m, 1, 20),
    marker_continued = paste0(m, " more\n"),
    authors = "provider: generic\n"
  )
  for (nm in names(ours)) {
    app <- withr::local_tempdir()
    path <- write_author_file(file.path(app, "dev-app-update.yml"), ours[[nm]])
    expect_no_error(check_dev_update_config_free(app))
    expect_true(remove_dev_update_config(app), label = nm)
    expect_false(file.exists(path))
  }
  for (nm in names(not_ours)) {
    app <- withr::local_tempdir()
    path <- write_author_file(file.path(app, "dev-app-update.yml"), not_ours[[nm]])
    before <- readBin(path, "raw", 10000)
    expect_error(check_dev_update_config_free(app),
      class = "shinyelectron_dev_update_config_exists")
    expect_error(write_dev_update_config(app, "http://127.0.0.1:1/", "app"),
      class = "shinyelectron_dev_update_config_exists")
    expect_false(remove_dev_update_config(app), label = nm)
    expect_identical(readBin(path, "raw", 10000), before)
  }
})

test_that("a file with a NUL byte or a folder of that name is left alone", {
  app <- withr::local_tempdir()
  path <- file.path(app, "dev-app-update.yml")
  writeBin(as.raw(c(1, 0, 2, 10)), path)
  expect_error(check_dev_update_config_free(app), class = "shinyelectron_dev_update_config_exists")
  expect_false(remove_dev_update_config(app))
  expect_true(file.exists(path))

  app2 <- withr::local_tempdir()
  dir.create(file.path(app2, "dev-app-update.yml"))
  expect_error(check_dev_update_config_free(app2), class = "shinyelectron_dev_update_config_exists")
  expect_false(remove_dev_update_config(app2))
  expect_true(dir.exists(file.path(app2, "dev-app-update.yml")))
})

test_that("the error names the file and asks the author to move it", {
  app <- withr::local_tempdir()
  write_author_file(file.path(app, "dev-app-update.yml"), "provider: generic\n")
  expect_error(check_dev_update_config_free(app), "dev-app-update.yml")
  expect_error(check_dev_update_config_free(app), "[Mm]ove")
})

test_that("remove_dev_update_config removes only the file it wrote", {
  app <- withr::local_tempdir()
  expect_false(remove_dev_update_config(app))
  path <- write_dev_update_config(app, "http://127.0.0.1:1/", "app")
  expect_invisible(removed <- remove_dev_update_config(app))
  expect_true(removed)
  expect_false(file.exists(path))
})

test_that("the written config is found again after Windows turns its line ends into CRLF", {
  app <- withr::local_tempdir()
  path <- write_dev_update_config(app, "http://127.0.0.1:1/", "app")
  text <- readChar(path, file.size(path), useBytes = TRUE)
  expect_false(grepl("\r", text, fixed = TRUE))
  writeBin(charToRaw(gsub("\n", "\r\n", text, fixed = TRUE)), path)
  expect_no_error(check_dev_update_config_free(app))
  expect_true(remove_dev_update_config(app))
})

bad_values <- list(
  quote = "a'b", newline = "a\nb", trailing_newline = "a\n", control = "a\x07b",
  hash = "a#b", space = "a b", non_ascii = "caf\u00e9"
)

test_that("write_update_feed refuses a version that is not x.y.z or x.y.z-pre, writing nothing", {
  for (nm in names(bad_values)) {
    dir <- file.path(withr::local_tempdir(), "feed")
    v <- paste0("1.2.3-", bad_values[[nm]])
    expect_error(write_update_feed(dir, v, "app"),
      class = "shinyelectron_update_feed_bad_version")
    expect_false(dir.exists(dir), label = nm)
  }
  for (v in c("1.2", "v1.2.3", "1.2.3\n", "", NA_character_)) {
    dir <- file.path(withr::local_tempdir(), "feed")
    expect_error(write_update_feed(dir, v, "app"),
      class = "shinyelectron_update_feed_bad_version")
    expect_false(dir.exists(dir))
  }
  dir <- file.path(withr::local_tempdir(), "feed")
  expect_error(write_update_feed(dir, c("1.2.3", "1.2.4"), "app"),
    class = "shinyelectron_update_feed_bad_version")
  expect_false(dir.exists(dir))
  expect_no_error(write_update_feed(dir, "1.2.3-beta.1", "app"))
  expect_identical(yaml::read_yaml(file.path(dir, "latest.yml"))$version, "1.2.3-beta.1")
})

test_that("write_update_feed refuses a slug that is not lower-case letters, digits and inner hyphens", {
  for (nm in names(bad_values)) {
    dir <- file.path(withr::local_tempdir(), "feed")
    expect_error(write_update_feed(dir, "2.0.0", bad_values[[nm]]),
      class = "shinyelectron_update_feed_bad_slug")
    expect_false(dir.exists(dir), label = nm)
  }
  for (v in c("", "-app", "app-", "App", NA_character_)) {
    dir <- file.path(withr::local_tempdir(), "feed")
    expect_error(write_update_feed(dir, "2.0.0", v), class = "shinyelectron_update_feed_bad_slug")
    expect_false(dir.exists(dir))
  }
})

test_that("write_dev_update_config refuses a slug or url with unsafe characters, writing nothing", {
  for (nm in names(bad_values)) {
    app <- withr::local_tempdir()
    expect_error(write_dev_update_config(app, "http://127.0.0.1:1/", bad_values[[nm]]),
      class = "shinyelectron_update_feed_bad_slug")
    expect_error(write_dev_update_config(app, paste0("http://127.0.0.1:1/", bad_values[[nm]]), "app"),
      class = "shinyelectron_update_feed_bad_url")
    expect_false(file.exists(file.path(app, "dev-app-update.yml")), label = nm)
  }
  for (u in c("ftp://127.0.0.1/", "127.0.0.1:1/", "http://", "http://127.0.0.1:1/\n", NA_character_)) {
    app <- withr::local_tempdir()
    expect_error(write_dev_update_config(app, u, "app"), class = "shinyelectron_update_feed_bad_url")
    expect_false(file.exists(file.path(app, "dev-app-update.yml")))
  }
  app <- withr::local_tempdir()
  expect_no_error(write_dev_update_config(app, "https://localhost:8080", "app"))
  expect_no_error(write_dev_update_config(app, "http://[::1]:8080/feed/", "app"))
})

test_that("a refused value leaves an existing config byte for byte as it was", {
  app <- withr::local_tempdir()
  path <- write_dev_update_config(app, "http://127.0.0.1:1/", "app")
  before <- readBin(path, "raw", 10000)
  expect_error(write_dev_update_config(app, "http://127.0.0.1:2/ x", "app"),
    class = "shinyelectron_update_feed_bad_url")
  expect_identical(readBin(path, "raw", 10000), before)
})

test_that("a symbolic link at the path is the author's, whatever it points to", {
  skip_on_os("windows")
  m <- DEV_UPDATE_CONFIG_MARKER
  targets <- list(unmarked = "provider: generic\n", marked = paste0(m, "\nprovider: generic\n"))
  for (nm in names(targets)) {
    app <- withr::local_tempdir()
    target <- write_author_file(file.path(withr::local_tempdir(), "target.yml"), targets[[nm]])
    link <- file.path(app, "dev-app-update.yml")
    skip_if_not(file.symlink(target, link), "cannot make symbolic links")
    before <- readBin(target, "raw", 10000)
    expect_error(check_dev_update_config_free(app), class = "shinyelectron_dev_update_config_exists")
    expect_error(write_dev_update_config(app, "http://127.0.0.1:1/", "app"),
      class = "shinyelectron_dev_update_config_exists")
    expect_false(remove_dev_update_config(app), label = nm)
    expect_identical(readBin(target, "raw", 10000), before)
    expect_true(nzchar(Sys.readlink(link)))
  }
  app <- withr::local_tempdir()
  target <- file.path(withr::local_tempdir(), "missing.yml")
  link <- file.path(app, "dev-app-update.yml")
  skip_if_not(file.symlink(target, link), "cannot make symbolic links")
  expect_error(write_dev_update_config(app, "http://127.0.0.1:1/", "app"),
    class = "shinyelectron_dev_update_config_exists")
  expect_false(remove_dev_update_config(app))
  expect_false(file.exists(target))
  expect_true(nzchar(Sys.readlink(link)))
})

test_that("an unreadable file is the author's", {
  skip_on_os("windows")
  skip_if(Sys.info()[["user"]] == "root", "running as root")
  app <- withr::local_tempdir()
  path <- write_author_file(file.path(app, "dev-app-update.yml"),
    paste0(DEV_UPDATE_CONFIG_MARKER, "\n"))
  Sys.chmod(path, "000")
  withr::defer(Sys.chmod(path, "644"))
  expect_error(check_dev_update_config_free(app), class = "shinyelectron_dev_update_config_exists")
  expect_false(remove_dev_update_config(app))
  expect_true(file.exists(path))
})

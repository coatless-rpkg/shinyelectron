#' First line of a `dev-app-update.yml` written by the package
#'
#' Only a file whose first line is exactly this text is ever replaced or
#' removed by the package.
#'
#' @keywords internal
DEV_UPDATE_CONFIG_MARKER <- paste(
  "# Written by shinyelectron::run_electron_app() for a development update",
  "check; removed when the run ends."
)

# SHA-512 of an empty file, which is all the development feed points at
EMPTY_FILE_SHA512 <- paste0(
  "z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdB",
  "eoGlODJ6+SfaPg=="
)

#' Quote a string as a YAML single-quoted scalar
#'
#' Quoting keeps a reader from taking a slug such as `true` or `123` for a
#' boolean or number, or the `releaseDate` timestamp for a date. It is not an
#' escape: callers validate every value first, because a newline would be
#' folded to a space and a control character would make the reader throw.
#'
#' @param x Character scalar.
#' @return Character scalar.
#' @keywords internal
yaml_quote <- function(x) {
  paste0("'", gsub("'", "''", x, fixed = TRUE), "'")
}

#' Abort unless a value is a single string matching a pattern
#'
#' The match is on bytes with PCRE and `\\z`, so non-ASCII text, a trailing
#' newline and a control character never match.
#'
#' @param x Value to check.
#' @param pattern PCRE pattern, anchored with `^` and `\\z`.
#' @param arg Argument name for the message.
#' @param class Condition class.
#' @param hint Text saying what is accepted.
#' @keywords internal
check_feed_value <- function(x, pattern, arg, class, hint) {
  ok <- is.character(x) && length(x) == 1L && !is.na(x) &&
    grepl(pattern, x, perl = TRUE, useBytes = TRUE)
  if (!ok) {
    shown <- if (is.character(x) && length(x) == 1L && !is.na(x)) {
      encodeString(x, quote = '"')
    } else {
      "a value that is not a single string"
    }
    cli::cli_abort(
      c(
        "{.arg {arg}} is not usable in an update feed: {shown}",
        "i" = hint
      ),
      class = class
    )
  }
  invisible(x)
}

check_feed_version <- function(version) {
  check_feed_value(version, "^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?\\z",
    "version", "shinyelectron_update_feed_bad_version",
    "Use digits and dots such as {.val 1.2.3}, optionally with a pre-release part such as {.val 1.2.3-beta.1}.")
}

check_feed_slug <- function(app_slug) {
  check_feed_value(app_slug, "^[a-z0-9]([a-z0-9-]*[a-z0-9])?\\z",
    "app_slug", "shinyelectron_update_feed_bad_slug",
    "Use lowercase letters, numbers and inner hyphens.")
}

check_feed_url <- function(url) {
  check_feed_value(url, "^https?://[A-Za-z0-9.:\\[\\]-]+(/[A-Za-z0-9._~/-]*)?\\z",
    "url", "shinyelectron_update_feed_bad_url",
    "Use an http:// or https:// address of plain ASCII characters, without spaces, quotes or {.code #}.")
}

#' Write lines with LF endings on every platform
#'
#' @param lines Character vector.
#' @param path File to write.
#' @keywords internal
write_lf_lines <- function(lines, path) {
  con <- file(path, open = "wb")
  on.exit(close(con), add = TRUE)
  writeLines(lines, con, sep = "\n", useBytes = TRUE)
}

#' Write the update feed files electron-updater's generic provider reads
#'
#' Writes `latest.yml`, `latest-mac.yml`, `latest-linux.yml` and
#' `latest-linux-arm64.yml`, each offering `version` with an installer that is
#' not served, so a check finds the update and a download fails.
#'
#' @param dir Folder to write into, created if needed.
#' @param version Version to offer, as `"x.y.z"`.
#' @param app_slug App name used in the installer file names. Lowercase
#'   letters, numbers and inner hyphens.
#' @return `dir`, invisibly.
#' @keywords internal
write_update_feed <- function(dir, version, app_slug) {
  check_feed_version(version)
  check_feed_slug(app_slug)
  dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  installers <- c(
    "latest.yml" = paste0(app_slug, "-Setup-", version, "-x64.exe"),
    "latest-mac.yml" = paste0(app_slug, "-", version, "-arm64.dmg"),
    "latest-linux.yml" = paste0(app_slug, "-", version, "-x86_64.AppImage"),
    "latest-linux-arm64.yml" = paste0(app_slug, "-", version, "-arm64.AppImage")
  )
  released <- format(Sys.time(), "%Y-%m-%dT%H:%M:%OS3Z", tz = "UTC")
  for (file in names(installers)) {
    installer <- yaml_quote(installers[[file]])
    sha <- yaml_quote(EMPTY_FILE_SHA512)
    write_lf_lines(c(
      paste0("version: ", yaml_quote(version)),
      "files:",
      paste0("  - url: ", installer),
      paste0("    sha512: ", sha),
      "    size: 0",
      paste0("path: ", installer),
      paste0("sha512: ", sha),
      paste0("releaseDate: ", yaml_quote(released))
    ), file.path(dir, file))
  }
  invisible(dir)
}

#' Is a `dev-app-update.yml` one the package wrote?
#'
#' True only when the file's first line is exactly the marker. A carriage
#' return is accepted only directly before the line feed that ends the line,
#' since a file written on Windows may come back with CRLF. Anything else
#' (trailing spaces, a carriage return with no line feed after it, the marker
#' on a later line, an empty or unreadable file, a folder, a symbolic link) is
#' the author's.
#'
#' @param path Path to the file.
#' @return `TRUE` or `FALSE`.
#' @keywords internal
is_dev_update_config_ours <- function(path) {
  if (!is.na(Sys.readlink(path)) && nzchar(Sys.readlink(path))) {
    return(FALSE)
  }
  if (!file.exists(path) || dir.exists(path)) {
    return(FALSE)
  }
  marker <- charToRaw(DEV_UPDATE_CONFIG_MARKER)
  bytes <- tryCatch(
    readBin(path, "raw", n = length(marker) + 2L),
    error = function(e) raw(0),
    warning = function(w) raw(0)
  )
  end <- match(as.raw(10), bytes, nomatch = 0L)
  if (end == 0L) {
    return(identical(bytes, marker))
  }
  first <- bytes[seq_len(end - 1L)]
  if (length(first) > 0 && first[length(first)] == as.raw(13)) {
    first <- first[-length(first)]
  }
  identical(first, marker)
}

#' Path of the development update config in an app folder
#'
#' @param app_dir App folder.
#' @return Path string.
#' @keywords internal
dev_update_config_path <- function(app_dir) {
  file.path(app_dir, "dev-app-update.yml")
}

#' Stop when the app folder holds a `dev-app-update.yml` the package did not write
#'
#' @param app_dir App folder.
#' @return The path of `dev-app-update.yml`, invisibly.
#' @keywords internal
check_dev_update_config_free <- function(app_dir) {
  path <- dev_update_config_path(app_dir)
  # A link (even a dangling one) is tested with Sys.readlink(), since
  # file.exists() follows it.
  occupied <- file.exists(path) || (!is.na(Sys.readlink(path)) && nzchar(Sys.readlink(path)))
  if (occupied && !is_dev_update_config_ours(path)) {
    cli::cli_abort(
      c(
        "{.path {path}} already exists and was not written by shinyelectron.",
        "i" = "Move or rename it, then run again. It is not changed or removed."
      ),
      class = "shinyelectron_dev_update_config_exists"
    )
  }
  invisible(path)
}

#' Write `dev-app-update.yml`, pointing an unpackaged app at a local feed
#'
#' Replaces a file the package wrote earlier; stops on any other.
#'
#' @param app_dir App folder.
#' @param url Address of the feed, such as `"http://127.0.0.1:43210/"`.
#' @param app_slug Name of the app's `package.json`, as a slug.
#' @return The path written, invisibly.
#' @keywords internal
write_dev_update_config <- function(app_dir, url, app_slug) {
  check_feed_url(url)
  check_feed_slug(app_slug)
  # The check and the write are not atomic: R cannot create a file
  # exclusively, and the window is the time between these two adjacent calls.
  path <- check_dev_update_config_free(app_dir)
  write_lf_lines(c(
    DEV_UPDATE_CONFIG_MARKER,
    "provider: generic",
    paste0("url: ", yaml_quote(url)),
    paste0("updaterCacheDirName: ", yaml_quote(paste0(app_slug, "-updater")))
  ), path)
  invisible(path)
}

#' Remove `dev-app-update.yml` if the package wrote it
#'
#' @param app_dir App folder.
#' @return `TRUE` invisibly if a file was removed, otherwise `FALSE`.
#' @keywords internal
remove_dev_update_config <- function(app_dir) {
  path <- dev_update_config_path(app_dir)
  if (!is_dev_update_config_ours(path)) {
    return(invisible(FALSE))
  }
  invisible(file.remove(path))
}

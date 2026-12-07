#' Read the Bioconductor release table
#'
#' Reads the table that pairs each Bioconductor release with its R version
#' through pkgcache. This is the only place the table is read. Returns `NULL`
#' without an error when the table cannot be read, for example when offline.
#'
#' @return A data frame with character columns `bioc_version`, `r_version`
#'   (both "x.y") and `bioc_status`, or `NULL`.
#' @keywords internal
bioc_version_map_safe <- function() {
  map <- tryCatch(pkgcache::bioc_version_map(), error = function(e) NULL)
  if (is.null(map) || nrow(map) == 0L) {
    return(NULL)
  }
  data.frame(
    bioc_version = as.character(map$bioc_version),
    r_version = as.character(map$r_version),
    bioc_status = as.character(map$bioc_status),
    stringsAsFactors = FALSE
  )
}

#' Find the Bioconductor release for an R version
#'
#' Uses the release row for the R version, else the newest out-of-date row,
#' else the development row.
#'
#' @param r_version R version, such as "4.6.2" or "4.6".
#' @param map Release table from `bioc_version_map_safe()`.
#' @return A list with `release` and `status`, or `NULL` when `map` is `NULL`.
#'   Aborts as [bioc_r_minor()] does when `r_version` has no minor number, and
#'   with class `shinyelectron_bioc_no_release` when the table has no row for
#'   the R version; that condition holds the first line of its message,
#'   without the full stop, in `headline`.
#' @keywords internal
bioc_release_for_r <- function(r_version, map) {
  short <- bioc_r_minor(r_version)
  if (is.null(map)) {
    return(NULL)
  }
  rows <- map[map$r_version == short, , drop = FALSE]
  pick <- NULL
  for (status in c("release", "out-of-date", "devel")) {
    hit <- rows[rows$bioc_status == status, , drop = FALSE]
    if (nrow(hit) > 0L) {
      hit <- hit[order(package_version(hit$bioc_version), decreasing = TRUE), , drop = FALSE]
      pick <- hit[1L, ]
      break
    }
  }
  if (is.null(pick)) {
    # The headline is kept as a field too, for the check that goes on
    # without Bioconductor.
    headline <- paste("Bioconductor has no release for R", short)
    cli::cli_abort(
      c(
        "{headline}.",
        "i" = "Set {.field dependencies.r.version} to an R version that has a Bioconductor release, or remove the Bioconductor addresses from {.field dependencies.r.repos}."
      ),
      class = c("shinyelectron_bioc_no_release", "shinyelectron_dependency_unresolvable"),
      headline = headline
    )
  }
  list(release = pick$bioc_version, status = pick$bioc_status)
}

#' The first two numbers of an R version
#'
#' Bioconductor releases go with the first two numbers of an R version.
#'
#' @param r_version R version, such as "4.6.2" or "4.6", from
#'   `dependencies.r.version` or the newest portable R.
#' @return The version as "x.y". Aborts with classes
#'   `shinyelectron_bioc_bad_r_version` and
#'   `shinyelectron_dependency_unresolvable` when `r_version` has no minor
#'   number, such as "4", since [export()] stops on it.
#' @keywords internal
bioc_r_minor <- function(r_version) {
  version <- if (length(r_version) == 1L) {
    package_version(as.character(r_version), strict = FALSE)
  }
  if (is.null(version) || is.na(version)) {
    cli::cli_abort(
      c(
        "{.field dependencies.r.version} must be an R version with a minor number, such as {.val 4.6} or {.val 4.6.2}, not {.val {r_version}}.",
        "i" = "Bioconductor releases go with the first two numbers of an R version."
      ),
      class = c("shinyelectron_bioc_bad_r_version", "shinyelectron_dependency_unresolvable")
    )
  }
  format(version[, 1:2])
}

#' Find the R version of a Bioconductor release
#'
#' @param release Bioconductor release, such as "3.24".
#' @param map Release table from `bioc_version_map_safe()`.
#' @return The R version as "x.y", or `NULL` when unknown.
#' @keywords internal
bioc_release_r_version <- function(release, map) {
  if (is.null(map)) {
    return(NULL)
  }
  rows <- map[map$bioc_version == release, , drop = FALSE]
  if (nrow(rows) == 0L) {
    return(NULL)
  }
  rows$r_version[1L]
}

#' Find the current Bioconductor release
#'
#' @param map Release table from `bioc_version_map_safe()`.
#' @return The version of the row with status `release`, or `NULL`.
#' @keywords internal
bioc_current_release <- function(map) {
  if (is.null(map)) {
    return(NULL)
  }
  rows <- map[map$bioc_status == "release", , drop = FALSE]
  if (nrow(rows) == 0L) {
    return(NULL)
  }
  rows$bioc_version[1L]
}

#' Repository addresses for a Bioconductor release
#'
#' Always on bioconductor.org, as the apps' first-launch installer builds
#' them, and never on a mirror set on the build machine with
#' `options(BioC_mirror)` or `R_BIOC_MIRROR`. The addresses go to the users,
#' and [is_bioc_repo_url()] recognises Bioconductor by them.
#'
#' @param release Bioconductor release, such as "3.24".
#' @return A named character vector with `BioCsoft`, `BioCann` and `BioCexp`.
#' @keywords internal
bioc_repo_urls <- function(release) {
  base <- paste0("https://bioconductor.org/packages/", release)
  c(
    BioCsoft = paste0(base, "/bioc"),
    BioCann = paste0(base, "/data/annotation"),
    BioCexp = paste0(base, "/data/experiment")
  )
}

bioc_repo_pattern <- "^https?://(www\\.)?bioconductor\\.org/packages/([0-9]+\\.[0-9]+)/"

#' Recognise Bioconductor repository addresses
#'
#' @param url Character vector of repository addresses.
#' @return A logical vector.
#' @keywords internal
is_bioc_repo_url <- function(url) {
  grepl(bioc_repo_pattern, url)
}

#' Recognise Bioconductor addresses other than the three the export keeps
#'
#' The export replaces Bioconductor addresses with the software, annotation
#' and experiment repositories of one release. Addresses such as `workflows`
#' and `books` have no replacement.
#'
#' @param url Character vector of repository addresses.
#' @return A logical vector.
#' @keywords internal
is_bioc_extra_repo_url <- function(url) {
  tail <- trim_slashes(sub(bioc_repo_pattern, "", url))
  is_bioc_repo_url(url) & !tail %in% c("bioc", "data/annotation", "data/experiment")
}

#' Release named in a Bioconductor repository address
#'
#' @param url Character vector of repository addresses.
#' @return The release such as "3.24", or `NA` for other addresses.
#' @keywords internal
bioc_repo_release <- function(url) {
  out <- rep(NA_character_, length(url))
  hit <- is_bioc_repo_url(url)
  out[hit] <- sub(paste0(bioc_repo_pattern, ".*$"), "\\2", url[hit])
  out
}

#' Package Manager address for a Bioconductor repository
#'
#' Bioconductor's own repositories serve only sources on Linux. Posit Package
#' Manager serves Linux builds of each Bioconductor release for each Ubuntu
#' release, when R asks with its Linux user agent. The address names the
#' Ubuntu release with the shell variable `VERSION_CODENAME`, which a
#' Dockerfile `RUN` line sets by reading `/etc/os-release` before it starts R.
#'
#' @param url Bioconductor repository addresses, such as
#'   `"https://bioconductor.org/packages/3.24/bioc"`.
#' @return The same repositories on Package Manager.
#' @keywords internal
bioc_p3m_repo_url <- function(url) {
  sub(
    bioc_repo_pattern,
    "https://packagemanager.posit.co/bioconductor/__linux__/${VERSION_CODENAME}/latest/packages/\\2/",
    url
  )
}

#' Bioconductor releases for the dependency file
#'
#' Drops `future` rows and releases for R versions older than `min_r`.
#'
#' @param map Release table from `bioc_version_map_safe()`.
#' @param min_r Oldest R version to keep, as "x.y".
#' @return A list of lists with `release`, `r_version` and `status`, or `NULL`
#'   when `map` is `NULL`.
#' @keywords internal
bioc_release_table <- function(map = bioc_version_map_safe(), min_r = "4.4") {
  if (is.null(map)) {
    return(NULL)
  }
  keep <- map$bioc_status != "future" &
    package_version(map$r_version) >= package_version(min_r)
  map <- map[keep, , drop = FALSE]
  lapply(seq_len(nrow(map)), function(i) {
    list(
      release = map$bioc_version[i],
      r_version = map$r_version[i],
      status = map$bioc_status[i]
    )
  })
}

# Base and recommended packages that ship with R -- never need to be installed
BASE_R_PACKAGES <- c(
  "base", "compiler", "datasets", "grDevices", "graphics", "grid",
  "methods", "parallel", "splines", "stats", "stats4", "tcltk",
  "tools", "utils",
  "boot", "class", "cluster", "codetools", "foreign", "KernSmooth",
  "lattice", "MASS", "Matrix", "mgcv", "nlme", "nnet", "rpart",
  "spatial", "survival"
)

#' Detect R package dependencies from source files
#'
#' Uses `renv::dependencies()` to scan R source files for package
#' references. This catches `library()`, `require()`,
#' `pkg::func()`, `loadNamespace()`, and other patterns.
#'
#' @param appdir Character string. Path to the app directory.
#' @return Character vector of unique package names (sorted), excluding
#'   base and recommended R packages.
#' @keywords internal
detect_r_dependencies <- function(appdir) {
  if (!requireNamespace("renv", quietly = TRUE)) {
    cli::cli_abort(c(
      "The {.pkg renv} package is required to detect R dependencies",
      "i" = "Install with: {.code install.packages('renv')}"
    ))
  }

  deps_df <- tryCatch(
    renv::dependencies(appdir, quiet = TRUE),
    error = function(e) {
      cli::cli_warn(c(
        "Failed to detect R dependencies",
        "x" = "Error: {e$message}",
        "i" = "Falling back to empty dependency list"
      ))
      data.frame(Package = character(0))
    }
  )

  packages <- unique(deps_df$Package)
  packages <- setdiff(packages, BASE_R_PACKAGES)
  sort(packages)
}

#' Merge detected R dependencies with config declarations
#'
#' Combines auto-detected packages with user-declared packages from config.
#' When auto_detect is FALSE, only declared packages are used.
#'
#' @param detected Character vector of detected package names.
#' @param config_deps List from config$dependencies.
#' @return List with `packages` (character vector) and `repos` (list).
#' @keywords internal
merge_r_dependencies <- function(detected, config_deps) {
  repos <- config_deps$r$repos %||% SHINYELECTRON_DEFAULTS$dependencies$r$repos

  declared <- unlist(config_deps$r$packages %||% list())
  extra <- unlist(config_deps$extra_packages %||% list())

  packages <- if (isTRUE(config_deps$auto_detect %||% TRUE)) {
    sort(unique(c(detected, declared, extra)))
  } else {
    sort(unique(c(declared, extra)))
  }

  list(packages = packages, repos = repos)
}

#' Check that an app's R packages are on its repositories
#'
#' The `system`, `auto-download` and `container` strategies install an app's
#' R packages from `dependencies.r.repos` when the app first starts, and the
#' `bundled` strategy installs them from there at build time. A package the
#' repositories lack, such as one installed on the build machine from GitHub
#' or a local folder, stops the export here, before anything is downloaded.
#'
#' Each repository's source index is read without R's filters for the build
#' machine's R version and operating system, since the app's R may differ.
#' The check follows each package's `Depends`, `Imports` and `LinkingTo`
#' through the indexes it reads, so the packages the app needs through other
#' packages are checked too. One of those that is missing warns instead of
#' stopping the export.
#'
#' When packages are missing, or `repos` holds a Bioconductor address, the
#' check looks for them on the Bioconductor release for the app's R. When
#' that release has any of them, or a Bioconductor address was configured,
#' its software, annotation and experiment repositories replace the
#' configured Bioconductor addresses and go after the other repositories.
#' Under `system`, each user's R decides the release when the app first
#' starts, so the check uses the current release, leaves its addresses to the
#' app, and refuses a pinned release. When none of the configured
#' repositories could be read, the build is most likely offline, so the check
#' looks on Bioconductor only for an app that pins a release or lists a
#' Bioconductor address.
#'
#' A repository that cannot be read is passed over. When a package is on none
#' of the repositories that were read and one could not be read, or the
#' Bioconductor release table could not be read, the check warns and the
#' export goes on, so an offline build still works.
#'
#' @param packages Character vector. The app's R packages, without the local
#'   packages of a bundled build.
#' @param repos Character vector or list. Repository URLs.
#' @param strategy Character. The runtime strategy, for the advice given and
#'   the Bioconductor release.
#' @param lib.loc Character vector or `NULL`. Libraries to look in for the
#'   installed copy of a missing package.
#' @param r_version Character or `NULL`. The app's R version, such as
#'   `"4.6.2"`, which chooses the Bioconductor release. Ignored for
#'   `"system"`. When `NULL`, the current release is used.
#' @param bioconductor `NULL` or `TRUE` to look for missing packages on
#'   Bioconductor, `FALSE` not to, or a release such as `"3.24"` to look on
#'   that release.
#' @param local_deps Character vector. The packages the local packages of a
#'   bundled build need, from [local_r_package_deps()].
#' @return Invisibly, a list with `repos`, the repository URLs to install
#'   from; `bioconductor`, `NULL` when Bioconductor is not used, else a list
#'   with its `release` and `per_user`, `TRUE` when each user's R chooses the
#'   release; and `missing`, the packages needed through other packages that
#'   were not found, and those that could not be checked.
#' @keywords internal
check_r_packages_on_repos <- function(packages, repos, strategy, lib.loc = NULL,
                                      r_version = NULL, bioconductor = NULL,
                                      local_deps = character(0)) {
  per_user <- identical(strategy, "system")
  pin <- if (is.character(bioconductor)) bioconductor
  if (per_user && !is.null(pin)) {
    cli::cli_abort(c(
      "{.field dependencies.r.bioconductor} is {.val {pin}}, but under the {.val system} strategy each user's R decides the Bioconductor release.",
      "i" = "Remove the setting, or build with a strategy that provides R, such as {.val bundled}."
    ), class = "shinyelectron_bioc_pin_system")
  }

  direct <- setdiff(unique(c(packages, local_deps)), BASE_R_PACKAGES)
  repos <- unname(unlist(repos))
  result <- list(repos = repos, bioconductor = NULL, missing = character(0))
  if (length(direct) == 0) return(invisible(result))

  use_bioc <- !isFALSE(bioconductor)
  # A configured Bioconductor address says that the app uses Bioconductor,
  # not which release: that is chosen below.
  configured_bioc <- if (use_bioc) repos[is_bioc_repo_url(repos)] else character(0)
  other <- setdiff(repos, configured_bioc)
  automatic <- is.null(pin) && length(configured_bioc) == 0

  index <- read_repo_indexes(other)
  db <- index$db
  unread <- index$unread
  needs <- r_package_needs(direct, db)
  missing <- setdiff(c(direct, names(needs)), db[, "Package"])
  table_unread <- FALSE
  no_release_for <- NULL

  # When no repository could be read, the build is most likely offline, so an
  # app that does not say it uses Bioconductor is not sent to look there.
  offline <- length(unread) > 0 && length(unread) == length(other)
  if (length(configured_bioc) > 0 || (use_bioc && length(missing) > 0 && !(automatic && offline))) {
    map <- bioc_version_map_safe()
    r_short <- if (!per_user && !is.null(r_version)) format(package_version(r_version)[, 1:2])
    pick <- if (automatic) {
      # Nothing says that the app uses Bioconductor, so an R it has no release
      # for leaves the missing packages to the error below.
      tryCatch(bioc_release_for_app(map, r_short),
               shinyelectron_bioc_no_release = function(e) e)
    } else {
      bioc_release_for_app(map, r_short, pin)
    }

    if (is.null(pick)) {
      table_unread <- TRUE
    } else if (inherits(pick, "shinyelectron_bioc_no_release")) {
      no_release_for <- r_short
    } else {
      urls <- unname(bioc_repo_urls(pick$release))
      bioc_index <- read_repo_indexes(urls)
      found <- intersect(missing, bioc_index$db[, "Package"])
      # The configured repositories come first, so they win for a package
      # that Bioconductor has too.
      db <- rbind(db, bioc_index$db)
      unread <- c(unread, bioc_index$unread)
      needs <- r_package_needs(direct, db)
      missing <- setdiff(c(direct, names(needs)), db[, "Package"])

      if (length(found) > 0 || length(configured_bioc) > 0) {
        result$repos <- unique(c(other, if (!per_user) urls))
        result$bioconductor <- list(release = pick$release, per_user = per_user)
        tell_bioc_release(pick, found, bioc_repo_release(configured_bioc), per_user)
      }
    }
  }

  if (length(missing) == 0) return(invisible(result))
  result$missing <- missing
  n <- length(missing)

  # A package not found on the repositories that were read may be on one that
  # was not, so this is a warning and the export goes on.
  if (length(unread) > 0 || table_unread) {
    where <- if (table_unread) "on {.field dependencies.r.repos} or Bioconductor" else "on {.field dependencies.r.repos}"
    cli::cli_warn(c(
      if (length(unread) > 0) "Could not read the package index of {.url {unread}}.",
      if (table_unread) "Could not read Bioconductor's release table.",
      "i" = paste0("The export did not check that {cli::qty(n)}{?this package is/these packages are} ", where, ": {.pkg {missing}}.")
    ), class = "shinyelectron_repos_unreachable")
    return(invisible(result))
  }

  missing_direct <- intersect(direct, missing)
  if (length(missing_direct) == 0) {
    # Builds of apps that never reach these packages work today, so a package
    # needed only through another one does not stop the export.
    needed_by <- needs[missing]
    bullets <- stats::setNames(
      sprintf("{.pkg {missing[[%1$d]]}}, needed by {.pkg {needed_by[[%1$d]]}}", seq_len(n)),
      rep("x", n)
    )
    cli::cli_warn(c(
      "{cli::qty(n)}{?A package/Packages} the app needs through other packages {?is/are} not on {.field dependencies.r.repos}:",
      bullets,
      "i" = "The app may fail when it uses {cli::qty(n)}{?it/them}. Add a repository that has {?it/them} to {.field dependencies.r.repos}."
    ), class = "shinyelectron_r_dependencies_unavailable")
    return(invisible(result))
  }

  missing <- missing_direct
  n <- length(missing)
  origins <- vapply(missing, r_package_origin, character(1), lib.loc = lib.loc)
  bullets <- stats::setNames(
    sprintf("{.pkg {missing[[%1$d]]}}: {origins[[%1$d]]}", seq_len(n)),
    rep("x", n)
  )
  local_fix <- if (identical(strategy, "bundled")) {
    "or list {cli::qty(n)}{?its/their} source{?s} under {.field dependencies.r.local_packages}"
  } else {
    "or build with the {.val bundled} strategy and list {cli::qty(n)}{?its/their} source{?s} under {.field dependencies.r.local_packages}"
  }
  no_release <- if (!is.null(no_release_for)) {
    "Bioconductor has no release for R {no_release_for}, so the export did not look for {cli::qty(n)}{?it/them} there."
  }
  cli::cli_abort(c(
    "{cli::qty(n)}{?A package/Packages} the app uses {?is/are} not on {.field dependencies.r.repos}:",
    bullets,
    "i" = no_release,
    "i" = paste0("Add a repository that has {cli::qty(n)}{?it/them} to {.field dependencies.r.repos}, such as an r-universe address, ", local_fix, "."),
    "i" = "If the app runs without {cli::qty(n)}{?it/them}, set {.field dependencies.auto_detect} to {.val false} and list the packages it needs under {.field dependencies.r.packages}."
  ), class = "shinyelectron_r_packages_unavailable")
}

# Read the source index of each of `repos`, without R's filters for the build
# machine's R version and operating system. Returns `db`, the Package,
# Depends, Imports and LinkingTo fields of every package read, in the order of
# `repos`, and `unread`, the repositories that could not be read.
read_repo_indexes <- function(repos) {
  fields <- c("Package", "Depends", "Imports", "LinkingTo")
  db <- matrix(character(0), ncol = length(fields), dimnames = list(NULL, fields))
  unread <- character(0)
  for (repo in repos) {
    # R answers an index it cannot read with a warning and no rows, and an
    # empty repository with no rows alone.
    index <- tryCatch(
      utils::available.packages(repos = repo, type = "source", filters = "duplicates"),
      warning = function(w) NULL,
      error = function(e) NULL
    )
    if (is.null(index)) {
      unread <- c(unread, repo)
    } else {
      db <- rbind(db, index[, fields, drop = FALSE])
    }
  }
  list(db = db, unread = unread)
}

# The packages that `roots` need through the Depends, Imports and LinkingTo
# fields of `db`, followed as far as `db` goes, leaving out `roots` and base
# packages. Returns, for each package needed, a package that needs it, named
# by the package needed. Where `db` lists a package twice, the first entry
# counts, as it does for install.packages().
r_package_needs <- function(roots, db) {
  needs <- character(0)
  next_round <- roots
  while (length(next_round) > 0) {
    deps <- tools::package_dependencies(next_round, db = db,
                                        which = c("Depends", "Imports", "LinkingTo"))
    needed <- as.character(unlist(deps, use.names = FALSE))
    by <- rep(names(deps), lengths(deps))
    new <- !duplicated(needed) & !needed %in% c(roots, names(needs), BASE_R_PACKAGES)
    needs <- c(needs, stats::setNames(by[new], needed[new]))
    next_round <- needed[new]
  }
  needs
}

# The Bioconductor release to look for an app's packages on: `pin` when set,
# else the release for `r_short`, the app's R as "x.y", else the current
# release. Returns a list with `release`, `status` (`NULL` for a pin) and
# `r_version`, the R it goes with as "x.y", or `NULL` when `map` could not be
# read.
bioc_release_for_app <- function(map, r_short = NULL, pin = NULL) {
  if (is.null(map)) return(NULL)

  if (!is.null(pin)) {
    pin_r <- bioc_release_r_version(pin, map)
    if (is.null(pin_r)) {
      cli::cli_abort(
        "{.field dependencies.r.bioconductor} is {.val {pin}}, which is not a Bioconductor release.",
        class = "shinyelectron_bioc_release_mismatch"
      )
    }
    if (!is.null(r_short) && pin_r != r_short) {
      cli::cli_abort(c(
        "{.field dependencies.r.bioconductor} is {.val {pin}}, the Bioconductor release for R {pin_r}, but the app uses R {r_short}.",
        "i" = "Remove the setting to use the release for R {r_short}, or set {.field dependencies.r.version} to an R {pin_r} version."
      ), class = "shinyelectron_bioc_release_mismatch")
    }
    return(list(release = pin, status = NULL, r_version = pin_r))
  }

  pick <- if (is.null(r_short)) {
    current <- bioc_current_release(map)
    if (!is.null(current)) list(release = current, status = "release")
  } else {
    bioc_release_for_r(r_short, map)
  }
  if (is.null(pick)) return(NULL)
  pick$r_version <- r_short %||% bioc_release_r_version(pick$release, map)
  pick
}

# Say which Bioconductor release the app's packages come from: `pick` from
# bioc_release_for_app(), `found` the packages found there, `old` the
# releases of the configured Bioconductor addresses.
tell_bioc_release <- function(pick, found, old, per_user) {
  release <- pick$release
  if (per_user) {
    old <- unique(old)
    if (length(old) > 0) {
      cli::cli_inform("Replacing Bioconductor {old} in {.field dependencies.r.repos} with the release for each user's R, which the app adds when it first starts.")
    }
    if (length(found) > 0) {
      cli::cli_inform("{.pkg {found}} {?is/are} on Bioconductor {release}, the current release. The app adds the release for each user's R when it first starts.")
    }
    return(invisible())
  }

  old <- setdiff(old, release)
  if (length(old) > 0) {
    cli::cli_inform("Replacing Bioconductor {old} in {.field dependencies.r.repos} with {release}, the release for R {pick$r_version}.")
  }
  if (length(found) > 0) {
    cli::cli_inform("{.pkg {found}} {?is/are} on Bioconductor {release}, the release for R {pick$r_version}; adding its repositories.")
  }
  if (identical(pick$status, "devel")) {
    cli::cli_warn(c(
      "Bioconductor {release}, the release for R {pick$r_version}, is Bioconductor's development version, whose packages can change from day to day.",
      "i" = "To use a finished release, set {.field dependencies.r.version} to an earlier R version."
    ), class = "shinyelectron_bioc_devel")
  }
  invisible()
}

#' Where the installed copy of an R package came from
#'
#' Reads the fields that remotes, pak and R repositories write into an
#' installed package's DESCRIPTION.
#'
#' @param package Character. A package name.
#' @param lib.loc Character vector or `NULL`. Libraries to look in.
#' @return A phrase such as `"installed here from GitHub (user/repo)"`.
#' @keywords internal
r_package_origin <- function(package, lib.loc = NULL) {
  desc <- suppressWarnings(utils::packageDescription(package, lib.loc = lib.loc))
  if (!inherits(desc, "packageDescription")) return("not installed here")

  type <- tolower(desc$RemoteType %||% "")
  hosts <- c(github = "GitHub", gitlab = "GitLab", bitbucket = "Bitbucket")
  if (type %in% names(hosts) && !is.null(desc$RemoteUsername) && !is.null(desc$RemoteRepo)) {
    return(sprintf("installed here from %s (%s/%s)", hosts[[type]],
                   desc$RemoteUsername, desc$RemoteRepo))
  }
  if (type == "local") return("installed here from a local source")
  if (!is.null(desc$RemoteUrl)) return(paste("installed here from", desc$RemoteUrl))
  if (!is.null(desc$Repository)) return(paste("installed here from", desc$Repository))
  "installed here from a local source"
}

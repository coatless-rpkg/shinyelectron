#' Query Linux system package names for a set of R packages
#'
#' Resolves the distribution system packages required by `pkgs` and their
#' recursive dependencies using the Posit Package Manager system-requirements
#' service. Returns `character(0)` on any failure so callers degrade gracefully
#' (a user can still name packages via `dependencies.system_packages`).
#'
#' Queried over HTTP directly rather than through `pak::pkg_sysreqs()`, whose
#' resolver returns an empty mapping in common configurations even when the
#' underlying data is available.
#'
#' Package Manager rejects a whole query that names one package it does not
#' know, and its CRAN and Bioconductor sources each know only their own
#' packages. With `bioc_release`, the packages on that Bioconductor release
#' are asked of the Bioconductor source, and the rest of CRAN. The
#' Bioconductor source does not include the CRAN packages that Bioconductor
#' packages need, so those are added to the CRAN query. When the service
#' rejects that query, CRAN is asked again for the app's own CRAN packages,
#' but not when the service could not be reached at all.
#'
#' @param pkgs Character vector of R package names.
#' @param distribution Linux distribution, e.g. `"ubuntu"` or `"redhat"`.
#' @param release Distribution release, e.g. `"24.04"` or `"9"`.
#' @param bioc_release Bioconductor release, such as `"3.24"`, whose packages
#'   are among `pkgs`, or `NULL` when the app uses no Bioconductor packages.
#' @return Character vector of system package names (sorted, de-duplicated).
#' @keywords internal
query_sysreqs <- function(pkgs, distribution = "ubuntu", release = "24.04",
                          bioc_release = NULL) {
  pkgs <- unique(pkgs[nzchar(pkgs)])
  if (length(pkgs) == 0) return(character(0))

  # What Package Manager's `source` gives for `names`: `packages`, the system
  # packages, or NULL when the request fails, and `offline`, whether it failed
  # in a way that means the service could not be reached at all, such as a
  # host name that does not resolve. Package Manager answers a name the
  # source does not know with an HTTP error. How R words a failure depends
  # on the download method, so only the wordings of a network failure that
  # R's own methods use count as offline; any other failure may be a
  # rejection.
  ask <- function(source, names, query = "") {
    if (length(names) == 0) return(list(packages = character(0), offline = FALSE))
    url <- paste0(
      "https://packagemanager.posit.co/__api__/repos/", source, "/sysreqs",
      "?all=false&distribution=", distribution, "&release=", release, query,
      paste0("&pkgname=", utils::URLencode(names, reserved = TRUE), collapse = "")
    )
    tmp <- tempfile(fileext = ".json")
    on.exit(unlink(tmp), add = TRUE)
    said <- new.env(parent = emptyenv())
    said$messages <- character(0)
    ok <- tryCatch(
      withCallingHandlers(
        identical(utils::download.file(url, tmp, quiet = TRUE, mode = "wb"), 0L),
        warning = function(w) said$messages <- c(said$messages, conditionMessage(w))
      ),
      error = function(e) {
        said$messages <- c(said$messages, conditionMessage(e))
        FALSE
      }
    )
    if (!ok) {
      return(list(packages = NULL, offline = any(grepl(offline_pattern, said$messages, ignore.case = TRUE))))
    }
    parsed <- tryCatch(
      jsonlite::fromJSON(tmp, simplifyVector = FALSE),
      error = function(e) NULL
    )
    reqs <- parsed$requirements
    if (is.null(reqs)) return(list(packages = NULL, offline = FALSE))
    list(
      packages = as.character(unlist(lapply(reqs, function(r) r$requirements$packages))),
      offline = FALSE
    )
  }
  # libcurl's words for a host that cannot be found or reached, and
  # Windows' wininet's.
  offline_pattern <- paste(
    "resolve host", "resolve proxy", "couldn't connect", "failed to connect",
    "timeout was reached", "timed out", "connection refused",
    "server name or address could not be resolved", "cannot connect",
    sep = "|"
  )

  cran <- pkgs
  bioc <- character(0)
  needed <- character(0)
  if (!is.null(bioc_release)) {
    db <- read_repo_indexes(unname(bioc_repo_urls(bioc_release)))$db
    bioc <- intersect(pkgs, db[, "Package"])
    cran <- setdiff(pkgs, bioc)
    needed <- setdiff(names(r_package_needs(bioc, db)), c(cran, db[, "Package"]))
  }

  from_cran <- ask("cran", c(cran, needed))
  if (is.null(from_cran$packages) && !from_cran$offline && length(needed) > 0) {
    # A package that only Bioconductor packages need may have left CRAN.
    # When the service could not be reached at all, asking again would fail
    # the same way.
    from_cran <- ask("cran", cran)
  }
  from_bioc <- ask("bioconductor", bioc, paste0("&bioc_version=", bioc_release))

  sys <- as.character(c(from_cran$packages, from_bioc$packages))
  sort(unique(sys[nzchar(sys)]))
}

#' Generate a dependency manifest file
#'
#' Creates a JSON manifest describing the packages an app needs.
#' This manifest is written into the Electron app and used by the
#' auto-download and container strategies to install packages at runtime.
#'
#' @param packages Character vector of package names.
#' @param language Character string: "r" or "python".
#' @param repos List of R repository URLs (for language = "r").
#' @param index_urls List of Python index URLs (for language = "python").
#' @param local_packages Character vector. Names of R packages installed from
#'   `dependencies.r.local_packages`. They stay in the manifest but are left
#'   out of the system-requirements lookup, which only knows repository
#'   packages and rejects the whole query when one name is unknown.
#' @param requirements Character vector. For Python, the requirement specs to
#'   install, with their versions and environment markers. `NULL` installs
#'   `packages` by name.
#' @param bioconductor `NULL` or the `bioconductor` list that
#'   [resolve_app_dependencies()] returns. When its `per_user` is `TRUE`, the
#'   file lists the Bioconductor releases and their R versions, so each user's
#'   R can pick its release. Its `release` tells the system-requirements
#'   lookup which packages are on Bioconductor.
#' @return Character string of JSON content.
#' @keywords internal
generate_dependency_manifest <- function(packages, language,
                                         repos = NULL, index_urls = NULL,
                                         local_packages = character(0),
                                         requirements = NULL,
                                         bioconductor = NULL) {
  manifest <- list(
    schema_version = MANIFEST_SCHEMA_VERSION,
    language = language,
    packages = as.list(packages),
    binary_only = TRUE
  )

  # as.list() keeps a single repository or index a JSON array, which is what
  # the backends and the container entrypoints iterate over.
  if (language == "r") {
    manifest$repos <- as.list(unlist(
      repos %||% SHINYELECTRON_DEFAULTS$dependencies$r$repos
    ))
  } else if (language == "python") {
    manifest$index_urls <- as.list(unlist(
      index_urls %||% SHINYELECTRON_DEFAULTS$dependencies$python$index_urls
    ))
    # The backends check `packages` by name and install the specs of the
    # missing ones.
    manifest$requirements <- as.list(requirements %||% packages)
  }

  if (language == "r" && isTRUE(bioconductor$per_user)) {
    releases <- bioc_release_table()
    if (is.null(releases)) {
      cli::cli_warn(c(
        "Could not read Bioconductor's release table, so the dependency file lists no Bioconductor releases.",
        "i" = "Each user's R needs the table to choose its Bioconductor release when the app first starts. Build again with a network connection."
      ), class = "shinyelectron_bioc_table_unread")
    }
    manifest$bioconductor <- list(
      per_user = TRUE,
      release_at_build = bioconductor$release,
      releases = releases %||% list()
    )
  }

  # Look up Linux system dependencies at build time. The service reports one
  # distribution per call, so query Debian/Ubuntu and Fedora/RedHat separately.
  # as.list() forces JSON array shape so the JS consumer can iterate even when
  # a distro has exactly one system package.
  if (language == "r" && length(packages) > 0) {
    sysreq_packages <- setdiff(packages, local_packages)
    bioc_release <- bioconductor$release
    manifest$system_deps <- list(
      debian = as.list(query_sysreqs(sysreq_packages, "ubuntu", "24.04", bioc_release)),
      fedora = as.list(query_sysreqs(sysreq_packages, "redhat", "9", bioc_release))
    )
  }

  jsonlite::toJSON(manifest, pretty = TRUE, auto_unbox = TRUE)
}

#' Resolve application dependencies
#'
#' Top-level function that detects, merges, and returns the final list of
#' package dependencies for an app. Called from export() for native app types.
#'
#' @param appdir Character string. Path to the app directory.
#' @param app_type Character string. The app type (`"r-shiny"` or `"py-shiny"`).
#' @param runtime_strategy Character string. The resolved runtime strategy.
#'   Returns NULL when `"shinylive"`, since shinylive manages its own deps.
#' @param config List. The effective configuration.
#' @param platform Character or `NULL`. The first target platform, whose
#'   newest portable R the app uses when `dependencies.r.version` sets none.
#'   `NULL` for the build machine.
#' @return List with `packages`, `language`, `repos` and `bioconductor` (the
#'   release the check chose, or `NULL`), or for Python `requirements` and
#'   `index_urls`; NULL for the shinylive strategy.
#' @keywords internal
resolve_app_dependencies <- function(appdir, app_type, runtime_strategy, config,
                                     platform = NULL) {
  if (runtime_strategy == "shinylive") {
    return(NULL)
  }

  config_deps <- config$dependencies %||% SHINYELECTRON_DEFAULTS$dependencies

  if (grepl("^r-", app_type)) {
    detected <- detect_r_dependencies(appdir)
    merged <- merge_r_dependencies(detected, config_deps)
    # Local packages are only installed into a bundled R library, so only a
    # bundled build can do without them on the repositories.
    local_packages <- if (identical(runtime_strategy, "bundled")) {
      configured_local_r_packages(config_deps$r$local_packages, appdir)
    } else {
      list()
    }
    local_names <- local_r_package_names(local_packages)
    # The Bioconductor release goes with the app's R. Finding the newest R
    # needs the network, so the check asks for the version only when it
    # looks on Bioconductor, and never for the system strategy, which leaves
    # R to each user.
    checked <- check_r_packages_on_repos(
      setdiff(merged$packages, local_names), merged$repos, runtime_strategy,
      r_version = function() resolve_runtime_version("r", config, platform = platform),
      bioconductor = config_deps$r$bioconductor,
      local_deps = setdiff(local_r_package_deps(local_packages), local_names)
    )
    list(
      language = "r",
      packages = merged$packages,
      repos = checked$repos,
      bioconductor = checked$bioconductor
    )
  } else {
    merged <- resolve_py_dependencies(appdir, config_deps)
    list(
      language = "python",
      packages = merged$packages,
      requirements = merged$requirements,
      index_urls = merged$index_urls
    )
  }
}

# The configured local R packages. export() has read them into the config by
# now; app_check() passes the entries as written, which are read here against
# the app directory.
configured_local_r_packages <- function(local_packages, appdir) {
  if (length(local_packages) == 0) return(list())
  if (!inherits(local_packages, "shinyelectron_local_packages")) {
    local_packages <- tryCatch(
      resolve_local_packages(local_packages, base_dir = appdir),
      error = function(e) list()
    )
  }
  local_packages
}

#' Detect an app's package dependencies
#'
#' Scans a Shiny app's source for the R or Python packages it uses, with the
#' same detection shinyelectron applies at build time. This is useful before a
#' shinylive build, in CI especially, because `shinylive::export()` compiles the
#' WebAssembly bundle from the packages installed in the current session, so an
#' app's dependencies must be installed before conversion.
#'
#' @param appdir Character string. Path to the app or multi-app suite directory.
#' @param app_type Character string or `NULL`. `"r-shiny"` or `"py-shiny"`, or
#'   `NULL` to autodetect from `appdir`.
#' @return Character vector of detected package names, excluding base R packages
#'   (for R) or the Python standard library (for Python).
#' @examples
#' # Detect the packages a bundled example app uses
#' app_dependencies(example_app("r"))
#' @export
app_dependencies <- function(appdir, app_type = NULL) {
  if (is.null(app_type)) {
    # A single app autodetects from its entrypoint; a multi-app suite has none,
    # so fall back to the file types present under appdir.
    app_type <- tryCatch(detect_app_type(appdir), error = function(e) NULL)
  }
  if (is.null(app_type)) {
    has_r  <- length(list.files(appdir, pattern = "\\.[Rr]$", recursive = TRUE)) > 0
    has_py <- length(list.files(appdir, pattern = "\\.py$", recursive = TRUE)) > 0
    app_type <- if (has_py && !has_r) "py-shiny" else if (has_r) "r-shiny" else NULL
    if (is.null(app_type)) {
      cli::cli_abort(c(
        "Could not determine the app language for {.path {appdir}}.",
        "i" = "Pass {.arg app_type} explicitly (\"r-shiny\" or \"py-shiny\")."
      ))
    }
  }
  if (grepl("^r", app_type)) {
    detect_r_dependencies(appdir)
  } else {
    detect_py_dependencies(appdir)
  }
}

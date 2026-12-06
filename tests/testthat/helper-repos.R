# Turn off the check that an app's R packages are on its repositories, which
# reads each repository's package index over the network, for tests about
# something else.
local_no_repo_check <- function(env = parent.frame()) {
  testthat::local_mocked_bindings(
    check_r_packages_on_repos = function(packages, repos, ...) {
      invisible(list(repos = unlist(repos), bioconductor = NULL, missing = character(0)))
    },
    .env = env
  )
}

# A CRAN-like repository on disk whose source index lists `packages`, given
# as a file:// URL. `fields` adds lines to the named packages' entries.
local_cran_repo <- function(packages, fields = character(), env = parent.frame()) {
  dir <- withr::local_tempdir(.local_envir = env)
  contrib <- file.path(dir, "src", "contrib")
  dir.create(contrib, recursive = TRUE)
  entries <- vapply(packages, function(p) {
    paste(c(paste0("Package: ", p), "Version: 1.0.0", fields[names(fields) == p]),
          collapse = "\n")
  }, character(1))
  writeLines(paste(entries, collapse = "\n\n"), file.path(contrib, "PACKAGES"))
  path <- normalizePath(dir, winslash = "/")
  paste0("file://", if (startsWith(path, "/")) "" else "/", path)
}

# A library folder holding a DESCRIPTION for each of `descriptions`, a named
# list of extra DESCRIPTION lines.
local_fake_library <- function(descriptions, env = parent.frame()) {
  lib <- withr::local_tempdir(.local_envir = env)
  for (pkg in names(descriptions)) {
    dir.create(file.path(lib, pkg))
    writeLines(c(paste0("Package: ", pkg), "Version: 0.1.0", descriptions[[pkg]]),
               file.path(lib, pkg, "DESCRIPTION"))
  }
  lib
}

# Turn off the lookup of the newest portable R that an export makes when no R
# version is set, for tests about something else. Every platform then finds R
# 4.6.2.
local_no_r_lookup <- function(env = parent.frame()) {
  testthat::local_mocked_bindings(
    github_latest_release_tag = function(repo, timeout = 5) "v4.6.2",
    r_latest_version = function() "4.6.2",
    .env = env
  )
}

# Turn off the lookup of the newest Electron that export() makes to check
# support, for tests about something else.
local_no_electron_lookup <- function(env = parent.frame()) {
  testthat::local_mocked_bindings(
    electron_latest_version = function() "45.5.0",
    .env = env
  )
}

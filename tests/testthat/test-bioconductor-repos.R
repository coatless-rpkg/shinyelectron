# The repository check follows each package's dependencies and, when packages
# are missing, adds the Bioconductor release that goes with the app's R.

test_that("a CRAN-only app never reads the Bioconductor release table", {
  skip_if_not_installed("mockery")
  cran <- local_cran_repo(c("shiny", "htmltools"), fields = c(shiny = "Imports: htmltools"))
  map <- mockery::mock()
  local_mocked_bindings(bioc_version_map_safe = map)

  expect_silent(
    res <- check_r_packages_on_repos("shiny", cran, "bundled", r_version = "4.6.2")
  )

  mockery::expect_called(map, 0)
  expect_equal(res, list(repos = cran, bioconductor = NULL, missing = character(0)))
})

test_that("a missing package found on Bioconductor adds its three repositories after the configured ones", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc(soft = "Biostrings")

  expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                     r_version = "4.6.2"),
    "Bioconductor 3.24"
  )

  expect_equal(res$repos, c(cran, unname(bioc)))
  expect_equal(res$bioconductor, list(release = "3.24", per_user = FALSE))
  expect_equal(res$missing, character(0))
})

test_that("an R version given as a function is asked for only by the Bioconductor lookup", {
  skip_if_not_installed("mockery")
  cran <- local_cran_repo("shiny")
  version <- mockery::mock("4.5.1", cycle = TRUE)

  expect_silent(check_r_packages_on_repos("shiny", cran, "bundled", r_version = version))
  mockery::expect_called(version, 0)

  local_fake_bioc(soft = "Biostrings")
  expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                     r_version = version),
    "Bioconductor 3.22, the release for R 4.5"
  )
  mockery::expect_called(version, 1)
  expect_equal(res$bioconductor$release, "3.22")
})

test_that("a CRAN package's Bioconductor dependency triggers the lookup", {
  cran <- local_cran_repo(c("shiny", "WGCNA"), fields = c(WGCNA = "Imports: impute"))
  bioc <- local_fake_bioc(soft = "impute")

  expect_message(
    res <- check_r_packages_on_repos("WGCNA", cran, "bundled", r_version = "4.6.2"),
    "impute"
  )

  expect_equal(res$repos, c(cran, unname(bioc)))
})

test_that("a local package's Bioconductor dependency triggers the lookup", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc(soft = "Biostrings")

  expect_message(
    res <- check_r_packages_on_repos("shiny", cran, "bundled", r_version = "4.6.2",
                                     local_deps = "Biostrings"),
    "Biostrings"
  )

  expect_equal(res$repos, c(cran, unname(bioc)))
})

test_that("a dependency still missing after the lookup warns and names who needs it", {
  cran <- local_cran_repo("foo", fields = c(foo = "Imports: ghost"))
  local_fake_bioc()

  w <- expect_warning(
    res <- check_r_packages_on_repos("foo", cran, "bundled", r_version = "4.6.2"),
    class = "shinyelectron_r_dependencies_unavailable"
  )

  expect_match(conditionMessage(w), "ghost", fixed = TRUE)
  expect_match(conditionMessage(w), "foo", fixed = TRUE)
  expect_equal(res$repos, cran)
  expect_equal(res$missing, "ghost")
})

test_that("a package the app uses that is still missing stops, as today", {
  cran <- local_cran_repo("shiny")
  lib <- local_fake_library(list())
  local_fake_bioc(soft = "Biostrings")

  err <- expect_error(
    check_r_packages_on_repos(c("inhouse", "shiny"), cran, "bundled", lib.loc = lib,
                              r_version = "4.6.2"),
    class = "shinyelectron_r_packages_unavailable"
  )
  expect_match(conditionMessage(err), "inhouse", fixed = TRUE)
})

test_that("bioconductor: false keeps today's error", {
  skip_if_not_installed("mockery")
  cran <- local_cran_repo("shiny")
  lib <- local_fake_library(list())
  map <- mockery::mock()
  local_mocked_bindings(bioc_version_map_safe = map)

  expect_error(
    check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled", lib.loc = lib,
                              r_version = "4.6.2", bioconductor = FALSE),
    class = "shinyelectron_r_packages_unavailable"
  )
  mockery::expect_called(map, 0)
})

test_that("a pinned release that matches the app's R is used", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")

  expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                     r_version = "4.6.2", bioconductor = "3.23"),
    "Bioconductor 3.23"
  )

  expect_equal(res$bioconductor$release, "3.23")
})

test_that("a pinned release for another R stops", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")

  err <- expect_error(
    check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                              r_version = "4.6.2", bioconductor = "3.22"),
    class = "shinyelectron_bioc_release_mismatch"
  )
  expect_match(conditionMessage(err), "3.22", fixed = TRUE)
  expect_match(conditionMessage(err), "4.5", fixed = TRUE)
  expect_match(conditionMessage(err), "4.6", fixed = TRUE)
})

test_that("a pinned release stops under system", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")

  expect_error(
    check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "system",
                              bioconductor = "3.24"),
    class = "shinyelectron_bioc_pin_system"
  )
})

test_that("system leaves the Bioconductor addresses to the app", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc(soft = "Biostrings")

  # The build machine's R does not choose the release under system.
  expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "system",
                                     r_version = "4.5.1"),
    "Bioconductor 3.24"
  )

  expect_equal(res$repos, cran)
  expect_false(any(res$repos %in% bioc))
  expect_equal(res$bioconductor, list(release = "3.24", per_user = TRUE))
})

test_that("configured Bioconductor addresses are replaced by the matching release", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc()
  old <- "https://bioconductor.org/packages/3.22/bioc"

  # Nothing is missing: the configured address alone says the app uses
  # Bioconductor.
  expect_message(
    res <- check_r_packages_on_repos("shiny", c(cran, old), "bundled", r_version = "4.6.2"),
    "3.22"
  )

  expect_false(any(grepl("3.22", res$repos, fixed = TRUE)))
  expect_equal(res$repos, c(cran, unname(bioc)))
  expect_equal(res$bioconductor$release, "3.24")
})

test_that("the devel branch is used with a warning", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")

  expect_message(
    w <- expect_warning(
      res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                       r_version = "4.7.0"),
      class = "shinyelectron_bioc_devel"
    ),
    "Bioconductor 3.25"
  )

  expect_match(conditionMessage(w), "dependencies.r.version", fixed = TRUE)
  expect_equal(res$bioconductor$release, "3.25")
})

test_that("an unreadable release table warns and goes on", {
  cran <- local_cran_repo("shiny")
  local_mocked_bindings(
    bioc_version_map_safe = function() NULL,
    bioc_repo_urls = function(release) stop("the release table was not read")
  )

  w <- expect_warning(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                     r_version = "4.6.2"),
    class = "shinyelectron_repos_unreachable"
  )

  expect_match(conditionMessage(w), "Biostrings", fixed = TRUE)
  expect_equal(res, list(repos = cran, bioconductor = NULL, missing = "Biostrings"))
})

test_that("a configured r-universe stays first", {
  cran <- local_cran_repo("shiny")
  univ <- local_cran_repo("inhouse")
  bioc <- local_fake_bioc(soft = "Biostrings")

  expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "inhouse", "shiny"), c(cran, univ),
                                     "bundled", r_version = "4.6.2"),
    "Biostrings"
  )

  expect_equal(res$repos, c(cran, univ, unname(bioc)))
})

test_that("a package on a configured repository and Bioconductor comes from the configured one", {
  cran <- local_cran_repo("shiny")
  univ <- local_cran_repo("pkgX")
  # Bioconductor's pkgX needs a package found nowhere, so following it would
  # leave that package missing.
  bioc <- local_fake_bioc(soft = c("pkgX", "Biostrings"), fields = c(pkgX = "Imports: ghost"))

  msg <- expect_message(
    res <- check_r_packages_on_repos(c("Biostrings", "pkgX", "shiny"), c(cran, univ),
                                     "bundled", r_version = "4.6.2"),
    "Biostrings"
  )

  expect_no_match(conditionMessage(msg), "pkgX", fixed = TRUE)
  expect_equal(res$repos, c(cran, univ, unname(bioc)))
  expect_equal(anyDuplicated(res$repos), 0L)
  expect_equal(res$missing, character(0))
})

test_that("an R without a Bioconductor release keeps the missing-package error", {
  cran <- local_cran_repo("shiny")
  lib <- local_fake_library(list(
    ghpkg = c("RemoteType: github", "RemoteUsername: me", "RemoteRepo: ghpkg")
  ))
  local_fake_bioc(soft = "Biostrings")

  # fake_map() has only a future row for R 4.8.
  err <- expect_error(
    check_r_packages_on_repos(c("ghpkg", "shiny"), cran, "bundled", lib.loc = lib,
                              r_version = "4.8.0"),
    class = "shinyelectron_r_packages_unavailable"
  )
  expect_match(conditionMessage(err), "ghpkg", fixed = TRUE)
  expect_match(conditionMessage(err), "R 4.8", fixed = TRUE)
})

test_that("an R version without a minor number stops with a plain message, also with a pin", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")

  for (version in c("4", "R")) {
    for (pin in list(NULL, "3.24")) {
      err <- expect_error(
        check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                  r_version = version, bioconductor = pin),
        class = "shinyelectron_bioc_bad_r_version"
      )
      expect_s3_class(err, "shinyelectron_dependency_unresolvable")
      expect_match(conditionMessage(err), "dependencies.r.version", fixed = TRUE)
      expect_match(conditionMessage(err), "minor number", fixed = TRUE)
    }
  }
})

test_that("a configured Bioconductor address on an R without a release stops", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc()

  expect_error(
    check_r_packages_on_repos("shiny", c(cran, "https://bioconductor.org/packages/3.24/bioc"),
                              "bundled", r_version = "4.8.0"),
    class = "shinyelectron_bioc_no_release"
  )
})

test_that("an unreachable repository does not send a CRAN-only app to Bioconductor", {
  skip_if_not_installed("mockery")
  map <- mockery::mock()
  local_mocked_bindings(bioc_version_map_safe = map)

  w <- expect_warning(
    check_r_packages_on_repos("shiny", "file:///shinyelectron-no-such-repository", "system"),
    class = "shinyelectron_repos_unreachable"
  )

  mockery::expect_called(map, 0)
  expect_no_match(conditionMessage(w), "Bioconductor", fixed = TRUE)
})

test_that("a pinned release stops under system even when nothing is missing", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc()

  expect_error(
    check_r_packages_on_repos("shiny", cran, "system", bioconductor = "3.24"),
    class = "shinyelectron_bioc_pin_system"
  )
})

test_that("a dependency still missing on an R with no Bioconductor release says Bioconductor was not searched", {
  cran <- local_cran_repo("foo", fields = c(foo = "Imports: ghost"))
  local_fake_bioc()

  # fake_map() has only a future row for R 4.8.
  w <- expect_warning(
    check_r_packages_on_repos("foo", cran, "bundled", r_version = "4.8.0"),
    class = "shinyelectron_r_dependencies_unavailable"
  )
  msg <- cli::ansi_strip(conditionMessage(w))
  expect_match(msg, "ghost", fixed = TRUE)
  expect_match(msg, "Bioconductor has no release for R 4.8", fixed = TRUE)
  expect_match(msg, "did not look for it\\s+there")
})

test_that("an unreadable Bioconductor package index warns and goes on", {
  cran <- local_cran_repo("shiny")
  gone <- "file:///shinyelectron-no-such-bioconductor"
  local_mocked_bindings(
    bioc_version_map_safe = function() fake_map(),
    bioc_repo_urls = function(release) c(BioCsoft = gone)
  )

  w <- expect_warning(
    res <- check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled",
                                     r_version = "4.6.2"),
    class = "shinyelectron_repos_unreachable"
  )

  expect_match(conditionMessage(w), "no-such-bioconductor", fixed = TRUE)
  expect_match(conditionMessage(w), "Biostrings", fixed = TRUE)
  expect_equal(res, list(repos = cran, bioconductor = NULL, missing = "Biostrings"))
})

test_that("an app with no packages gets a configured Bioconductor address replaced", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc()
  old <- "https://bioconductor.org/packages/3.22/bioc"

  expect_message(
    res <- check_r_packages_on_repos(character(0), c(cran, old), "bundled", r_version = "4.6.2"),
    "3.22"
  )

  expect_equal(res$repos, c(cran, unname(bioc)))
  expect_equal(res$bioconductor, list(release = "3.24", per_user = FALSE))
})

test_that("an app with no packages and no Bioconductor address is returned as it is", {
  cran <- local_cran_repo("shiny")

  expect_silent(res <- check_r_packages_on_repos(character(0), cran, "bundled"))
  expect_equal(res, list(repos = cran, bioconductor = NULL, missing = character(0)))
})

test_that("the note on replaced Bioconductor addresses names workflows and books", {
  cran <- local_cran_repo("shiny")
  bioc <- local_fake_bioc()
  repos <- c(cran,
             "https://bioconductor.org/packages/3.22/bioc",
             "https://bioconductor.org/packages/3.22/workflows",
             "https://bioconductor.org/packages/3.22/books")

  msgs <- capture_messages(
    res <- check_r_packages_on_repos("shiny", repos, "bundled", r_version = "4.6.2")
  )
  text <- cli::ansi_strip(paste(msgs, collapse = "\n"))

  expect_match(text, "packages/3.22/workflows", fixed = TRUE)
  expect_match(text, "packages/3.22/books", fixed = TRUE)
  expect_no_match(text, "packages/3.22/bioc\\b")
  expect_equal(res$repos, c(cran, unname(bioc)))
})

test_that("the note names workflows and books under system too", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc()
  repos <- c(cran, "https://bioconductor.org/packages/3.22/workflows")

  msgs <- capture_messages(check_r_packages_on_repos("shiny", repos, "system"))

  expect_match(cli::ansi_strip(paste(msgs, collapse = "\n")), "packages/3.22/workflows", fixed = TRUE)
})

test_that("a configured Bioconductor address on an R without a release gives advice", {
  cran <- local_cran_repo("shiny")
  local_fake_bioc()

  err <- expect_error(
    check_r_packages_on_repos("shiny", c(cran, "https://bioconductor.org/packages/3.24/bioc"),
                              "bundled", r_version = "4.8.0"),
    class = "shinyelectron_bioc_no_release"
  )
  msg <- cli::ansi_strip(conditionMessage(err))
  expect_match(msg, "R 4.8", fixed = TRUE)
  expect_match(msg, "dependencies.r.version", fixed = TRUE)
})

test_that("a release table with no current release is not called unreadable", {
  cran <- local_cran_repo("shiny")
  lib <- local_fake_library(list(
    ghpkg = c("RemoteType: github", "RemoteUsername: me", "RemoteRepo: ghpkg")
  ))
  map <- fake_map()
  map$bioc_status[map$bioc_status == "release"] <- "out-of-date"
  local_fake_bioc()
  local_mocked_bindings(bioc_version_map_safe = function() map)

  err <- expect_error(
    check_r_packages_on_repos(c("ghpkg", "shiny"), cran, "system", lib.loc = lib),
    class = "shinyelectron_r_packages_unavailable"
  )
  msg <- cli::ansi_strip(conditionMessage(err))
  expect_match(msg, "no current release", fixed = TRUE)
  expect_no_match(msg, "release table could not be read", fixed = TRUE)

  expect_error(
    check_r_packages_on_repos("shiny", c(cran, "https://bioconductor.org/packages/3.24/bioc"),
                              "system"),
    "no current release",
    class = "shinyelectron_bioc_no_release"
  )
})

test_that("the newest R is not looked up when the release table could not be read", {
  skip_if_not_installed("mockery")
  cran <- local_cran_repo("shiny")
  version <- mockery::mock("4.6.2", cycle = TRUE)
  local_mocked_bindings(bioc_version_map_safe = function() NULL)

  expect_warning(
    check_r_packages_on_repos(c("Biostrings", "shiny"), cran, "bundled", r_version = version),
    class = "shinyelectron_repos_unreachable"
  )

  mockery::expect_called(version, 0)
})

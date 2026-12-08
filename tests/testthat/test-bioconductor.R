test_that("bioc_release_for_r picks the release for an R version", {
  expect_equal(bioc_release_for_r("4.6.2", fake_map()), list(release = "3.24", status = "release"))
  expect_equal(bioc_release_for_r("4.5", fake_map())$release, "3.22")
  expect_equal(bioc_release_for_r("4.7.0", fake_map()), list(release = "3.25", status = "devel"))
  expect_error(bioc_release_for_r("3.6", fake_map()), class = "shinyelectron_bioc_no_release")
  expect_null(bioc_release_for_r("4.6", NULL))
})

test_that("bioc_release_r_version maps a release back to its R", {
  expect_equal(bioc_release_r_version("3.23", fake_map()), "4.6")
  expect_null(bioc_release_r_version("9.99", fake_map()))
})

test_that("bioc_current_release is the release row", {
  expect_equal(bioc_current_release(fake_map()), "3.24")
  expect_null(bioc_current_release(NULL))
})

test_that("Bioconductor addresses are recognised by their release folder", {
  urls <- c("https://bioconductor.org/packages/3.22/bioc", "http://bioconductor.org/packages/3.24/data/annotation",
            "https://cloud.r-project.org", "https://me.r-universe.dev")
  expect_equal(is_bioc_repo_url(urls), c(TRUE, TRUE, FALSE, FALSE))
  expect_equal(bioc_repo_release(urls), c("3.22", "3.24", NA, NA))
})

test_that("bioc_repo_urls gives the software, annotation and experiment repositories", {
  urls <- bioc_repo_urls("3.24")
  expect_named(urls, c("BioCsoft", "BioCann", "BioCexp"))
  expect_equal(unname(urls[["BioCann"]]), "https://bioconductor.org/packages/3.24/data/annotation")
})

test_that("bioc_repo_urls gives bioconductor.org addresses whatever mirror is set", {
  mirror <- "https://mirrors.example.org/bioconductor"
  withr::local_options(BioC_mirror = mirror)
  withr::local_envvar(R_BIOC_MIRROR = mirror)
  urls <- bioc_repo_urls("3.24")
  expect_equal(urls, c(
    BioCsoft = "https://bioconductor.org/packages/3.24/bioc",
    BioCann = "https://bioconductor.org/packages/3.24/data/annotation",
    BioCexp = "https://bioconductor.org/packages/3.24/data/experiment"
  ))
  expect_true(all(is_bioc_repo_url(urls)))
})

test_that("bioc_release_table keeps R 4.4 and newer", {
  tab <- bioc_release_table(fake_map(), min_r = "4.6")
  expect_equal(vapply(tab, `[[`, "", "release"), c("3.23", "3.24", "3.25"))
})

test_that("bioc_version_map_safe returns NULL when pkgcache fails", {
  local_mocked_bindings(bioc_version_map = function(...) stop("offline"), .package = "pkgcache")
  expect_null(bioc_version_map_safe())
})

test_that("bioc_version_map_safe turns version and factor columns into text", {
  raw <- data.frame(
    bioc_version = package_version(c("3.23", "3.24")),
    r_version = package_version(c("4.6", "4.6")),
    bioc_status = factor(c("out-of-date", "release")),
    stringsAsFactors = FALSE
  )
  local_mocked_bindings(bioc_version_map = function(...) raw, .package = "pkgcache")

  map <- bioc_version_map_safe()

  expect_type(map$bioc_version, "character")
  expect_type(map$r_version, "character")
  expect_type(map$bioc_status, "character")
  expect_equal(map$bioc_version, c("3.23", "3.24"))
  expect_equal(map$bioc_status, c("out-of-date", "release"))
})

test_that("bioc_release_for_r takes the newest of several out-of-date rows", {
  map <- data.frame(
    bioc_version = c("3.9", "3.10", "3.8"),
    r_version = c("4.0", "4.0", "4.0"),
    bioc_status = c("out-of-date", "out-of-date", "out-of-date")
  )

  # 3.10 is newer than 3.9, though it sorts before it as text.
  expect_equal(bioc_release_for_r("4.0", map), list(release = "3.10", status = "out-of-date"))
})

test_that("bioc_release_table keeps R 4.4 and newer by default", {
  map <- data.frame(
    bioc_version = c("3.19", "3.20", "3.22", "3.25"),
    r_version = c("4.3", "4.4", "4.5", "4.8"),
    bioc_status = c("out-of-date", "out-of-date", "out-of-date", "future")
  )

  tab <- bioc_release_table(map)

  expect_equal(vapply(tab, `[[`, "", "release"), c("3.20", "3.22"))
})

test_that("bioc_release_for_r needs an R version with a minor number", {
  for (bad in c("4", "", "R", NA_character_)) {
    expect_error(bioc_release_for_r(bad, fake_map()), class = "shinyelectron_bioc_bad_r_version")
  }
  expect_equal(bioc_release_for_r("4.6.2.1", fake_map())$release, "3.24")
})

test_that("a repository address on workflows or books is not one of the three kept", {
  urls <- c(bioc_repo_urls("3.24"),
            "https://bioconductor.org/packages/3.24/workflows",
            "https://bioconductor.org/packages/3.24/books/",
            "https://cloud.r-project.org")
  expect_equal(is_bioc_extra_repo_url(unname(urls)),
               c(FALSE, FALSE, FALSE, TRUE, TRUE, FALSE))
})

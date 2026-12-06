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

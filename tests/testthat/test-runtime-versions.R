test_that("resolve_runtime_version returns the pin when unset", {
  cfg <- list(dependencies = list())
  expect_equal(resolve_runtime_version("r", cfg), SHINYELECTRON_DEFAULTS$runtime_versions$r)
  expect_equal(resolve_runtime_version("python", cfg), SHINYELECTRON_DEFAULTS$runtime_versions$python$version)
  expect_equal(resolve_runtime_version("electron", cfg), SHINYELECTRON_DEFAULTS$runtime_versions$electron)
})

test_that("resolve_runtime_version honors an explicit pin", {
  cfg <- list(dependencies = list(r = list(version = "4.4.1")))
  expect_equal(resolve_runtime_version("r", cfg), "4.4.1")
})

test_that("resolve_runtime_version 'latest' calls the live resolver for electron", {
  skip_if_not_installed("mockery")
  cfg <- list(dependencies = list(electron = list(version = "latest")))
  mockery::stub(resolve_runtime_version, "electron_latest_version", function() "99.9.9")
  expect_equal(resolve_runtime_version("electron", cfg), "99.9.9")
})

test_that("electron_latest_version returns a version string from the registry", {
  skip_if_not_installed("mockery")
  fake_json <- '{"version": "41.0.0"}'
  fake_tf <- tempfile(fileext = ".json")
  withr::defer(unlink(fake_tf))
  writeLines(fake_json, fake_tf)
  mockery::stub(electron_latest_version, "utils::download.file", function(url, dest, ...) {
    file.copy(fake_tf, dest)
    invisible(0L)
  })
  result <- electron_latest_version()
  expect_equal(result, "41.0.0")
})

test_that("the maintained pins are the current ones", {
  pins <- SHINYELECTRON_DEFAULTS$runtime_versions
  expect_equal(pins$r, "4.6.2")
  expect_equal(pins$python, list(version = "3.14.10", release = "20261124"))
  expect_equal(pins$electron, "45.5.0")
  expect_equal(SHINYELECTRON_DEFAULTS$electron_toolchain,
               list(builder = "26.18.0", updater = "6.8.11", log = "5.4.4"))
  expect_equal(NODE_MIN_VERSION, "22.12.0")
})

electron_config <- function(version) {
  list(dependencies = list(electron = list(version = version)))
}

test_that("an Electron more than two majors behind is a problem", {
  local_mocked_bindings(electron_latest_version = function() "45.5.0")

  expect_match(electron_support_problem(electron_config("41.0.0")), "41", fixed = TRUE)
  expect_match(electron_support_problem(electron_config("42.11.18")), "43", fixed = TRUE)
  expect_null(electron_support_problem(electron_config("43.0.0")))
  expect_null(electron_support_problem(electron_config("45.5.0")))
  expect_null(electron_support_problem(list()))
})

test_that("'latest' is never looked up", {
  local_mocked_bindings(electron_latest_version = function() stop("must not be called"))

  expect_null(electron_support_problem(electron_config("latest")))
})

test_that("a version that is not a number is not a problem", {
  local_mocked_bindings(electron_latest_version = function() "45.5.0")

  expect_null(electron_support_problem(electron_config("lates")))
})

test_that("a failed lookup is silent", {
  local_mocked_bindings(electron_latest_version = function() cli::cli_abort("offline"))

  expect_no_condition(res <- electron_support_problem(electron_config("41.0.0")))
  expect_null(res)
})

test_that("the lookup timeout is five seconds and is restored", {
  withr::local_options(timeout = 60)
  seen <- mockery::mock("45.5.0")
  local_mocked_bindings(electron_latest_version = function() {
    seen(getOption("timeout"))
  })

  electron_support_problem(electron_config("41.0.0"))

  expect_equal(mockery::mock_args(seen)[[1]][[1]], 5)
  expect_equal(getOption("timeout"), 60)
})

test_that("the warning carries its class", {
  local_mocked_bindings(electron_latest_version = function() "45.5.0")

  expect_warning(warn_if_electron_unsupported(electron_config("41.0.0")),
                 class = "shinyelectron_electron_unsupported")
  expect_no_warning(warn_if_electron_unsupported(electron_config("45.5.0")))
})

test_that("a lookup that warns before it fails is silent", {
  local_mocked_bindings(electron_latest_version = function() {
    warning("URL 'https://registry.npmjs.org/electron/latest': status was 'Could not resolve host'")
    stop("cannot open URL")
  })

  expect_no_condition(res <- electron_support_problem(electron_config("41.0.0")))
  expect_null(res)
})

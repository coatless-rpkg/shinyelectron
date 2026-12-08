test_that("app_check passes for valid R shiny app", {
  # app_check resolves the default shinylive strategy and detects R deps,
  # which require the shinylive and renv Suggested packages.
  skip_if_not(r_shinylive_available(), "shinylive not available")
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  result <- app_check(tmpdir, verbose = FALSE)
  expect_true(result$pass)
  expect_length(result$errors, 0)
})

test_that("app_check fails for missing app files", {
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  result <- app_check(tmpdir, verbose = FALSE)
  expect_false(result$pass)
  expect_true(any(grepl("app.R|server.R", result$errors)))
})

test_that("app_check fails for nonexistent directory", {
  local_no_electron_lookup()
  result <- app_check("/nonexistent/path", verbose = FALSE)
  expect_false(result$pass)
  expect_true(any(grepl("does not exist", result$errors)))
})

test_that("app_check validates Python app structure", {
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  writeLines("from shiny import App", file.path(tmpdir, "app.py"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  # Reports the missing requirements.txt, since we only test app structure
  result <- app_check(tmpdir, app_type = "py-shiny", verbose = FALSE)
  expect_true(any(grepl("requirements.txt", result$warnings, fixed = TRUE)))
  expect_false(any(grepl("app.py", result$errors)))
})

test_that("app_check warns about missing icon", {
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  result <- app_check(tmpdir, verbose = FALSE)
  expect_true(any(grepl("icon|Icon", result$info)))
})

test_that("app_check detects dependencies", {
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  writeLines(c("library(shiny)", "library(ggplot2)"),
             file.path(tmpdir, "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  result <- app_check(tmpdir, verbose = FALSE)
  expect_true(any(grepl("shiny|ggplot2", result$info)))
})

test_that("app_check surfaces a config parse error as a warning", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny); shinyApp(fluidPage(), function(i,o){})", file.path(appdir, "app.R"))
  writeLines("build: : : not yaml", file.path(appdir, "_shinyelectron.yml"))
  res <- app_check(appdir, verbose = FALSE)
  expect_true(any(grepl("Config error", unlist(res$warnings))))
})

test_that("app_check fails for installer settings that export() rejects", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("installer:", "  allow_to_change_installation_directory: true"),
             file.path(appdir, "_shinyelectron.yml"))

  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("Config error", res$errors)))
  expect_false(any(grepl("Config error", res$warnings)))
})

test_that("app_check reports a quoted installer flag as a warning", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("installer:", "  one_click: \"false\""),
             file.path(appdir, "_shinyelectron.yml"))

  res <- app_check(appdir, verbose = FALSE)
  expect_true(any(grepl("installer.one_click", res$warnings, fixed = TRUE)))
  expect_false(any(grepl("installer.one_click", res$errors, fixed = TRUE)))
})

test_that("app_check fails when the installer license file is missing", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("installer:", "  license_file: LICENSE.txt"),
             file.path(appdir, "_shinyelectron.yml"))

  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("License file not found", res$errors)))

  # The path is relative to the app directory, as in export().
  writeLines("Terms of use", file.path(appdir, "LICENSE.txt"))
  res <- app_check(appdir, verbose = FALSE)
  expect_false(any(grepl("License file", res$errors)))
})

test_that("app_check fails on an app slug that export() rejects", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("app:", "  slug: Bad Slug"), file.path(appdir, "_shinyelectron.yml"))

  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("app.slug", res$errors, fixed = TRUE)))
})

test_that("app_check checks installer text for a $ like export()", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("app:", "  description: Costs $5 a month"),
             file.path(appdir, "_shinyelectron.yml"))

  # A Windows build stops on it; other builds only warn.
  res <- app_check(appdir, platform = "win", verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("app.description", res$errors, fixed = TRUE)))

  res <- app_check(appdir, platform = "mac", verbose = FALSE)
  expect_false(any(grepl("app.description", res$errors, fixed = TRUE)))
  expect_true(any(grepl("app.description", res$warnings, fixed = TRUE)))
})

test_that("app_check reports a bundled build for several targets like export()", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("build:", "  runtime_strategy: bundled", "  architectures: [x64, arm64]"),
             file.path(appdir, "_shinyelectron.yml"))
  local_mocked_bindings(resolve_app_dependencies = function(...) NULL)

  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("build.architectures", res$errors, fixed = TRUE)))

  # One architecture is one target.
  writeLines(c("build:", "  runtime_strategy: bundled", "  architectures: [x64]"),
             file.path(appdir, "_shinyelectron.yml"))
  res <- app_check(appdir, verbose = FALSE)
  expect_false(any(grepl("build.architectures", res$errors, fixed = TRUE)))
})

test_that("app_check reports a macOS target off macOS like export()", {
  local_no_electron_lookup()
  local_mocked_bindings(detect_current_platform = function() "linux")
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("build:", "  platforms: [mac]"),
             file.path(appdir, "_shinyelectron.yml"))

  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("Cannot build the", res$errors, fixed = TRUE) &
                    grepl("build.platforms", res$errors, fixed = TRUE)))

  # The platform argument overrides the list, as in export().
  res <- app_check(appdir, platform = "linux", verbose = FALSE)
  expect_false(any(grepl("Cannot build the", res$errors, fixed = TRUE)))

  # An invalid platform argument stops export(), so it is an error here.
  res <- app_check(appdir, platform = "windows", verbose = FALSE)
  expect_true(any(grepl("Invalid platform", res$errors, fixed = TRUE)))
})

test_that("app_check still reports a $ in installer text after another warning", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("app:", "  description: Costs $5 a month"),
             file.path(appdir, "_shinyelectron.yml"))
  real_app_metadata <- app_metadata
  local_mocked_bindings(app_metadata = function(config) {
    warning("metadata warning")
    real_app_metadata(config)
  })

  res <- app_check(appdir, platform = "win", verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("app.description", res$errors, fixed = TRUE)))
  expect_true("metadata warning" %in% res$warnings)
})

test_that("app_check reports every config warning, also before a config error", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  writeLines(c("window:", "  widht: 900", "installer:", "  per_machine: \"yes\""),
             file.path(appdir, "_shinyelectron.yml"))
  res <- app_check(appdir, verbose = FALSE)
  expect_true(any(grepl("window.widht", res$warnings, fixed = TRUE)))
  expect_true(any(grepl("installer.per_machine", res$warnings, fixed = TRUE)))

  # The quoted flag warns before the setting it belongs to stops the build.
  writeLines(c("installer:", "  one_click: \"true\"",
               "  allow_to_change_installation_directory: true"),
             file.path(appdir, "_shinyelectron.yml"))
  res <- app_check(appdir, verbose = FALSE)
  expect_true(any(grepl("installer.one_click", res$warnings, fixed = TRUE)))
  expect_true(any(grepl("Config error", res$errors, fixed = TRUE)))
})

test_that("catch_conditions keeps every warning, including those before an error", {
  res <- catch_conditions({
    warning("first")
    warning("second")
    "done"
  })
  expect_equal(res$value, "done")
  expect_null(res$error)
  expect_equal(res$warnings, c("first", "second"))

  res <- catch_conditions({
    warning("before")
    stop("failed")
  })
  expect_null(res$value)
  expect_equal(conditionMessage(res$error), "failed")
  expect_equal(res$warnings, "before")
})

test_that("app_check takes the slug from the app directory's name", {
  local_no_electron_lookup()
  appdir <- file.path(withr::local_tempdir(), "sales-dashboard")
  dir.create(appdir)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  withr::local_dir(appdir)

  res <- app_check(".", verbose = FALSE)
  expect_false(any(grepl("slug", res$errors, fixed = TRUE)))
})

test_that("app_check returns correct structure", {
  local_no_electron_lookup()
  tmpdir <- tempfile()
  dir.create(tmpdir)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  result <- app_check(tmpdir, verbose = FALSE)
  expect_true(is.list(result))
  expect_true("pass" %in% names(result))
  expect_true("errors" %in% names(result))
  expect_true("warnings" %in% names(result))
  expect_true("info" %in% names(result))
})

test_that("app_check warns about an Electron that is out of support", {
  skip_if_not(r_shinylive_available(), "shinylive not available")
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  local_mocked_bindings(electron_latest_version = function() "45.5.0")
  tmpdir <- tempfile()
  dir.create(tmpdir)
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "app.R"))
  writeLines(c("dependencies:", "  electron:", "    version: \"41.0.0\""),
             file.path(tmpdir, "_shinyelectron.yml"))

  result <- app_check(tmpdir, verbose = FALSE)

  expect_true(result$pass)
  expect_true(any(grepl("Electron 41", result$warnings, fixed = TRUE)))
})

test_that("app_check reports the Bioconductor release it added repositories for", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  for (per_user in c(FALSE, TRUE)) {
    local_mocked_bindings(resolve_app_dependencies = function(...) {
      list(language = "r", packages = "Biostrings", repos = "x",
           bioconductor = list(release = "3.24", per_user = per_user))
    })
    res <- app_check(appdir, verbose = FALSE)
    expected <- if (per_user) "Bioconductor 3.24: chosen on each user's computer" else
      "Bioconductor 3.24: repositories added"
    expect_true(expected %in% res$info)
  }
})

test_that("app_check fails on the Bioconductor errors export stops on", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  # Each raised as export() raises it, named by words of its message.
  cases <- list(
    "which is not a Bioconductor release" = function() {
      bioc_release_for_app(fake_map(), "4.6", pin = "9.99")
    },
    "each user's R decides the Bioconductor release" = function() {
      check_r_packages_on_repos("shiny", "https://cloud.r-project.org", "system",
                                bioconductor = "3.24")
    },
    "Bioconductor has no release for R 3.6" = function() {
      bioc_release_for_r("3.6", fake_map())
    }
  )
  for (expected in names(cases)) {
    local_mocked_bindings(resolve_app_dependencies = function(...) cases[[expected]]())
    res <- app_check(appdir, verbose = FALSE)
    expect_false(res$pass, info = expected)
    expect_true(any(grepl(expected, gsub("\\s+", " ", res$errors), fixed = TRUE)),
                info = expected)
  }
})

test_that("the dependency errors export stops on share one class", {
  cran <- local_cran_repo("shiny")
  no_current <- fake_map()
  no_current <- no_current[no_current$bioc_status != "release", ]
  cases <- list(
    pin_under_system = function() {
      check_r_packages_on_repos("shiny", cran, "system", bioconductor = "3.24")
    },
    package_not_on_repos = function() {
      check_r_packages_on_repos("nosuchpkg", cran, "bundled", bioconductor = FALSE)
    },
    pin_not_a_release = function() bioc_release_for_app(fake_map(), "4.6", pin = "9.99"),
    pin_for_another_r = function() bioc_release_for_app(fake_map(), "4.5", pin = "3.24"),
    no_current_release = function() bioc_release_for_app(no_current),
    no_release_for_r = function() bioc_release_for_r("3.6", fake_map()),
    python_direct_reference = function() {
      resolve_py_dependencies("app", list(), reqs = list(
        packages = character(0), requirements = character(0),
        direct = "other @ git+https://example.org/other.git",
        ignored = character(0), indexed = list()
      ))
    },
    python_pin_conflict = function() {
      check_py_pin_conflicts(list(One = "pandas==2.0.3", Two = "pandas==2.2.3"))
    }
  )
  for (name in names(cases)) {
    err <- tryCatch(cases[[name]](), error = identity)
    expect_true(inherits(err, "shinyelectron_dependency_unresolvable"), info = name)
  }
  # An R version without a minor number stops export() too.
  err <- expect_error(bioc_release_for_r("4", fake_map()),
                      class = "shinyelectron_bioc_bad_r_version")
  expect_true(inherits(err, "shinyelectron_dependency_unresolvable"))
})

test_that("app_check fails an app whose R version has no minor number, as export stops on it", {
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  local_mocked_bindings(
    validate_node_npm = function() list(node_version = "v22.0.0", npm_version = "10.0.0")
  )
  cran <- local_cran_repo("shiny")
  local_fake_bioc(soft = "Biostrings")
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nlibrary(Biostrings)", file.path(appdir, "app.R"))
  yaml::write_yaml(list(
    build = list(runtime_strategy = "bundled"),
    dependencies = list(r = list(repos = list(cran), version = "4"))
  ), file.path(appdir, "_shinyelectron.yml"))

  # export() resolves the dependencies so.
  expect_error(
    resolve_app_dependencies(appdir, "r-shiny", "bundled", read_config(appdir)),
    class = "shinyelectron_bioc_bad_r_version"
  )
  res <- app_check(appdir, verbose = FALSE)
  expect_false(res$pass)
  expect_true(any(grepl("minor number", res$errors, fixed = TRUE)), info = paste(res$errors))
  expect_false(any(grepl("minor number", res$warnings, fixed = TRUE)))
})

test_that("app_check records dependency warnings and still passes", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  for (class in c("shinyelectron_bioc_devel", "shinyelectron_repos_unreachable",
                  "shinyelectron_r_dependencies_unavailable")) {
    local_mocked_bindings(resolve_app_dependencies = function(...) {
      cli::cli_warn("Dependency note for {class}.", class = class)
      list(language = "r", packages = "shiny", repos = "x")
    })
    expect_no_warning(res <- app_check(appdir, verbose = FALSE))
    expect_true(any(grepl(paste0("Dependency note for ", class),
                          res$warnings, fixed = TRUE)), info = class)
    expect_false(any(grepl(paste0("Dependency note for ", class),
                           res$errors, fixed = TRUE)), info = class)
  }
})

# --- Suites ---

# A suite root with an R app and a Python app under apps/, and the lines
# `yml` as its _shinyelectron.yml. Checks that need a runtime, a container
# engine or Node.js, and dependency detection, are replaced, so only the
# suite's layout decides the result.
local_suite_check <- function(yml, env = parent.frame()) {
  root <- withr::local_tempdir(.local_envir = env)
  dir.create(file.path(root, "apps", "dashboard"), recursive = TRUE)
  dir.create(file.path(root, "apps", "explorer"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(root, "apps", "dashboard", "app.R"))
  writeLines("from shiny import App\napp = App(None, None)",
             file.path(root, "apps", "explorer", "app.py"))
  writeLines(yml, file.path(root, "_shinyelectron.yml"))
  local_no_electron_lookup(env)
  testthat::local_mocked_bindings(
    validate_node_npm = function() list(node_version = "v22.0.0", npm_version = "10.0.0"),
    validate_r_available = function() "/usr/bin/Rscript",
    validate_container_available = function(...) "docker",
    .env = env
  )
  root
}

suite_yml <- c(
  "apps:",
  "  - id: dashboard",
  "    name: Dashboard",
  "    path: apps/dashboard",
  "    runtime_strategy: system",
  "  - id: explorer",
  "    name: Explorer",
  "    path: apps/explorer",
  "    type: py-shiny",
  "    runtime_strategy: container"
)

test_that("app_check checks each app of a suite with its own type and strategy", {
  root <- local_suite_check(suite_yml)
  resolve <- mockery::mock(list(language = "r", packages = "shiny"), cycle = TRUE)
  local_mocked_bindings(resolve_app_dependencies = resolve)

  res <- app_check(root, verbose = FALSE)

  expect_true(res$pass)
  expect_length(res$errors, 0)
  expect_named(res$apps, c("dashboard", "explorer"))
  expect_equal(res$apps$dashboard$type, "r-shiny")
  expect_equal(res$apps$dashboard$runtime_strategy, "system")
  expect_equal(res$apps$explorer$type, "py-shiny")
  expect_equal(res$apps$explorer$runtime_strategy, "container")
  expect_true(res$apps$dashboard$pass)
  expect_true(res$apps$explorer$pass)
  # Each app's dependencies are read from its own folder with its own type
  # and strategy, and reported under its id.
  calls <- mockery::mock_args(resolve)
  expect_length(calls, 2)
  expect_equal(basename(calls[[1]][[1]]), "dashboard")
  expect_equal(calls[[1]][2:3], list("r-shiny", "system"))
  expect_equal(basename(calls[[2]][[1]]), "explorer")
  expect_equal(calls[[2]][2:3], list("py-shiny", "container"))
  expect_true("Dependencies (r): shiny" %in% res$apps$dashboard$info)
  expect_true("App dashboard: Dependencies (r): shiny" %in% res$info)
})

test_that("app_check fails a suite when one of its apps fails, and says which", {
  root <- local_suite_check(suite_yml)
  local_mocked_bindings(resolve_app_dependencies = function(...) NULL)
  unlink(file.path(root, "apps", "explorer", "app.py"))

  res <- app_check(root, verbose = FALSE)

  expect_false(res$pass)
  expect_true(res$apps$dashboard$pass)
  expect_false(res$apps$explorer$pass)
  expect_true(any(grepl("app.py", res$apps$explorer$errors, fixed = TRUE)))
  expect_true(any(startsWith(res$errors, "App explorer: ")))
  expect_false(any(startsWith(res$errors, "App dashboard: ")))
  expect_false(any(grepl("Invalid Shiny application structure", res$errors, fixed = TRUE)))
})

test_that("app_check reports an app folder of a suite that does not exist", {
  root <- local_suite_check(suite_yml)
  local_mocked_bindings(resolve_app_dependencies = function(...) NULL)
  unlink(file.path(root, "apps", "explorer"), recursive = TRUE)

  res <- app_check(root, verbose = FALSE)

  expect_false(res$pass)
  expect_true(res$apps$dashboard$pass)
  expect_true(any(grepl("App directory does not exist", res$apps$explorer$errors, fixed = TRUE)))
})

test_that("app_check reports the suite config problems that export() stops on", {
  cases <- list(
    "Duplicate app id" = sub("id: explorer", "id: dashboard", suite_yml, fixed = TRUE),
    "Conflicting native runtime strategies" = c(
      suite_yml,
      "  - id: report", "    name: Report", "    path: apps/dashboard",
      "    runtime_strategy: bundled"
    ),
    "needs at least 2 apps" = suite_yml[1:5]
  )
  for (expected in names(cases)) {
    root <- local_suite_check(cases[[expected]])
    local_mocked_bindings(resolve_app_dependencies = function(...) NULL)
    res <- app_check(root, verbose = FALSE)
    expect_false(res$pass, info = expected)
    expect_true(any(grepl(expected, res$errors, fixed = TRUE)), info = expected)
  }
})

test_that("app_check reports a suite entry without an id, name or path in readable words", {
  cases <- list(
    id = c(suite_yml[1:5], "  - name: Explorer", suite_yml[8:10]),
    name = c(suite_yml[1:6], suite_yml[8:10]),
    path = c(suite_yml[1:7], suite_yml[9:10])
  )
  for (field in names(cases)) {
    root <- local_suite_check(cases[[field]])
    local_mocked_bindings(resolve_app_dependencies = function(...) NULL)
    res <- app_check(root, verbose = FALSE)
    expect_false(res$pass, info = field)
    expect_true(any(grepl(paste("is missing required", field), res$errors, fixed = TRUE)),
                info = field)
    expect_true(any(grepl("apps: [{ id: 'dashboard', name: 'Dashboard'", res$errors, fixed = TRUE)),
                info = field)
    expect_false(any(grepl("Could not parse", c(res$errors, res$warnings), fixed = TRUE)),
                 info = field)
  }
})

test_that("app_check reports a suite entry whose id or name is a number in readable words", {
  # The explorer app is a bundled Python app, whose name the pin check reads.
  bundled <- sub("runtime_strategy: container", "runtime_strategy: bundled", suite_yml,
                 fixed = TRUE)
  cases <- list(
    id = sub("- id: explorer", "- id: 2024", bundled, fixed = TRUE),
    name = sub("name: Explorer", "name: 2024", bundled, fixed = TRUE)
  )
  for (field in names(cases)) {
    root <- local_suite_check(cases[[field]])
    local_mocked_bindings(resolve_app_dependencies = function(...) {
      list(language = "python", packages = "shiny", requirements = "shiny")
    })
    res <- app_check(root, verbose = FALSE)
    errors <- gsub("\\s+", " ", res$errors)
    expect_false(res$pass, info = field)
    expect_true(any(grepl(paste(field, "that is not text"), errors, fixed = TRUE)),
                info = field)
    expect_true(any(grepl(paste0(field, ": '2024'"), errors, fixed = TRUE)), info = field)
    # Nothing reports R's own message for a value of the wrong type.
    expect_false(any(grepl("must be type", c(errors, res$warnings), fixed = TRUE)), info = field)
  }
})

test_that("app_check skips the dependency check of a suite entry without an id", {
  root <- local_suite_check(c(suite_yml[1:5], "  - name: Explorer", suite_yml[8:10]))
  resolve <- mockery::mock(list(language = "r", packages = "shiny"), cycle = TRUE)
  local_mocked_bindings(resolve_app_dependencies = resolve)

  res <- app_check(root, verbose = FALSE)

  # The entry is still checked, under its place in the list, but only the
  # app with an id has its dependencies read.
  expect_named(res$apps, c("dashboard", "entry 2"))
  expect_length(mockery::mock_args(resolve), 1)
  expect_false(any(grepl("length 1", c(res$errors, res$warnings), fixed = TRUE)))
})

test_that("app_check gives a suite's apps the runtime_strategy argument as their default", {
  yml <- c("apps:",
           "  - id: dashboard", "    name: Dashboard", "    path: apps/dashboard",
           "  - id: explorer", "    name: Explorer", "    path: apps/explorer",
           "    type: py-shiny", "    runtime_strategy: container")
  root <- local_suite_check(yml)
  local_mocked_bindings(resolve_app_dependencies = function(...) NULL)

  res <- app_check(root, runtime_strategy = "system", verbose = FALSE)

  expect_equal(res$apps$dashboard$runtime_strategy, "system")
  expect_equal(res$apps$explorer$runtime_strategy, "container")
})

test_that("app_check looks up the newest R for the first target platform, as export does", {
  skip_if_not_installed("renv")
  skip_if_not_installed("mockery")
  # A target platform other than this machine's, whose newest portable R may
  # differ, and with it the Bioconductor release.
  other <- setdiff(c("win", "linux"), detect_current_platform())[[1]]
  newest <- mockery::mock("4.6.2", cycle = TRUE)
  local_mocked_bindings(
    r_portable_latest_version = newest,
    # A check that looks on Bioconductor, so it asks for the app's R.
    check_r_packages_on_repos = function(packages, repos, strategy, ..., r_version = NULL) {
      r_version()
      list(repos = unlist(repos), bioconductor = NULL, missing = character(0))
    }
  )

  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  local_no_electron_lookup()
  app_check(appdir, runtime_strategy = "bundled", platform = other, verbose = FALSE)

  root <- local_suite_check(sub("runtime_strategy: system", "runtime_strategy: bundled",
                                suite_yml, fixed = TRUE))
  app_check(root, platform = other, verbose = FALSE)

  asked <- lapply(mockery::mock_args(newest), `[[`, 1)
  expect_equal(asked, list(other, other))
})

test_that("app_check looks up the newest R for this machine when the target platform is not valid", {
  skip_if_not_installed("renv")
  skip_if_not_installed("mockery")
  newest <- mockery::mock("4.6.2", cycle = TRUE)
  local_mocked_bindings(
    r_portable_latest_version = newest,
    check_r_packages_on_repos = function(packages, repos, strategy, ..., r_version = NULL) {
      r_version()
      list(repos = unlist(repos), bioconductor = NULL, missing = character(0))
    }
  )

  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  local_no_electron_lookup()
  res <- app_check(appdir, runtime_strategy = "bundled", platform = "solaris", verbose = FALSE)
  expect_false(res$pass)

  root <- local_suite_check(sub("runtime_strategy: system", "runtime_strategy: bundled",
                                suite_yml, fixed = TRUE))
  app_check(root, platform = "solaris", verbose = FALSE)

  # NULL asks for this machine's platform.
  asked <- lapply(mockery::mock_args(newest), `[[`, 1)
  expect_equal(asked, list(NULL, NULL))
})

# A package source folder for MyPkg, a local package, under `parent`.
write_my_pkg <- function(parent) {
  dir.create(file.path(parent, "MyPkg"), recursive = TRUE)
  writeLines(c("Package: MyPkg", "Version: 0.1.0"), file.path(parent, "MyPkg", "DESCRIPTION"))
}

test_that("app_check leaves an app's local packages out of the repository check", {
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  cran <- local_cran_repo("shiny")
  local_mocked_bindings(
    validate_node_npm = function() list(node_version = "v22.0.0", npm_version = "10.0.0")
  )
  deps <- list(auto_detect = TRUE,
               r = list(repos = list(cran), bioconductor = FALSE,
                        local_packages = list("pkgsrc/MyPkg")))

  # A single app, whose local packages are read against its folder.
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nlibrary(MyPkg)", file.path(appdir, "app.R"))
  write_my_pkg(file.path(appdir, "pkgsrc"))
  yaml::write_yaml(list(build = list(runtime_strategy = "bundled"), dependencies = deps),
                   file.path(appdir, "_shinyelectron.yml"))
  res <- app_check(appdir, verbose = FALSE)
  expect_true(res$pass)

  # A suite, whose local packages are read against its root.
  root <- withr::local_tempdir()
  for (id in c("one", "two")) {
    dir.create(file.path(root, "apps", id), recursive = TRUE)
    writeLines("library(shiny)\nlibrary(MyPkg)", file.path(root, "apps", id, "app.R"))
  }
  write_my_pkg(file.path(root, "pkgsrc"))
  yaml::write_yaml(list(
    build = list(runtime_strategy = "bundled"), dependencies = deps,
    apps = list(list(id = "one", name = "One", path = "apps/one"),
                list(id = "two", name = "Two", path = "apps/two"))
  ), file.path(root, "_shinyelectron.yml"))
  res <- app_check(root, verbose = FALSE)
  expect_true(res$pass)
})

test_that("app_check reports a warning given while reading local packages", {
  local_no_electron_lookup()
  local_mocked_bindings(
    validate_node_npm = function() list(node_version = "v22.0.0", npm_version = "10.0.0"),
    resolve_local_packages = function(...) {
      warning("MyPkg's DESCRIPTION has an odd line")
      structure(list(), class = "shinyelectron_local_packages")
    }
  )
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)", file.path(appdir, "app.R"))
  yaml::write_yaml(list(dependencies = list(r = list(local_packages = list("pkgsrc/MyPkg")))),
                   file.path(appdir, "_shinyelectron.yml"))

  expect_no_warning(res <- app_check(appdir, verbose = FALSE))
  expect_true(any(grepl("MyPkg's DESCRIPTION has an odd line", res$warnings, fixed = TRUE)))
})

test_that("app_check does not read a suite's local packages against an app's folder", {
  skip_if_not_installed("renv")
  local_no_electron_lookup()
  cran <- local_cran_repo("shiny")
  local_mocked_bindings(
    validate_node_npm = function() list(node_version = "v22.0.0", npm_version = "10.0.0")
  )
  # The path names a folder inside app one, not at the suite root, where
  # export() reads it and stops.
  root <- withr::local_tempdir()
  for (id in c("one", "two")) {
    dir.create(file.path(root, "apps", id), recursive = TRUE)
    writeLines("library(shiny)", file.path(root, "apps", id, "app.R"))
  }
  writeLines("library(shiny)\nlibrary(MyPkg)", file.path(root, "apps", "one", "app.R"))
  write_my_pkg(file.path(root, "apps", "one", "pkgsrc"))
  yaml::write_yaml(list(
    build = list(runtime_strategy = "bundled"),
    dependencies = list(auto_detect = TRUE,
                        r = list(repos = list(cran), bioconductor = FALSE,
                                 local_packages = list("pkgsrc/MyPkg"))),
    apps = list(list(id = "one", name = "One", path = "apps/one"),
                list(id = "two", name = "Two", path = "apps/two"))
  ), file.path(root, "_shinyelectron.yml"))

  res <- app_check(root, verbose = FALSE)

  expect_false(res$pass)
  expect_false(res$apps$one$pass)
  expect_true(any(grepl("MyPkg", res$apps$one$errors, fixed = TRUE)))
})

test_that("app_check gives a single app the same result fields as before", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "app.R"))
  local_mocked_bindings(resolve_app_dependencies = function(...) NULL)

  res <- app_check(appdir, runtime_strategy = "system", verbose = FALSE)

  expect_named(res, c("pass", "errors", "warnings", "info"))
})

test_that("is_multi_app detects multi-app config", {
  config_multi <- list(apps = list(
    list(id = "app1", name = "App 1", path = "./apps/app1"),
    list(id = "app2", name = "App 2", path = "./apps/app2")
  ))
  config_single <- list(app = list(name = "Single App"))

  expect_true(is_multi_app(config_multi))
  expect_false(is_multi_app(config_single))
  expect_false(is_multi_app(list()))
})

test_that("validate_multi_app_config validates app entries", {
  tmpdir <- tempfile(); dir.create(tmpdir)
  dir.create(file.path(tmpdir, "apps", "app1"), recursive = TRUE)
  writeLines("library(shiny)", file.path(tmpdir, "apps", "app1", "app.R"))
  dir.create(file.path(tmpdir, "apps", "app2"), recursive = TRUE)
  writeLines("library(shiny)", file.path(tmpdir, "apps", "app2", "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  config <- list(
    build = list(type = "r-shiny"),
    apps = list(
      list(id = "app1", name = "App 1", path = "./apps/app1"),
      list(id = "app2", name = "App 2", path = "./apps/app2")
    )
  )

  expect_silent(validate_multi_app_config(config, tmpdir))
})

test_that("validate_multi_app_config errors on missing app dir", {
  tmpdir <- tempfile(); dir.create(tmpdir)
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  config <- list(
    build = list(type = "r-shiny"),
    apps = list(
      list(id = "app1", name = "App 1", path = "./apps/missing")
    )
  )

  expect_error(validate_multi_app_config(config, tmpdir), "does not exist")
})

test_that("validate_multi_app_config errors on duplicate ids", {
  tmpdir <- tempfile(); dir.create(tmpdir)
  dir.create(file.path(tmpdir, "apps", "app1"), recursive = TRUE)
  writeLines("library(shiny)", file.path(tmpdir, "apps", "app1", "app.R"))
  on.exit(unlink(tmpdir, recursive = TRUE), add = TRUE)

  config <- list(
    build = list(type = "r-shiny"),
    apps = list(
      list(id = "myapp", name = "App 1", path = "./apps/app1"),
      list(id = "myapp", name = "App 2", path = "./apps/app1")
    )
  )

  expect_error(validate_multi_app_config(config, tmpdir), "Duplicate")
})

test_that("resolve_app_type uses per-app override or default", {
  config <- list(build = list(type = "r-shiny"))
  app_no_type <- list(id = "a", name = "A", path = ".")
  app_with_type <- list(id = "b", name = "B", path = ".", type = "py-shiny")

  expect_equal(resolve_app_type(app_no_type, config), "r-shiny")
  expect_equal(resolve_app_type(app_with_type, config), "py-shiny")
})

test_that("resolve_app_type maps legacy per-app r-shinylive with a deprecation warning", {
  config <- list(build = list(type = "r-shiny"))
  app <- list(id = "a", name = "A", path = ".", type = "r-shinylive")

  expect_warning(
    resolve_app_type(app, config),
    class = "shinyelectron_deprecated_app_type"
  )
  expect_equal(
    suppressWarnings(resolve_app_type(app, config)),
    "r-shiny"
  )
})

test_that("resolve_app_strategy falls back through app > suite > default", {
  # Explicit per-app strategy wins
  app_explicit <- list(id = "a", name = "A", path = ".",
                      type = "r-shiny", runtime_strategy = "bundled")
  config_default <- list(build = list(type = "r-shiny", runtime_strategy = "system"))
  expect_equal(resolve_app_strategy(app_explicit, config_default), "bundled")

  # Suite strategy when app does not set one
  app_plain <- list(id = "b", name = "B", path = ".", type = "r-shiny")
  expect_equal(resolve_app_strategy(app_plain, config_default), "system")

  # shinylive default when nothing is set
  config_empty <- list(build = list(type = "r-shiny"))
  expect_equal(resolve_app_strategy(app_plain, config_empty), "shinylive")
})

test_that("resolve_app_strategy treats legacy per-app r-shinylive as shinylive", {
  config <- list(build = list(type = "r-shiny", runtime_strategy = "system"))
  app_legacy <- list(id = "a", name = "A", path = ".", type = "r-shinylive")

  expect_equal(suppressWarnings(resolve_app_strategy(app_legacy, config)), "shinylive")
})

test_that("export_multi_app emits serve descriptors for native and container apps", {
  local_no_electron_lookup()
  local_no_r_lookup()
  skip_if_not_installed("renv")
  local_no_repo_check()

  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "dash"), recursive = TRUE)
  dir.create(file.path(appdir, "apps", "box"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "dash", "app.R"))
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "box", "app.R"))

  config <- list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "dash", name = "Dashboard", path = "./apps/dash"),
      list(id = "box",  name = "Boxed",     path = "./apps/box",
           runtime_strategy = "container")
    )
  )

  destdir <- file.path(withr::local_tempdir(), "out")
  export_multi_app(appdir = appdir, destdir = destdir, config = config,
                   app_name = "Suite", runtime_strategy = "system",
                   build = FALSE, overwrite = TRUE, verbose = FALSE)

  manifest_path <- fs::path(destdir, "apps-manifest.json")
  expect_true(fs::file_exists(manifest_path))

  manifest <- jsonlite::fromJSON(manifest_path, simplifyVector = FALSE)
  expect_equal(manifest$schema_version, "2")

  # Ordering preserved.
  ids <- vapply(manifest$apps, function(a) a$id, character(1))
  expect_equal(ids, c("dash", "box"))

  # Native serve descriptor; no stray top-level path.
  dash <- manifest$apps[[1]]
  expect_null(dash$path)
  expect_equal(dash$serve$kind, "native")
  expect_equal(dash$serve$path, "src/apps/dash")
  expect_equal(dash$serve$runtime_strategy, "system")

  # Container serve descriptor.
  box <- manifest$apps[[2]]
  expect_null(box$path)
  expect_equal(box$serve$kind, "container")
  expect_equal(box$serve$path, "src/apps/box")
  expect_null(box$serve$runtime_strategy)
})

test_that("export_multi_app: runtime_strategy argument overrides the suite config default", {
  local_no_electron_lookup()
  local_no_r_lookup()
  skip_if_not_installed("renv")
  local_no_repo_check()

  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "dash"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "dash", "app.R"))

  # The config pins a native strategy, but the caller passes a different one.
  # The argument must win for apps that set no per-app strategy, exactly as it
  # does for single apps. Before the fix the pinned "system" leaked through
  # resolve_app_strategy() and every suite app was staged as native, so the
  # shinylive/container/etc. suite variants were really system builds.
  config <- list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(list(id = "dash", name = "Dashboard", path = "./apps/dash"))
  )

  destdir <- file.path(withr::local_tempdir(), "out")
  export_multi_app(appdir = appdir, destdir = destdir, config = config,
                   app_name = "Suite", runtime_strategy = "container",
                   build = FALSE, overwrite = TRUE, verbose = FALSE)

  manifest <- jsonlite::fromJSON(fs::path(destdir, "apps-manifest.json"),
                                 simplifyVector = FALSE)
  dash <- manifest$apps[[1]]
  expect_equal(dash$serve$kind, "container")
  expect_false(identical(dash$serve$runtime_strategy, "system"))
})

# --- Integration Tests ---

test_that("export detects multi-app and copies all apps", {
  local_no_electron_lookup()
  skip_if_not_installed("renv")
  local_no_repo_check()
  tmpdir <- tempfile(); dir.create(tmpdir)
  dir.create(file.path(tmpdir, "apps", "dash"), recursive = TRUE)
  dir.create(file.path(tmpdir, "apps", "admin"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "apps", "dash", "app.R"))
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(tmpdir, "apps", "admin", "app.R"))

  yaml::write_yaml(list(
    app = list(name = "Test Suite", slug = "test-suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "dash", name = "Dashboard", path = "./apps/dash"),
      list(id = "admin", name = "Admin", path = "./apps/admin")
    )
  ), file.path(tmpdir, "_shinyelectron.yml"))

  outdir <- tempfile()
  on.exit(unlink(c(tmpdir, outdir), recursive = TRUE), add = TRUE)

  # build = FALSE exercises multi-app detection and the app-copy step without
  # a real Electron build. (Previously this stubbed build_multi_app on export,
  # but export delegates to export_multi_app, so the stub never fired and a
  # full npm/electron-builder build ran.)
  result <- export(appdir = tmpdir, destdir = outdir, build = FALSE,
                   sign = FALSE, verbose = FALSE)

  expect_true(fs::dir_exists(fs::path(outdir, "apps", "dash")))
  expect_true(fs::dir_exists(fs::path(outdir, "apps", "admin")))
  expect_true(fs::file_exists(fs::path(outdir, "apps", "dash", "app.R")))
})

test_that("process_templates creates launcher.html for multi-app", {
  d <- tempfile(); dir.create(d)
  dir.create(file.path(d, "src"), recursive = TRUE)
  dir.create(file.path(d, "assets"))
  dir.create(file.path(d, "build"))
  on.exit(unlink(d, TRUE), add = TRUE)

  apps <- list(
    list(id = "app1", name = "App One", description = "First app",
         path = "src/apps/app1", type = "r-shiny"),
    list(id = "app2", name = "App Two", description = "Second app",
         path = "src/apps/app2", type = "py-shiny")
  )

  process_templates(d, "Multi Suite", "r-shiny", runtime_strategy = "system",
                    config = list(app = list(version = "1.0.0")),
                    is_multi_app = TRUE, apps_manifest = apps,
                    verbose = FALSE)

  # Launcher should exist
  expect_true(file.exists(file.path(d, "launcher.html")))
  launcher <- readLines(file.path(d, "launcher.html"))
  expect_true(any(grepl("App One", launcher)))
  expect_true(any(grepl("App Two", launcher)))

  # All backends should be copied
  expect_true(file.exists(file.path(d, "backends", "native-r.js")))
  expect_true(file.exists(file.path(d, "backends", "native-py.js")))
  expect_true(file.exists(file.path(d, "backends", "shinylive.js")))

  # main.js should have multi-app references
  main <- readLines(file.path(d, "main.js"))
  expect_true(any(grepl("apps-manifest", main)))
  expect_true(any(grepl("select_app", main)))

  # package.json should include launcher and apps
  pkg <- jsonlite::fromJSON(file.path(d, "package.json"))
  expect_true("launcher.html" %in% pkg$build$files)
  expect_true("apps-manifest.json" %in% pkg$build$files)
})

# --- run_after failure must not delete a successful build (multi-app) ---

test_that("export_multi_app keeps build output when run_after fails", {
  local_no_electron_lookup()
  skip_if_not_installed("mockery")
  local_no_repo_check()

  # Build a minimal multi-app fixture that passes validate_multi_app_config.
  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "dash"), recursive = TRUE)
  dir.create(file.path(appdir, "apps", "admin"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "dash", "app.R"))
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "admin", "app.R"))

  yaml::write_yaml(list(
    app = list(name = "Test Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "dash",  name = "Dashboard", path = "./apps/dash"),
      list(id = "admin", name = "Admin",     path = "./apps/admin")
    )
  ), file.path(appdir, "_shinyelectron.yml"))

  config <- read_config(appdir)
  destdir <- withr::local_tempdir()

  # Stub build_multi_app to avoid real npm/Electron work; simulate a
  # successful build by creating the expected electron-app directory.
  mockery::stub(export_multi_app, "build_multi_app", function(...) {
    d <- file.path(destdir, "electron-app")
    fs::dir_create(d)
    d
  })
  # Stub run_electron_app to simulate a non-zero Electron exit.
  mockery::stub(export_multi_app, "run_electron_app",
                function(...) stop("electron exited 1"))

  expect_warning(
    export_multi_app(
      appdir          = appdir,
      destdir         = destdir,
      config          = config,
      app_name        = "Test Suite",
      runtime_strategy = NULL,
      sign            = FALSE,
      platform        = NULL,
      arch            = NULL,
      icon            = NULL,
      overwrite       = TRUE,
      build           = TRUE,
      run_after       = TRUE,
      open_after      = FALSE,
      verbose         = FALSE
    ),
    "exited with an error"
  )

  # The build directory must survive the failed run_electron_app call.
  expect_true(fs::dir_exists(file.path(destdir, "electron-app")))
})

test_that("build_multi_app aborts multi-platform when any app resolves to a native bundled strategy", {
  skip_if_not_installed("mockery")

  apps_dir <- withr::local_tempdir()
  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  # Suite default is shinylive; only the per-app override is bundled.
  config <- list(
    build = list(type = "r-shiny"),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report",
           runtime_strategy = "bundled")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "shinylive"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "bundled")
  )

  # Stub everything after the guard so that, absent the fix, build_multi_app
  # would complete without error (making the missing abort observable).
  mockery::stub(build_multi_app, "validate_node_npm", function() invisible(TRUE))
  mockery::stub(build_multi_app, "setup_electron_project", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "process_templates", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "install_npm_dependencies", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "build_for_platforms", function(...) invisible(TRUE))

  expect_error(
    build_multi_app(
      apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
      apps_manifest = apps_manifest, default_type = "r-shiny",
      runtime_strategy = "shinylive", sign = FALSE,
      platform = c("win", "mac"), arch = "x64", icon = NULL,
      config = config, overwrite = TRUE, verbose = FALSE
    ),
    "only one platform"
  )
})

test_that("export rejects a one-app apps: suite with a clear error", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "solo"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "solo", "app.R"))
  yaml::write_yaml(list(
    app = list(name = "Solo Suite"),
    build = list(type = "r-shiny"),
    apps = list(
      list(id = "solo", name = "Solo", path = "./apps/solo")
    )
  ), file.path(appdir, "_shinyelectron.yml"))

  destdir <- file.path(withr::local_tempdir(), "out")
  err <- expect_error(
    export(appdir = appdir, destdir = destdir, build = FALSE, verbose = FALSE),
    class = "shinyelectron_one_app_suite"
  )
  expect_match(conditionMessage(err), "2 apps", fixed = TRUE)
})

test_that("export() names a suite entry without an id in readable words", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  for (id in c("one", "two")) {
    dir.create(file.path(appdir, "apps", id), recursive = TRUE)
    writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
               file.path(appdir, "apps", id, "app.R"))
  }
  yaml::write_yaml(list(
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "one", name = "One", path = "./apps/one"),
      list(name = "Two", path = "./apps/two")
    )
  ), file.path(appdir, "_shinyelectron.yml"))

  destdir <- file.path(withr::local_tempdir(), "out")
  err <- expect_error(
    export(appdir = appdir, destdir = destdir, build = FALSE, verbose = FALSE)
  )
  expect_match(conditionMessage(err), "entry 2 is missing required id", fixed = TRUE)
  expect_match(conditionMessage(err), "apps: [{ id: 'dashboard', name: 'Dashboard'",
               fixed = TRUE)
})

test_that("export() names a suite entry without a name or a path in readable words", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  for (id in c("one", "two")) {
    dir.create(file.path(appdir, "apps", id), recursive = TRUE)
    writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
               file.path(appdir, "apps", id, "app.R"))
  }

  for (field in c("name", "path")) {
    second <- list(id = "two", name = "Two", path = "./apps/two")
    second[[field]] <- NULL
    yaml::write_yaml(list(
      build = list(type = "r-shiny", runtime_strategy = "system"),
      apps = list(list(id = "one", name = "One", path = "./apps/one"), second)
    ), file.path(appdir, "_shinyelectron.yml"))

    destdir <- file.path(withr::local_tempdir(), "out")
    err <- expect_error(
      export(appdir = appdir, destdir = destdir, build = FALSE, verbose = FALSE)
    )
    expect_match(conditionMessage(err),
                 paste0("entry 2 (\"two\") is missing required ", field), fixed = TRUE)
    expect_match(conditionMessage(err), "apps: [{ id: 'dashboard', name: 'Dashboard'",
                 fixed = TRUE)
    expect_false(dir.exists(destdir))
  }
})

test_that("export() names a suite entry whose id or name is a number in readable words", {
  local_no_electron_lookup()
  appdir <- withr::local_tempdir()
  for (id in c("one", "two")) {
    dir.create(file.path(appdir, "apps", id), recursive = TRUE)
    writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
               file.path(appdir, "apps", id, "app.R"))
  }

  cases <- list(
    id = c("  - id: 2024", "    name: Two", "    path: ./apps/two"),
    name = c("  - id: two", "    name: 2024", "    path: ./apps/two")
  )
  for (field in names(cases)) {
    writeLines(c(
      "build:", "  type: r-shiny", "  runtime_strategy: system", "apps:",
      "  - id: one", "    name: One", "    path: ./apps/one", cases[[field]]
    ), file.path(appdir, "_shinyelectron.yml"))

    destdir <- file.path(withr::local_tempdir(), "out")
    err <- expect_error(
      export(appdir = appdir, destdir = destdir, build = FALSE, verbose = FALSE)
    )
    msg <- gsub("\\s+", " ", conditionMessage(err))
    expect_match(msg, paste("entry 2", if (field == "name") "(\"two\")"), fixed = TRUE,
                 label = field)
    expect_match(msg, paste(field, "that is not text"), fixed = TRUE, label = field)
    expect_match(msg, paste0(field, ": '2024'"), fixed = TRUE, label = field)
    expect_false(dir.exists(destdir))
  }
})

test_that("build_multi_app embeds the R runtime once with the unioned package set", {
  skip_if_not_installed("mockery")

  apps_dir <- withr::local_tempdir()
  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "bundled"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "bundled")
  )

  # Direct union of each app's packages, deliberately unsorted with a duplicate.
  union_pkgs <- c("shiny", "bslib", "shiny", "DT")

  embed_rec <- mockery::mock()
  mockery::stub(build_multi_app, "embed_r_runtime",
    function(output_dir, packages, repos, version, platform, arch, verbose = TRUE,
             prune, local_packages) {
      embed_rec(packages = packages, prune = prune, local_packages = local_packages)
      invisible(TRUE)
    })
  mockery::stub(build_multi_app, "validate_node_npm", function() invisible(TRUE))
  mockery::stub(build_multi_app, "setup_electron_project", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "process_templates", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "install_npm_dependencies", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "build_for_platforms", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "validate_build_output", function(...) invisible(TRUE))

  build_multi_app(
    apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
    apps_manifest = apps_manifest, default_type = "r-shiny",
    runtime_strategy = "bundled", sign = FALSE,
    platform = "mac", arch = "arm64", icon = NULL, config = config,
    overwrite = TRUE, verbose = FALSE,
    r_packages = union_pkgs
  )

  expect_equal(length(mockery::mock_calls(embed_rec)), 1)
  embed_args <- mockery::mock_args(embed_rec)[[1]]
  expect_equal(embed_args$packages, sort(unique(union_pkgs)))
  expect_true(embed_args$prune)   # dependencies.r.prune defaults to TRUE
  expect_equal(embed_args$local_packages, character(0))   # no dependencies.r.local_packages
})

test_that("build_multi_app passes dependencies.r.prune from config to embed_r_runtime", {
  skip_if_not_installed("mockery")

  apps_dir <- withr::local_tempdir()
  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    dependencies = list(r = list(prune = FALSE)),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "bundled"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "bundled")
  )

  embed_rec <- mockery::mock()
  mockery::stub(build_multi_app, "embed_r_runtime",
    function(output_dir, packages, repos, version, platform, arch, verbose = TRUE,
             prune, local_packages) {
      embed_rec(prune = prune, local_packages = local_packages)
      invisible(TRUE)
    })
  mockery::stub(build_multi_app, "validate_node_npm", function() invisible(TRUE))
  mockery::stub(build_multi_app, "setup_electron_project", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "process_templates", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "install_npm_dependencies", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "build_for_platforms", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "validate_build_output", function(...) invisible(TRUE))

  build_multi_app(
    apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
    apps_manifest = apps_manifest, default_type = "r-shiny",
    runtime_strategy = "bundled", sign = FALSE,
    platform = "mac", arch = "arm64", icon = NULL, config = config,
    overwrite = TRUE, verbose = FALSE,
    r_packages = "shiny"
  )

  expect_false(mockery::mock_args(embed_rec)[[1]]$prune)
  expect_equal(mockery::mock_args(embed_rec)[[1]]$local_packages, character(0))

  # A quoted "false" in a config built in R also turns pruning off, with a
  # single warning from the up-front check.
  config$dependencies$r$prune <- "false"
  quoted_rec <- mockery::mock()
  withCallingHandlers(
    build_multi_app(
      apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
      apps_manifest = apps_manifest, default_type = "r-shiny",
      runtime_strategy = "bundled", sign = FALSE,
      platform = "mac", arch = "arm64", icon = NULL, config = config,
      overwrite = TRUE, verbose = FALSE,
      r_packages = "shiny"
    ),
    shinyelectron_quoted_flag = function(w) {
      quoted_rec()
      invokeRestart("muffleWarning")
    }
  )
  expect_equal(length(mockery::mock_calls(quoted_rec)), 1L)
  # Second build, so the second embed_r_runtime() call.
  expect_false(mockery::mock_args(embed_rec)[[2]]$prune)
})

test_that("build_multi_app rejects a bad dependencies.r.prune before creating or downloading anything", {
  apps_dir <- withr::local_tempdir()
  dir.create(file.path(apps_dir, "dash"))
  writeLines("library(shiny)", file.path(apps_dir, "dash", "app.R"))
  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    dependencies = list(r = list(prune = "maybe")),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "bundled"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "bundled")
  )

  # The real embed_r_runtime() runs; record whether it gets as far as
  # downloading or copying a runtime.
  calls_rec <- mockery::mock()
  record <- function(name, value = NULL) {
    force(value)
    function(...) {
      calls_rec(name)
      value
    }
  }
  local_mocked_bindings(
    validate_node_npm = function(...) invisible(TRUE),
    setup_electron_project = record("setup_electron_project"),
    resolve_runtime_version = function(...) "4.6.1",
    install_r_portable = record("install_r_portable", file.path(apps_dir, "cached-r")),
    copy_dir_contents = record("copy_dir_contents")
  )

  expect_error(
    build_multi_app(
      apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
      apps_manifest = apps_manifest, default_type = "r-shiny",
      runtime_strategy = "bundled", sign = FALSE,
      platform = "mac", arch = "arm64", icon = NULL, config = config,
      overwrite = TRUE, verbose = FALSE,
      r_packages = "shiny"
    ),
    "dependencies.r.prune",
    class = "shinyelectron_invalid_flag"
  )
  calls <- vapply(mockery::mock_args(calls_rec), `[[`, character(1), 1)
  expect_equal(calls, character(0))
  expect_false(dir.exists(output_dir))
})

test_that("build_multi_app passes the target platforms to process_templates", {
  skip_if_not_installed("mockery")

  templates_rec <- mockery::mock()
  local_mocked_bindings(
    validate_node_npm = function(...) invisible(TRUE),
    setup_electron_project = function(...) invisible(TRUE),
    process_templates = templates_rec,
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms = function(...) invisible(TRUE),
    validate_build_output = function(...) invisible(TRUE)
  )
  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )

  build_multi_app(
    apps_dir = withr::local_tempdir(),
    output_dir = file.path(withr::local_tempdir(), "electron-app"),
    app_name = "Suite", apps_manifest = list(), default_type = "r-shiny",
    runtime_strategy = "system", sign = FALSE,
    platform = c("mac", "win"), arch = "arm64", icon = NULL, config = config,
    overwrite = TRUE, verbose = FALSE
  )

  mockery::expect_called(templates_rec, 1)
  expect_equal(mockery::mock_args(templates_rec)[[1]]$platform, c("mac", "win"))
})

test_that("build_multi_app writes runtime-manifest.json into each auto-download app dir", {
  local_no_r_lookup()
  skip_if_not_installed("mockery")

  apps_dir <- withr::local_tempdir()
  dir.create(file.path(apps_dir, "dash"))
  dir.create(file.path(apps_dir, "report"))
  writeLines("library(shiny)", file.path(apps_dir, "dash", "app.R"))
  writeLines("library(shiny)", file.path(apps_dir, "report", "app.R"))

  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "auto-download"),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "auto-download"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "auto-download")
  )

  mockery::stub(build_multi_app, "validate_node_npm", function() invisible(TRUE))
  mockery::stub(build_multi_app, "setup_electron_project", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "process_templates", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "install_npm_dependencies", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "build_for_platforms", function(...) invisible(TRUE))
  mockery::stub(build_multi_app, "validate_build_output", function(...) invisible(TRUE))

  build_multi_app(
    apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
    apps_manifest = apps_manifest, default_type = "r-shiny",
    runtime_strategy = "auto-download", sign = FALSE,
    platform = "mac", arch = "arm64", icon = NULL, config = config,
    overwrite = TRUE, verbose = FALSE
  )

  expect_true(fs::file_exists(
    fs::path(output_dir, "src", "apps", "dash", "runtime-manifest.json")))
  expect_true(fs::file_exists(
    fs::path(output_dir, "src", "apps", "report", "runtime-manifest.json")))
})

test_that("build_multi_app passes the signing config to build_for_platforms", {
  apps_dir <- withr::local_tempdir()
  output_dir <- file.path(withr::local_tempdir(), "electron-app")

  config <- list(
    build = list(type = "r-shiny"),
    signing = list(sign = TRUE, mac = list(team_id = "TEAM123456")),
    apps = list(
      list(id = "dash",   name = "Dash",   path = "./apps/dash"),
      list(id = "report", name = "Report", path = "./apps/report")
    )
  )
  apps_manifest <- list(
    list(id = "dash", name = "Dash", path = "src/apps/dash",
         type = "r-shiny", runtime_strategy = "shinylive"),
    list(id = "report", name = "Report", path = "src/apps/report",
         type = "r-shiny", runtime_strategy = "shinylive")
  )

  build_rec <- mockery::mock(invisible(TRUE))
  local_mocked_bindings(
    validate_node_npm = function(...) invisible(TRUE),
    setup_electron_project = function(...) invisible(TRUE),
    process_templates = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms = build_rec,
    validate_build_output = function(...) invisible(TRUE)
  )

  build_multi_app(
    apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
    apps_manifest = apps_manifest, default_type = "r-shiny",
    runtime_strategy = "shinylive", sign = TRUE,
    platform = "mac", arch = "arm64", icon = NULL, config = config,
    overwrite = TRUE, verbose = FALSE
  )

  # build_for_platforms() hands signing.mac.team_id to electron-builder
  mockery::expect_called(build_rec, 1)
  build_args <- mockery::mock_args(build_rec)[[1]]
  expect_true(build_args$sign)
  expect_equal(build_args$config$signing$mac$team_id, "TEAM123456")
})

test_that("resolve_brand_yml finds _brand.yml for native serve descriptor", {
  output_dir <- withr::local_tempdir()
  brand_dir <- file.path(output_dir, "src", "apps", "dash")
  dir.create(brand_dir, recursive = TRUE)
  writeLines("meta:\n  name: Dash", file.path(brand_dir, "_brand.yml"))

  apps_manifest <- list(
    list(
      id = "dash",
      serve = list(kind = "native", path = "src/apps/dash",
                   runtime_strategy = "system")
    )
  )

  result <- resolve_brand_yml(output_dir, TRUE, apps_manifest)
  expect_false(is.null(result))
  expect_equal(result$meta$name, "Dash")
})

test_that("resolve_brand_yml finds _brand.yml for shinylive serve descriptor", {
  output_dir <- withr::local_tempdir()
  brand_dir <- file.path(output_dir, "src", "shinylive-site", "viewer")
  dir.create(brand_dir, recursive = TRUE)
  writeLines("meta:\n  name: Viewer", file.path(brand_dir, "_brand.yml"))

  apps_manifest <- list(
    list(
      id = "viewer",
      serve = list(kind = "shinylive", site = "src/shinylive-site",
                   subdir = "viewer")
    )
  )

  result <- resolve_brand_yml(output_dir, TRUE, apps_manifest)
  expect_false(is.null(result))
  expect_equal(result$meta$name, "Viewer")
})

test_that("export_multi_app stages one shared shinylive site and build copies it once", {
  local_no_electron_lookup()
  skip_if_not_installed("mockery")

  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "alpha"), recursive = TRUE)
  dir.create(file.path(appdir, "apps", "beta"), recursive = TRUE)
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "alpha", "app.R"))
  writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
             file.path(appdir, "apps", "beta", "app.R"))

  yaml::write_yaml(list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "shinylive"),
    apps = list(
      list(id = "alpha", name = "Alpha", path = "./apps/alpha"),
      list(id = "beta",  name = "Beta",  path = "./apps/beta")
    )
  ), file.path(appdir, "_shinyelectron.yml"))

  config  <- read_config(appdir)
  destdir <- withr::local_tempdir()

  # Fake the converter: write the per-app subdir entry plus a SHARED, additive
  # shinylive/ asset tree at the site root (the subdir export model).
  fake_convert <- function(appdir, output_dir, subdir = NULL,
                           overwrite = FALSE, verbose = TRUE) {
    fs::dir_create(output_dir, recurse = TRUE)
    fs::dir_create(fs::path(output_dir, "shinylive"), recurse = TRUE)
    writeLines("asset", fs::path(output_dir, "shinylive", "webr.js"))
    fs::dir_create(fs::path(output_dir, subdir), recurse = TRUE)
    writeLines("<html></html>", fs::path(output_dir, subdir, "index.html"))
    fs::path_abs(output_dir)
  }

  testthat::local_mocked_bindings(
    convert_shiny_to_shinylive = fake_convert,
    validate_node_npm        = function(...) invisible(TRUE),
    setup_electron_project   = function(output_dir, ...) {
      fs::dir_create(fs::path(output_dir, "src"), recurse = TRUE); invisible(output_dir)
    },
    process_templates        = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms      = function(...) invisible(TRUE)
  )

  result <- export_multi_app(
    appdir = appdir, destdir = destdir, config = config,
    app_name = "Suite", overwrite = TRUE, build = TRUE, verbose = FALSE
  )
  out <- result$electron_app

  # Exactly one shared asset tree + two app subdirs under the shared site.
  expect_true(fs::dir_exists(fs::path(out, "src", "shinylive-site", "shinylive")))
  expect_true(fs::dir_exists(fs::path(out, "src", "shinylive-site", "alpha")))
  expect_true(fs::dir_exists(fs::path(out, "src", "shinylive-site", "beta")))
  expect_true(fs::file_exists(fs::path(out, "src", "shinylive-site", "alpha", "index.html")))

  # No per-app shinylive copies leaked into src/apps/<id> (Defect 2 stays fixed).
  expect_false(fs::dir_exists(fs::path(out, "src", "apps", "alpha")))
  expect_false(fs::dir_exists(fs::path(out, "src", "apps", "beta")))

  # Serve descriptors, order preserved, no stray top-level path.
  expect_equal(result$apps[[1]]$serve$kind, "shinylive")
  expect_equal(result$apps[[1]]$serve$site, "src/shinylive-site")
  expect_equal(result$apps[[1]]$serve$subdir, "alpha")
  expect_equal(result$apps[[2]]$serve$subdir, "beta")
  expect_null(result$apps[[1]]$path)
})

# --- Bundled-union scoping bug (container packages must not reach embed_r_runtime) ---

test_that("export_multi_app does not include container-app packages in bundled embed", {
  local_no_electron_lookup()
  local_no_r_lookup()
  # Fixture: two R apps -- one bundled, one container. The bundled app declares
  # pkgA; the container app declares pkgB. After the fix, embed_r_runtime must
  # receive only pkgA.  Before the fix it received both, because the union
  # accumulation was gated on app TYPE not app STRATEGY.

  appdir <- withr::local_tempdir()
  dir.create(file.path(appdir, "apps", "rbundled"), recursive = TRUE)
  dir.create(file.path(appdir, "apps", "rcontainer"), recursive = TRUE)
  writeLines(
    "library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
    file.path(appdir, "apps", "rbundled", "app.R")
  )
  writeLines(
    "library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
    file.path(appdir, "apps", "rcontainer", "app.R")
  )

  config <- list(
    app  = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    apps = list(
      list(id = "rbundled",   name = "Bundled App",   path = "./apps/rbundled"),
      list(id = "rcontainer", name = "Container App", path = "./apps/rcontainer",
           runtime_strategy = "container")
    )
  )

  destdir <- withr::local_tempdir()
  embed_rec <- mockery::mock()

  local_mocked_bindings(
    # Controlled dependency resolution: bundled app gets pkgA, container gets pkgB.
    resolve_app_dependencies = function(appdir, app_type, runtime_strategy, config, ...) {
      if (identical(runtime_strategy, "bundled")) {
        list(language = "r", packages = c("pkgA"), repos = list())
      } else {
        list(language = "r", packages = c("pkgB"), repos = list())
      }
    },
    # Avoid network calls inside generate_dependency_manifest (query_sysreqs).
    generate_dependency_manifest = function(packages, language,
                                            repos = NULL, index_urls = NULL,
                                            local_packages = character(0),
                                            requirements = NULL,
                                            bioconductor = NULL) {
      '{"schema_version":"2","language":"r","packages":[]}'
    },
    # Capture what embed_r_runtime receives.
    embed_r_runtime = function(output_dir, packages, repos, version,
                               platform, arch, verbose = TRUE,
                               prune, local_packages) {
      embed_rec(packages = packages, prune = prune, local_packages = local_packages)
      invisible(TRUE)
    },
    # Stub the heavy build-pipeline steps that require npm / Electron.
    validate_node_npm        = function(...) invisible(TRUE),
    setup_electron_project   = function(output_dir, ...) {
      fs::dir_create(fs::path(output_dir, "src"), recurse = TRUE)
      invisible(output_dir)
    },
    process_templates        = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms      = function(...) invisible(TRUE),
    validate_build_output    = function(...) invisible(TRUE)
  )

  export_multi_app(
    appdir   = appdir,
    destdir  = destdir,
    config   = config,
    app_name = "Suite",
    platform = "mac",
    arch     = "arm64",
    build    = TRUE,
    overwrite = TRUE,
    verbose  = FALSE
  )

  embed_args <- mockery::mock_args(embed_rec)[[1]]
  expect_true("pkgA" %in% embed_args$packages,
    label = "bundled app's package (pkgA) must reach embed_r_runtime")
  expect_false("pkgB" %in% embed_args$packages,
    label = "container app's package (pkgB) must NOT reach embed_r_runtime")
  expect_true(embed_args$prune)   # dependencies.r.prune defaults to TRUE
  expect_equal(embed_args$local_packages, character(0))   # no dependencies.r.local_packages
})

# --- App icon in the suite's package.json ---

test_that("build_multi_app points package.json at the icon it copies", {
  apps_dir <- withr::local_tempdir()
  for (id in c("dash", "admin")) {
    fs::dir_create(fs::path(apps_dir, id))
    writeLines("library(shiny)", fs::path(apps_dir, id, "app.R"))
  }
  config <- list(
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "dash",  name = "Dash",  path = "./apps/dash"),
      list(id = "admin", name = "Admin", path = "./apps/admin")
    )
  )
  apps_manifest <- lapply(config$apps, function(app) {
    list(id = app$id, name = app$name, type = "r-shiny",
         runtime_strategy = "system",
         serve = list(kind = "native", path = paste0("src/apps/", app$id),
                      runtime_strategy = "system"))
  })

  local_mocked_bindings(
    validate_node_npm        = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms      = function(...) invisible(TRUE),
    validate_build_output    = function(...) invisible(TRUE)
  )

  # Build the suite for every platform with an icon named `name`; return the
  # icon each platform's build config names and the files in assets/.
  build_suite <- function(name) {
    icon <- fs::path(withr::local_tempdir(), name)
    writeBin(as.raw(1:16), icon)
    output_dir <- fs::path(withr::local_tempdir(), "electron-app")
    build_multi_app(
      apps_dir = apps_dir, output_dir = output_dir, app_name = "Suite",
      apps_manifest = apps_manifest, default_type = "r-shiny",
      runtime_strategy = "system", sign = FALSE,
      platform = c("win", "mac", "linux"), arch = "x64", icon = icon,
      config = config, overwrite = TRUE, verbose = FALSE
    )
    pkg <- jsonlite::fromJSON(fs::path(output_dir, "package.json"),
                              simplifyVector = FALSE)
    list(
      icons = lapply(pkg$build[c("win", "mac", "linux")], function(p) p$icon),
      assets = list.files(fs::path(output_dir, "assets"))
    )
  }

  png <- build_suite("suite.png")
  expect_equal(
    png$icons,
    list(win = "assets/icon.png", mac = "assets/icon.png",
         linux = "assets/icon.png")
  )
  expect_contains(png$assets, "icon.png")

  # electron-builder cannot make a macOS or Linux icon from an .ico file.
  ico <- build_suite("suite.ico")
  expect_equal(ico$icons, list(win = "assets/icon.ico", mac = NULL, linux = NULL))
  expect_contains(ico$assets, "icon.ico")
})

test_that("a suite's bundled R apps install from every app's repositories", {
  local_no_electron_lookup()
  local_no_r_lookup()
  appdir <- withr::local_tempdir()
  for (id in c("first", "second")) {
    dir.create(file.path(appdir, "apps", id), recursive = TRUE)
    writeLines("library(shiny)", file.path(appdir, "apps", id, "app.R"))
  }
  config <- list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    apps = list(
      list(id = "first", name = "First", path = "./apps/first"),
      list(id = "second", name = "Second", path = "./apps/second")
    )
  )
  cran <- "https://cloud.r-project.org"
  bioc <- c("https://bioc.example/soft", "https://bioc.example/ann")
  embed <- mockery::mock(invisible(TRUE))

  local_mocked_bindings(
    resolve_app_dependencies = function(appdir, app_type, runtime_strategy, config, ...) {
      second <- grepl("second", appdir)
      list(language = "r", packages = "pkg",
           repos = if (second) c(cran, bioc) else cran, bioconductor = NULL)
    },
    generate_dependency_manifest = function(...) '{"schema_version":"2"}',
    embed_r_runtime = function(output_dir, packages, repos, ...) {
      embed(repos = repos)
      invisible(TRUE)
    },
    validate_node_npm = function(...) invisible(TRUE),
    setup_electron_project = function(output_dir, ...) {
      fs::dir_create(fs::path(output_dir, "src"), recurse = TRUE)
      invisible(output_dir)
    },
    process_templates = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms = function(...) invisible(TRUE),
    validate_build_output = function(...) invisible(TRUE)
  )

  export_multi_app(appdir = appdir, destdir = withr::local_tempdir(), config = config,
                   app_name = "Suite", platform = "mac", arch = "arm64",
                   build = TRUE, overwrite = TRUE, verbose = FALSE)

  expect_equal(mockery::mock_args(embed)[[1]]$repos, c(cran, bioc))
})

# --- Container image of a suite ---

# Build a suite of R apps through build_multi_app(), with the templates real
# and npm and the network stubbed. `deps` holds each app's resolved
# dependencies by id; returns the build directory.
build_suite_with_deps <- function(config, deps, env = parent.frame()) {
  appdir <- withr::local_tempdir(.local_envir = env)
  for (a in config$apps) {
    dir.create(file.path(appdir, "apps", a$id), recursive = TRUE)
    writeLines("library(shiny)", file.path(appdir, "apps", a$id, "app.R"))
  }
  dest <- withr::local_tempdir(.local_envir = env)
  local_no_electron_lookup(env)
  local_no_r_lookup(env)
  local_no_repo_check(env)
  testthat::local_mocked_bindings(
    resolve_app_dependencies = function(appdir, app_type, runtime_strategy, config, ...) {
      deps[[basename(appdir)]]
    },
    query_sysreqs = function(...) character(0),
    embed_r_runtime = function(...) invisible(TRUE),
    validate_node_npm = function(...) invisible(TRUE),
    install_npm_dependencies = function(...) invisible(TRUE),
    build_for_platforms = function(...) invisible(TRUE),
    validate_build_output = function(...) invisible(TRUE),
    .env = env
  )
  export_multi_app(appdir = appdir, destdir = dest, config = config,
                   app_name = "Suite", platform = "mac", arch = "arm64",
                   build = TRUE, overwrite = TRUE, verbose = FALSE)
  dest
}

test_that("a suite's container image installs every container app's packages", {
  bioc <- c("https://bioconductor.org/packages/3.24/bioc",
            "https://bioconductor.org/packages/3.24/data/annotation")
  config <- list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "container"),
    apps = list(
      list(id = "plots", name = "Plots", path = "./apps/plots"),
      list(id = "seq", name = "Seq", path = "./apps/seq")
    )
  )
  deps <- list(
    plots = list(language = "r", packages = "ggplot2", repos = "https://cloud.r-project.org"),
    seq = list(language = "r", packages = "Biostrings",
               repos = c("https://cloud.r-project.org", bioc))
  )
  dest <- build_suite_with_deps(config, deps)

  lines <- readLines(file.path(dest, "electron-app", "dockerfiles", "Dockerfile"))
  install <- grep("^RUN .*install.packages\\(c\\(", lines, value = TRUE)
  expect_length(install, 1)
  expect_match(install, "'ggplot2', 'Biostrings'", fixed = TRUE)
  expect_match(install, "^RUN . /etc/os-release && ")
  expect_match(install, "packagemanager.posit.co/bioconductor/__linux__/${VERSION_CODENAME}/latest/packages/3.24/",
               fixed = TRUE)
})

test_that("a suite whose default strategy is not container still copies the Dockerfile for its container app", {
  config <- list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "bundled"),
    apps = list(
      list(id = "plots", name = "Plots", path = "./apps/plots"),
      list(id = "seq", name = "Seq", path = "./apps/seq", runtime_strategy = "container")
    )
  )
  deps <- list(
    plots = list(language = "r", packages = "scales", repos = "https://cloud.r-project.org"),
    seq = list(language = "r", packages = "ggplot2", repos = "https://cloud.r-project.org")
  )
  dest <- build_suite_with_deps(config, deps)

  lines <- readLines(file.path(dest, "electron-app", "dockerfiles", "Dockerfile"))
  install <- grep("^RUN .*install.packages\\(c\\(", lines, value = TRUE)
  expect_match(install, "'ggplot2'", fixed = TRUE)
  expect_no_match(install, "scales", fixed = TRUE)
})

# --- Suite Dockerfile: language choice, empty case, merged repositories ---

# A build directory holding each app's dependencies.json, and the config
# naming the apps. `deps` is a named list of parsed dependency files.
suite_build_dir <- function(deps, env = parent.frame()) {
  out <- withr::local_tempdir(.local_envir = env)
  for (id in names(deps)) {
    fs::dir_create(fs::path(out, "src", "apps", id), recurse = TRUE)
    jsonlite::write_json(deps[[id]], fs::path(out, "src", "apps", id, "dependencies.json"),
                         auto_unbox = TRUE)
  }
  out
}

suite_config <- function(ids) {
  list(apps = lapply(ids, function(id) list(id = id)))
}

test_that("a suite with no container app writes no Dockerfile", {
  local_no_r_lookup()
  out <- suite_build_dir(list(a = list(language = "r", packages = "ggplot2")))
  copy_suite_dockerfile(out, suite_config("a"), "r-shiny", "bundled", "r-shiny",
                        verbose = FALSE)
  expect_false(fs::dir_exists(fs::path(out, "dockerfiles")))
})

test_that("a suite whose container apps have no dependency file says the image installs no app packages", {
  local_no_r_lookup()
  out <- suite_build_dir(list())
  config <- suite_config(c("a", "b"))
  expect_message(
    copy_suite_dockerfile(out, config, c("r-shiny", "r-shiny"), c("container", "container"),
                          "r-shiny", verbose = TRUE),
    "No container app in this suite has a dependency file"
  )
  lines <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_false(any(grepl("App-specific", lines, fixed = TRUE)))

  out2 <- suite_build_dir(list())
  expect_no_message(
    copy_suite_dockerfile(out2, config, c("r-shiny", "r-shiny"), c("container", "container"),
                          "r-shiny", verbose = FALSE)
  )
})

test_that("a mixed suite's image is for the default type's language and names the apps left out", {
  local_no_r_lookup()
  local_mocked_bindings(query_sysreqs = function(...) character(0))
  deps <- list(
    py = list(language = "python", packages = "pandas", requirements = "pandas"),
    r1 = list(language = "r", packages = "ggplot2", repos = "https://cloud.r-project.org"),
    r2 = list(language = "r", packages = "scales", repos = "https://cloud.r-project.org")
  )
  out <- suite_build_dir(deps)
  config <- suite_config(c("py", "r1", "r2"))
  types <- c("py-shiny", "r-shiny", "r-shiny")

  expect_warning(
    copy_suite_dockerfile(out, config, types, rep("container", 3), "r-shiny",
                          verbose = FALSE),
    class = "shinyelectron_suite_mixed_container_languages"
  )
  lines <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("ggplot2', 'scales", lines, fixed = TRUE)))
  expect_false(any(grepl("pandas", lines, fixed = TRUE)))

  out2 <- suite_build_dir(deps)
  cnd <- tryCatch(
    copy_suite_dockerfile(out2, config, types, rep("container", 3), "r-shiny",
                          verbose = FALSE),
    shinyelectron_suite_mixed_container_languages = function(e) e
  )
  expect_match(conditionMessage(cnd), "py", fixed = TRUE)
  expect_match(conditionMessage(cnd), "runs R apps only", fixed = TRUE)
  expect_match(conditionMessage(cnd), "cannot start from it", fixed = TRUE)
  expect_match(conditionMessage(cnd), "another runtime strategy", fixed = TRUE)
  expect_match(conditionMessage(cnd), "suite of their own", fixed = TRUE)
})

test_that("a suite whose default type has no container app uses the first container app's language", {
  deps <- list(
    py = list(language = "python", packages = "pandas", requirements = "pandas"),
    r1 = list(language = "r", packages = "ggplot2")
  )
  out <- suite_build_dir(deps)
  suppressWarnings(
    copy_suite_dockerfile(out, suite_config(c("py", "r1")), c("py-shiny", "r-shiny"),
                          c("container", "bundled"), "r-shiny", verbose = FALSE)
  )
  lines <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("pip install", lines, fixed = TRUE)))
  expect_false(any(grepl("ggplot2", lines, fixed = TRUE)))
})

test_that("a suite image merges CRAN, Bioconductor and r-universe repositories without duplicates", {
  local_no_r_lookup()
  local_mocked_bindings(query_sysreqs = function(...) character(0))
  cran <- "https://cloud.r-project.org"
  bioc <- "https://bioconductor.org/packages/3.24/bioc"
  universe <- "https://acme.r-universe.dev"
  deps <- list(
    a = list(language = "r", packages = c("ggplot2", "Biostrings"), repos = c(cran, bioc)),
    b = list(language = "r", packages = c("ggplot2", "acme"), repos = c(cran, universe, bioc))
  )
  out <- suite_build_dir(deps)
  copy_suite_dockerfile(out, suite_config(c("a", "b")), c("r-shiny", "r-shiny"),
                        c("container", "container"), "r-shiny", verbose = FALSE)

  lines <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  run <- grep("^RUN .*install.packages\\(c\\(", lines, value = TRUE)
  expect_match(run, "c('ggplot2', 'Biostrings', 'acme')", fixed = TRUE)
  expect_equal(lengths(regmatches(run, gregexpr("packages/3.24/bioc", run, fixed = TRUE))), 1)
  expect_equal(lengths(regmatches(run, gregexpr("acme.r-universe.dev", run, fixed = TRUE))), 1)
  expect_no_match(run, "cloud.r-project.org", fixed = TRUE)
})

test_that("a suite image warns when container apps pin one Python package differently", {
  deps <- list(
    a = list(language = "python", packages = "pandas", requirements = "pandas==1.5.0"),
    b = list(language = "python", packages = "pandas", requirements = "pandas==2.0.0")
  )
  out <- suite_build_dir(deps)
  cnd <- tryCatch(
    copy_suite_dockerfile(out, suite_config(c("a", "b")), c("py-shiny", "py-shiny"),
                          c("container", "container"), "py-shiny", verbose = FALSE),
    shinyelectron_suite_conflicting_requirements = function(e) e
  )
  expect_s3_class(cnd, "shinyelectron_suite_conflicting_requirements")
  expect_match(conditionMessage(cnd), "pandas", fixed = TRUE)
  expect_match(conditionMessage(cnd), "a (pandas==1.5.0)", fixed = TRUE)
  expect_match(conditionMessage(cnd), "b (pandas==2.0.0)", fixed = TRUE)

  # Both specs still reach pip, as before.
  suppressWarnings(copy_suite_dockerfile(
    out, suite_config(c("a", "b")), c("py-shiny", "py-shiny"),
    c("container", "container"), "py-shiny", verbose = FALSE))
  lines <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("pandas==1.5.0", lines, fixed = TRUE) & grepl("pandas==2.0.0", lines, fixed = TRUE)))
})

test_that("the conflicting-requirements warning names the right apps when one has no dependency file", {
  deps <- list(
    beta = list(language = "python", packages = "pandas", requirements = "pandas==1.5.0"),
    gamma = list(language = "python", packages = "pandas", requirements = "pandas==2.0.0")
  )
  out <- suite_build_dir(deps)
  cnd <- tryCatch(
    copy_suite_dockerfile(out, suite_config(c("alpha", "beta", "gamma")),
                          rep("py-shiny", 3), rep("container", 3), "py-shiny",
                          verbose = FALSE),
    shinyelectron_suite_conflicting_requirements = function(e) e
  )
  expect_s3_class(cnd, "shinyelectron_suite_conflicting_requirements")
  expect_match(conditionMessage(cnd), "beta (pandas==1.5.0)", fixed = TRUE)
  expect_match(conditionMessage(cnd), "gamma (pandas==2.0.0)", fixed = TRUE)
  expect_no_match(conditionMessage(cnd), "alpha", fixed = TRUE)
})

# A suite of two apps, a and b. App a has a _brand.yml of its own; the suite's
# root has a dark one unless `root_brand` is FALSE.
local_branded_suite <- function(root_brand = TRUE, env = parent.frame()) {
  appdir <- withr::local_tempdir(.local_envir = env)
  for (id in c("a", "b")) {
    dir.create(file.path(appdir, "apps", id), recursive = TRUE)
    writeLines("library(shiny)\nshinyApp(ui=fluidPage(), server=function(i,o){})",
               file.path(appdir, "apps", id, "app.R"))
  }
  if (root_brand) {
    yaml::write_yaml(
      list(color = list(background = "#222222", foreground = "#ffffff", primary = "#375a7f")),
      file.path(appdir, "_brand.yml")
    )
  }
  yaml::write_yaml(list(color = list(primary = "#ff6600")),
                   file.path(appdir, "apps", "a", "_brand.yml"))
  appdir
}

branded_suite_config <- function() {
  list(
    app = list(name = "Suite", version = "1.0.0"),
    build = list(type = "r-shiny", runtime_strategy = "system"),
    apps = list(
      list(id = "a", name = "A", path = "./apps/a"),
      list(id = "b", name = "B", path = "./apps/b")
    )
  )
}

# Export a branded suite with the Electron build stubbed, then render its
# launcher with the brand and apps the build was given.
render_branded_launcher <- function(appdir, env = parent.frame()) {
  destdir <- file.path(withr::local_tempdir(.local_envir = env), "out")
  seen <- new.env()
  mockery::stub(export_multi_app, "build_multi_app", function(...) {
    args <- list(...)
    seen$brand <- args$brand
    seen$apps <- args$apps_manifest
    d <- file.path(destdir, "electron-app")
    fs::dir_create(d)
    d
  })
  export_multi_app(appdir = appdir, destdir = destdir, config = branded_suite_config(),
                   app_name = "Suite", runtime_strategy = "system",
                   build = TRUE, overwrite = TRUE, verbose = FALSE)
  out <- withr::local_tempdir(.local_envir = env)
  process_templates(out, "Suite", "r-shiny", runtime_strategy = "system",
                    config = list(app = list(version = "1.0.0")),
                    is_multi_app = TRUE, apps_manifest = seen$apps,
                    brand = seen$brand, verbose = FALSE)
  paste(readLines(file.path(out, "launcher.html")), collapse = "\n")
}

test_that("each app's theme comes from its own brand, else the suite's", {
  appdir <- local_branded_suite()
  destdir <- file.path(withr::local_tempdir(), "out")
  export_multi_app(appdir = appdir, destdir = destdir, config = branded_suite_config(),
                   app_name = "Suite", runtime_strategy = "system",
                   build = FALSE, overwrite = TRUE, verbose = FALSE)
  apps <- jsonlite::read_json(file.path(destdir, "apps-manifest.json"))$apps
  # App a's own brand sets only a primary colour, so its neutrals are today's.
  expect_identical(apps[[1]]$theme$primary, "#ff6600")
  expect_identical(apps[[1]]$theme$background, "#f8fafc")
  expect_identical(apps[[2]]$theme$primary, "#375a7f")
  expect_identical(apps[[2]]$theme$background, "#222222")
  expect_identical(apps[[2]]$theme$splash_background, "#222222")
})

test_that("the launcher uses the suite root's brand, else the first app's", {
  launcher <- render_branded_launcher(local_branded_suite())
  expect_match(launcher, "--se-background: #222222;", fixed = TRUE)
  expect_match(launcher, "--se-primary: #375a7f;", fixed = TRUE)

  launcher <- render_branded_launcher(local_branded_suite(root_brand = FALSE))
  expect_match(launcher, "--se-background: #f8fafc;", fixed = TRUE)
  expect_match(launcher, "--se-primary: #ff6600;", fixed = TRUE)
})

test_that("a suite's startup page gets every app's theme by id", {
  vars <- generate_template_variables(
    app_name = "Suite", app_slug = "suite", app_type = "r-shiny",
    runtime_strategy = "system", icon = NULL, backend_module = "native-r.js",
    brand = NULL, config = list(app = list(version = "1.0.0")), is_multi_app = TRUE,
    apps_manifest = list(
      list(id = "a", name = "A", theme = list(primary = "#ff6600")),
      list(id = "b", name = "B", theme = list(primary = "#375a7f"))
    )
  )
  expect_identical(vars$app_themes_json, '{"a":{"primary":"#ff6600"},"b":{"primary":"#375a7f"}}')

  single <- generate_template_variables(
    app_name = "App", app_slug = "app", app_type = "r-shiny",
    runtime_strategy = "system", icon = NULL, backend_module = "native-r.js",
    brand = NULL, config = list(app = list(version = "1.0.0"))
  )
  expect_identical(single$app_themes_json, "{}")
})

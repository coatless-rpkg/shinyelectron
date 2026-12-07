# tests/testthat/test-build-runtime.R

test_that("embed_r_runtime resolves the recursive closure minus pre_installed and targets the sibling library", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  install_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "install_r_portable", function(version, platform, arch, verbose) {
    install_rec(version = version, platform = platform, arch = arch)
    fs::path(out, "cached-r")
  })

  copy_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    copy_rec(src = src, dst = dst)
    # Pre-populate one transitive dep so the pre_installed setdiff is exercised,
    # and drop a real Rscript so the cached-binary existence check passes.
    fs::dir_create(fs::path(dst, "library", "rlang"), recurse = TRUE)
    fs::dir_create(fs::path(dst, "bin"))
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })

  mockery::stub(embed_r_runtime, "r_executable",
                function(version, platform, arch) fs::path(out, "runtime", "R", "bin", "Rscript"))

  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies",
                function(packages, db, which, recursive) {
                  list(shiny = c("htmltools", "rlang"), htmltools = "rlang")
                })

  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    run_rec(command = command, args = args, code = install_code_from(args))
    lib <- fs::path(out, "runtime", "R", "library")
    for (p in c("shiny", "htmltools")) fs::dir_create(fs::path(lib, p))
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out,
    packages = c("shiny", "htmltools"),
    repos = c(CRAN = "https://cloud.r-project.org"),
    version = "4.4.1",
    platform = "mac",
    arch = "arm64",
    verbose = FALSE
  )

  # Runtime install + copy happened with the resolved version and scalar plat/arch.
  install_r_called <- mockery::mock_args(install_rec)[[1]]
  expect_equal(install_r_called$version, "4.4.1")
  expect_equal(install_r_called$platform, "mac")
  expect_equal(install_r_called$arch, "arm64")
  expect_equal(mockery::mock_args(copy_rec)[[1]]$dst, fs::path(out, "runtime", "R"))

  # The install ran against the SIBLING runtime/R/library path.
  r_code <- mockery::mock_args(run_rec)[[1]]$code
  expect_match(r_code, "runtime/R/library", fixed = TRUE)

  # Resolved set == recursive closure {shiny,htmltools,rlang} minus pre_installed {rlang}.
  expect_match(r_code, "'shiny'", fixed = TRUE)
  expect_match(r_code, "'htmltools'", fixed = TRUE)
  expect_false(grepl("'rlang'", r_code, fixed = TRUE))

  # A ready-made build when there is one, the source otherwise.
  expect_match(r_code, "type = 'both'", fixed = TRUE)
  expect_match(r_code, "install.packages.compile.from.source", fixed = TRUE)
  # The ready-made builds are installed first, in a call of their own, so the
  # portable R fixes them before a source package's load test loads them.
  ready <- regexpr("type = 'binary'", r_code, fixed = TRUE)
  expect_gt(ready, 0)
  expect_lt(ready, regexpr("type = 'both'", r_code, fixed = TRUE))
})

test_that("embed_r_runtime names a dependency that did not arrive", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  mockery::stub(embed_r_runtime, "install_r_portable",
                function(version, platform, arch, verbose) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "library"), recurse = TRUE)
    fs::dir_create(fs::path(dst, "bin"))
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(version, platform, arch) fs::path(out, "runtime", "R", "bin", "Rscript"))
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies",
                function(packages, db, which, recursive) list(shiny = "htmltools"))
  # Only the app's own package arrives; its dependency does not.
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    fs::dir_create(fs::path(out, "runtime", "R", "library", "shiny"))
    list(status = 0, stdout = "", stderr = "")
  })

  expect_error(
    embed_r_runtime(
      output_dir = out, packages = "shiny",
      repos = c(CRAN = "https://cloud.r-project.org"),
      version = "4.4.1", platform = "mac", arch = "arm64", verbose = FALSE
    ),
    "Failed to install bundled R packages: htmltools"
  )
})

test_that("embed_r_runtime allows 30 minutes for the packages and says when they did not finish", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  mockery::stub(embed_r_runtime, "install_r_portable",
                function(version, platform, arch, verbose) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "library"), recurse = TRUE)
    fs::dir_create(fs::path(dst, "bin"))
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(version, platform, arch) fs::path(out, "runtime", "R", "bin", "Rscript"))
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies",
                function(packages, db, which, recursive) list(shiny = character(0)))
  # processx::run() stops R when the time runs out, and says so.
  run_rec <- mockery::mock(list(status = NA_integer_, stdout = "", stderr = "", timeout = TRUE))
  mockery::stub(embed_r_runtime, "processx::run", run_rec)

  err <- expect_error(
    embed_r_runtime(
      output_dir = out, packages = "shiny",
      repos = c(CRAN = "https://cloud.r-project.org"),
      version = "4.4.1", platform = "mac", arch = "arm64", verbose = FALSE
    ),
    "The package install did not finish within 30 minutes",
    fixed = TRUE
  )
  expect_no_match(conditionMessage(err), "exit code")
  expect_equal(mockery::mock_args(run_rec)[[1]]$timeout, 1800)
})

test_that("embed_r_runtime gives R a library path that holds a quote intact", {
  skip_if_not_installed("mockery")
  out <- fs::path(withr::local_tempdir(), "O'Brien's app")
  fs::dir_create(out)
  lib <- as.character(fs::path_abs(fs::path(out, "runtime", "R", "library")))

  mockery::stub(embed_r_runtime, "install_r_portable",
                function(version, platform, arch, verbose) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "library"), recurse = TRUE)
    fs::dir_create(fs::path(dst, "bin"))
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(version, platform, arch) fs::path(out, "runtime", "R", "bin", "Rscript"))
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies",
                function(packages, db, which, recursive) list(shiny = character(0)))
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    run_rec(args = args, code = install_code_from(args))
    fs::dir_create(fs::path(lib, "shiny"))
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out, packages = "shiny",
    repos = c(CRAN = "https://cloud.r-project.org"),
    version = "4.4.1", platform = "mac", arch = "arm64", verbose = FALSE
  )
  r_code <- mockery::mock_args(run_rec)[[1]]$code
  tokens <- utils::getParseData(parse(text = r_code, keep.source = TRUE))
  strings <- vapply(tokens$text[tokens$token == "STR_CONST"],
                    function(x) eval(parse(text = x)[[1]]), character(1), USE.NAMES = FALSE)
  expect_true(lib %in% strings)
  expect_false(any(grepl("Brien", strings) & strings != lib))
})

test_that("embed_r_runtime counts the bundled R's own packages as installed", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  # The cached portable R, whose own library holds its base and recommended
  # packages.
  r_home <- fs::path(out, "cached-r", "portable-r-4.6.2-macos-arm64")
  rscript <- fs::path(r_home, "bin", "Rscript")
  fs::dir_create(fs::path_dir(rscript))
  writeLines("#!/bin/sh", rscript)
  own <- c(methods = "base", utils = "base", grDevices = "base", Matrix = "recommended")
  for (pkg in names(own)) {
    fs::dir_create(fs::path(r_home, "library", pkg))
    writeLines(
      c(paste("Package:", pkg), "Version: 1.0", paste("Priority:", own[[pkg]])),
      fs::path(r_home, "library", pkg, "DESCRIPTION")
    )
  }

  mockery::stub(embed_r_runtime, "install_r_portable", function(...) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable", function(...) rscript)
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  # As tools::package_dependencies() reports them, base packages included.
  mockery::stub(embed_r_runtime, "tools::package_dependencies", function(...) {
    list(
      shiny = c("methods", "utils", "grDevices", "htmltools", "Matrix"),
      htmltools = c("utils", "grDevices")
    )
  })
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    run_rec(args = args, code = install_code_from(args))
    # Only the repository packages arrive in the bundled library.
    for (p in c("shiny", "htmltools")) {
      fs::dir_create(fs::path(out, "runtime", "R", "library", p), recurse = TRUE)
    }
    list(status = 0, stdout = "", stderr = "")
  })

  expect_no_error(embed_r_runtime(
    output_dir = out, packages = "shiny",
    repos = c(CRAN = "https://cloud.r-project.org"),
    version = "4.6.2", platform = "mac", arch = "arm64", verbose = FALSE
  ))

  r_code <- mockery::mock_args(run_rec)[[1]]$code
  expect_match(r_code, "'shiny'", fixed = TRUE)
  expect_match(r_code, "'htmltools'", fixed = TRUE)
  # install.packages() refuses base packages, so they are not asked for.
  for (pkg in c("methods", "utils", "grDevices")) {
    expect_false(grepl(sprintf("'%s'", pkg), r_code, fixed = TRUE), label = pkg)
  }
  # A recommended package is still installed, in the version that packages
  # built against it expect; the R's own copy counts if that install fails.
  expect_match(r_code, "'Matrix'", fixed = TRUE)
})

test_that("embed_r_runtime embeds the interpreter even when packages is empty", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  install_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "install_r_portable", function(version, platform, arch, verbose) {
    install_rec()
    fs::path(out, "cached-r")
  })
  copy_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    copy_rec()
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  run_rec <- mockery::mock(list(status = 0, stdout = "", stderr = ""))
  mockery::stub(embed_r_runtime, "processx::run", run_rec)
  # The package-install branch (and thus r_executable) must not be entered.
  mockery::stub(embed_r_runtime, "r_executable",
                function(...) stop("r_executable must not be called for empty packages"))

  embed_r_runtime(
    output_dir = out,
    packages = character(0),
    repos = c(CRAN = "https://cloud.r-project.org"),
    version = "4.4.1",
    platform = "mac",
    arch = "arm64",
    verbose = FALSE
  )

  mockery::expect_called(install_rec, 1)   # interpreter still installed
  mockery::expect_called(copy_rec, 1)      # runtime still copied
  mockery::expect_called(run_rec, 0)       # install.packages NOT invoked
})

test_that("embed_r_runtime installs local packages after the repository packages and prunes last", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  src <- withr::local_tempdir()
  local_pkg <- file.path(src, "MyPkg")
  dir.create(local_pkg)
  writeLines(c("Package: MyPkg", "Version: 0.1.0", "Imports: jsonlite (>= 1.8.0)"),
             file.path(local_pkg, "DESCRIPTION"))

  mockery::stub(embed_r_runtime, "install_r_portable", function(...) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "bin"), recurse = TRUE)
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  cached_rscript <- fs::path(out, "cached-r", "bin", "Rscript")
  fs::dir_create(fs::path_dir(cached_rscript))
  writeLines("#!/bin/sh", cached_rscript)
  mockery::stub(embed_r_runtime, "r_executable", function(...) cached_rscript)
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  deps_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "tools::package_dependencies",
                function(packages, db, which, recursive) {
                  deps_rec(packages = packages)
                  list()
                })

  # One recorder shared by the three stubs keeps the order of the steps.
  steps_rec <- mockery::mock()
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    steps_rec("repository")
    run_rec(args = args, code = install_code_from(args))
    lib <- fs::path(out, "runtime", "R", "library")
    for (p in c("shiny", "jsonlite")) fs::dir_create(fs::path(lib, p), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })
  local_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "install_local_r_packages",
                function(rscript, local_packages, lib_path, verbose) {
                  steps_rec("local")
                  local_rec(rscript = rscript, local_packages = local_packages,
                            lib_path = lib_path)
                  invisible("MyPkg")
                })
  # Pruning runs once everything is installed, so it also covers the local
  # packages.
  mockery::stub(embed_r_runtime, "prune_bundled_r_runtime",
                function(runtime_dir, verbose) {
                  steps_rec("prune")
                  invisible(list(files = 0L, bytes = 0))
                })

  embed_r_runtime(
    output_dir = out, packages = c("shiny", "MyPkg"),
    repos = "https://cloud.r-project.org", version = "4.4.1",
    platform = "mac", arch = "arm64", verbose = FALSE,
    local_packages = local_pkg
  )

  # The local package's declared import comes from the repository; the local
  # package itself never does.
  r_code <- mockery::mock_args(run_rec)[[1]]$code
  resolved_for <- mockery::mock_args(deps_rec)[[1]]$packages
  expect_match(r_code, "'jsonlite'", fixed = TRUE)
  expect_match(r_code, "'shiny'", fixed = TRUE)
  expect_false(grepl("'MyPkg'", r_code, fixed = TRUE))
  expect_false("MyPkg" %in% resolved_for)

  steps <- vapply(mockery::mock_args(steps_rec), `[[`, character(1), 1)
  expect_equal(steps, c("repository", "local", "prune"))
  local_args <- mockery::mock_args(local_rec)[[1]]
  expect_equal(local_args$rscript, cached_rscript)
  expect_equal(names(local_args$local_packages), "MyPkg")
  expect_equal(normalizePath(local_args$local_packages$MyPkg$path), normalizePath(local_pkg))
  expect_equal(local_args$lib_path, fs::path(out, "runtime", "R", "library"))
})

test_that("embed_r_runtime falls back to the default repository when repos is NULL", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  mockery::stub(embed_r_runtime, "install_r_portable", function(...) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "bin"), recurse = TRUE)
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(...) fs::path(out, "runtime", "R", "bin", "Rscript"))
  avail_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "utils::available.packages", function(repos) {
    avail_rec(repos = repos)
    matrix(nrow = 0, ncol = 0)
  })
  mockery::stub(embed_r_runtime, "tools::package_dependencies", function(...) list())
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    run_rec(args = args, code = install_code_from(args))
    fs::dir_create(fs::path(out, "runtime", "R", "library", "shiny"), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out, packages = "shiny", repos = NULL, version = "4.4.1",
    platform = "mac", arch = "arm64", verbose = FALSE
  )

  expect_equal(mockery::mock_args(avail_rec)[[1]]$repos, "https://cloud.r-project.org")
  r_code <- mockery::mock_args(run_rec)[[1]]$code
  expect_match(r_code, "repos = c('https://cloud.r-project.org')", fixed = TRUE)
})

# Stub everything embed_r_runtime() does before the package install, with
# `closure` as each package's dependencies through any path, and return the R
# code it gives the portable R.
bundled_install_code <- function(packages, closure,
                                 repos = "https://cloud.r-project.org") {
  out <- withr::local_tempdir()
  lib <- fs::path(out, "runtime", "R", "library")
  run_rec <- mockery::mock()
  fns <- list(
    install_r_portable = function(...) fs::path(out, "cached-r"),
    copy_dir_contents = function(src, dst) {
      fs::dir_create(fs::path(dst, "bin"), recurse = TRUE)
      writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
      invisible(dst)
    },
    r_executable = function(...) fs::path(out, "runtime", "R", "bin", "Rscript"),
    `utils::available.packages` = function(repos) matrix(nrow = 0, ncol = 0),
    `tools::package_dependencies` = function(packages, db, which, recursive) {
      stats::setNames(lapply(packages, function(p) closure[[p]] %||% character(0)), packages)
    },
    `processx::run` = function(command, args, ...) {
      run_rec(args = args, code = install_code_from(args))
      for (p in names(closure)) fs::dir_create(fs::path(lib, p), recurse = TRUE)
      list(status = 0, stdout = "", stderr = "")
    }
  )
  for (name in names(fns)) mockery::stub(embed_r_runtime, name, fns[[name]])
  embed_r_runtime(
    output_dir = out, packages = packages, repos = repos,
    version = "4.6.2", platform = "mac", arch = "arm64", verbose = FALSE
  )
  mockery::mock_args(run_rec)[[1]]$code
}

# Run bundled install code in an R whose .Platform$pkgType is `pkg_type`,
# where the repository indexes are `source` and `binary` (lists of Version
# and NeedsCompilation by package), install.packages() records its calls as
# "<type> <packages>", options() records the names it sets as
# "options <names>", and .libPaths() records the library it is given as
# "libPaths <path>".
run_bundled_install_code <- function(r_code, source, binary,
                                     pkg_type = "mac.binary.big-sur-arm64") {
  index <- function(x) {
    m <- cbind(Package = names(x), Version = vapply(x, `[[`, "", "Version"),
               NeedsCompilation = vapply(x, `[[`, "", "NeedsCompilation"))
    rownames(m) <- names(x)
    m
  }
  rec <- new.env()
  rec$calls <- character(0)
  env <- new.env(parent = baseenv())
  env$.Platform <- utils::modifyList(.Platform, list(pkgType = pkg_type))
  env$options <- function(...) {
    rec$calls <- c(rec$calls, paste("options", paste(names(list(...)), collapse = ",")))
    invisible()
  }
  env$.libPaths <- function(new) {
    rec$calls <- c(rec$calls, paste("libPaths", paste(new, collapse = ",")))
    invisible()
  }
  env$available.packages <- function(repos, type = "source") {
    index(if (identical(type, "binary")) binary else source)
  }
  env$install.packages <- function(pkgs, ..., type = "default") {
    rec$calls <- c(rec$calls, paste(type, paste(pkgs, collapse = ",")))
  }
  eval(parse(text = r_code), envir = env)
  rec$calls
}

pkg_entry <- function(version = "1.0", compiled = FALSE) {
  list(Version = version, NeedsCompilation = if (compiled) "yes" else "no")
}

test_that("embed_r_runtime installs each source package after everything it reaches, through any package", {
  skip_if_not_installed("mockery")
  # topS -> readyB -> srcOnlyC -> srcOnlyD. In one call R installs srcOnlyD
  # and topS first, since neither needs another package of the call
  # directly, and topS then fails its load test.
  closure <- list(
    topS = c("readyB", "srcOnlyC", "srcOnlyD"), readyB = c("srcOnlyC", "srcOnlyD"),
    srcOnlyC = "srcOnlyD", srcOnlyD = character(0)
  )
  source <- lapply(closure, function(x) pkg_entry())
  binary <- list(readyB = pkg_entry(compiled = TRUE))

  installs <- function(calls) grep("^(options|libPaths) ", calls, value = TRUE, invert = TRUE)
  code <- bundled_install_code("topS", closure)
  calls <- run_bundled_install_code(code, source, binary)
  expect_equal(installs(calls), c("binary readyB", "source srcOnlyD", "source srcOnlyC", "source topS"))

  # The shape without srcOnlyD.
  short <- list(topS = c("readyB", "srcOnlyC"), readyB = "srcOnlyC", srcOnlyC = character(0))
  calls <- run_bundled_install_code(bundled_install_code("topS", short), source[names(short)], binary)
  expect_equal(installs(calls), c("binary readyB", "source srcOnlyC", "source topS"))

  # An R that only builds from source takes the same order.
  calls <- run_bundled_install_code(code, source, list(), pkg_type = "source")
  expect_equal(installs(calls), c("default srcOnlyD", "default srcOnlyC", "default readyB", "default topS"))
})

test_that("embed_r_runtime installs a newer source of a package without compiled code instead of its older ready-made build", {
  skip_if_not_installed("mockery")
  closure <- list(topN = c("pureP", "compC"), pureP = character(0), compC = character(0))
  source <- list(topN = pkg_entry("1.0", TRUE), pureP = pkg_entry("1.1"), compC = pkg_entry("1.1", TRUE))
  binary <- list(topN = pkg_entry("1.0", TRUE), pureP = pkg_entry("1.0"), compC = pkg_entry("1.0", TRUE))

  calls <- run_bundled_install_code(bundled_install_code("topN", closure), source, binary)
  # Only pureP builds without a compiler, so only pureP goes to the source step.
  expect_equal(grep("^(options|libPaths) ", calls, value = TRUE, invert = TRUE),
               c("binary compC,topN", "source pureP"))
})

test_that("embed_r_runtime leaves a package with compiled code and no ready-made build to type = 'both'", {
  skip_if_not_installed("mockery")
  # With install.packages.compile.from.source set to "never", type = "both"
  # leaves such a package out rather than compiling it.
  closure <- list(topZ = c("compS", "pureS"), compS = character(0), pureS = character(0))
  source <- list(topZ = pkg_entry(), compS = pkg_entry(compiled = TRUE), pureS = pkg_entry())
  calls <- run_bundled_install_code(bundled_install_code("topZ", closure), source,
                                    list(topZ = pkg_entry()))
  expect_equal(grep("^(options|libPaths) ", calls, value = TRUE, invert = TRUE),
               c("binary topZ", "both compS", "source pureS"))
})

# A repository in a temporary folder whose package pureP, without compiled
# code, has a ready-made build of 1.0 for this R and a source of 1.1. Returns
# its file:// address.
local_newer_source_repo <- function(env = parent.frame()) {
  dir <- withr::local_tempdir(.local_envir = env)
  make <- function(version) {
    pkg <- file.path(dir, paste0("build-", version), "pureP")
    dir.create(file.path(pkg, "R"), recursive = TRUE)
    writeLines(c("Package: pureP", paste("Version:", version), "Title: A Test Package",
                 "Description: A package for tests.", "Author: Test",
                 "Maintainer: Test <test@example.org>", "License: MIT", "NeedsCompilation: no"),
               file.path(pkg, "DESCRIPTION"))
    writeLines("export(pureP)", file.path(pkg, "NAMESPACE"))
    writeLines(sprintf("pureP <- function() \"%s\"", version), file.path(pkg, "R", "pureP.R"))
    pkg
  }
  src <- file.path(dir, "repo", "src", "contrib")
  bin <- file.path(dir, "repo", substring(utils::contrib.url("", "binary"), 2))
  dir.create(src, recursive = TRUE)
  dir.create(bin, recursive = TRUE)
  withr::with_dir(dirname(make("1.1")), utils::tar(
    file.path(src, "pureP_1.1.tar.gz"), "pureP", compression = "gzip", tar = "internal"
  ))
  tools::write_PACKAGES(src, type = "source")
  lib <- file.path(dir, "build-lib")
  dir.create(lib)
  utils::install.packages(make("1.0"), lib = lib, repos = NULL, type = "source", quiet = TRUE)
  withr::with_dir(lib, {
    if (startsWith(.Platform$pkgType, "mac.binary")) {
      utils::tar(file.path(bin, "pureP_1.0.tgz"), "pureP", compression = "gzip", tar = "internal")
      tools::write_PACKAGES(bin, type = "mac.binary")
    } else {
      made <- suppressWarnings(utils::zip(file.path(bin, "pureP_1.0.zip"), "pureP"))
      skip_if(made != 0, "cannot make a ready-made build here")
      tools::write_PACKAGES(bin, type = "win.binary")
    }
  })
  path <- normalizePath(file.path(dir, "repo"), winslash = "/")
  paste0("file://", if (startsWith(path, "/")) "" else "/", path)
}

test_that("the bundled install code installs the newer source of a package without compiled code in a real R", {
  skip_on_cran()
  skip_if(.Platform$pkgType == "source", "this R installs only from source")
  repo <- local_newer_source_repo()
  lib <- withr::local_tempdir()
  code_file <- withr::local_tempfile(fileext = ".R")
  writeLines(bundled_r_install_code("pureP", repo, lib), code_file)

  result <- processx::run(file.path(R.home("bin"), "Rscript"), code_file,
                          env = local_r_env(lib), error_on_status = FALSE)

  output <- paste(result$stderr, result$stdout)
  expect_equal(result$status, 0, info = output)
  expect_equal(unname(read.dcf(file.path(lib, "pureP", "DESCRIPTION"), "Version")[1, 1]), "1.1",
               info = output)
})

test_that("embed_r_runtime keeps an R that installs ready-made builds from compiling, and leaves one that builds from source as it is", {
  skip_if_not_installed("mockery")
  closure <- list(topS = "readyB", readyB = character(0))
  source <- lapply(closure, function(x) pkg_entry())
  code <- bundled_install_code("topS", closure)

  ready_made <- run_bundled_install_code(code, source, list(readyB = pkg_entry()))
  expect_true("options install.packages.compile.from.source" %in% ready_made)
  from_source <- run_bundled_install_code(code, source, list(), pkg_type = "source")
  expect_false(any(grepl("compile.from.source", from_source, fixed = TRUE)))
  # Both still pass on the download settings first, and set the bundled
  # library before any install.
  for (calls in list(ready_made, from_source)) {
    expect_match(calls[[1]], "^options timeout")
    lib_at <- grep("^libPaths ", calls)
    installs_at <- grep("^(binary|source|both|default) ", calls)
    expect_length(lib_at, 1)
    expect_match(calls[[lib_at]], "runtime/R/library$")
    expect_gt(length(installs_at), 0)
    expect_lt(lib_at, min(installs_at))
  }
})

test_that("embed_r_runtime gives the portable R its install code in a file, removed afterwards", {
  skip_if_not_installed("mockery")
  # R's front end on macOS and Linux passes code given with -e through echo,
  # which turns each pair of backslashes into one.
  out <- withr::local_tempdir()
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "install_r_portable", function(...) fs::path(out, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "bin"), recurse = TRUE)
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(...) fs::path(out, "runtime", "R", "bin", "Rscript"))
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies", function(...) list())
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ...) {
    run_rec(args = args, exists = file.exists(args[[length(args)]]))
    fs::dir_create(fs::path(out, "runtime", "R", "library", "shiny"), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out, packages = "shiny", repos = "file:///C:\\repo\\",
    version = "4.6.1", platform = "mac", arch = "arm64", verbose = FALSE
  )
  seen <- mockery::mock_args(run_rec)[[1]]
  expect_length(seen$args, 1)
  expect_true(seen$exists)
  expect_false(file.exists(seen$args[[1]]))
})

test_that("embed_r_runtime gives R repository addresses that hold backslashes intact", {
  skip_if_not_installed("mockery")
  repos <- c("file:///C:\\repo\\", "https://example.org/it's")
  r_code <- bundled_install_code("shiny", list(shiny = character(0)), repos = repos)
  tokens <- utils::getParseData(parse(text = r_code, keep.source = TRUE))
  strings <- vapply(tokens$text[tokens$token == "STR_CONST"],
                    function(x) eval(parse(text = x)[[1]]), character(1), USE.NAMES = FALSE)
  expect_true(all(repos %in% strings))
})

# --- Python runtime embedding ---

test_that("embed_python_runtime targets bundled site-packages and embeds unconditionally", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()

  install_rec <- mockery::mock()
  mockery::stub(embed_python_runtime, "install_python_standalone", function(version, platform, arch, verbose) {
    install_rec()
    fs::path(out, "cached-py")
  })
  copy_rec <- mockery::mock()
  mockery::stub(embed_python_runtime, "copy_dir_contents", function(src, dst) {
    copy_rec(dst = dst)
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  mockery::stub(embed_python_runtime, "python_executable",
                function(version, platform, arch) fs::path(out, "cached-py", "bin", "python3"))

  run_rec <- mockery::mock()
  mockery::stub(embed_python_runtime, "processx::run", function(command, args, ...) {
    run_rec(args = args)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_python_runtime(
    output_dir = out,
    packages = c("shiny", "pandas"),
    index_urls = "https://pypi.org/simple",
    version = "3.14.6",
    platform = "mac",
    arch = "arm64",
    verbose = FALSE
  )

  mockery::expect_called(install_rec, 1)
  expect_equal(mockery::mock_args(copy_rec)[[1]]$dst, fs::path(out, "runtime", "Python"))

  pip_args <- mockery::mock_args(run_rec)[[1]]$args
  target_idx <- which(pip_args == "--target")
  expect_length(target_idx, 1)
  expect_equal(
    pip_args[[target_idx + 1]],
    as.character(fs::path(out, "runtime", "Python", "lib", "python", "site-packages"))
  )
  expect_true(all(c("shiny", "pandas") %in% pip_args))
})

test_that("embed_python_runtime warns (does not abort) when pip fails", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  mockery::stub(embed_python_runtime, "install_python_standalone", function(...) fs::path(out, "cached-py"))
  mockery::stub(embed_python_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE); invisible(dst)
  })
  mockery::stub(embed_python_runtime, "python_executable",
                function(...) fs::path(out, "cached-py", "bin", "python3"))
  mockery::stub(embed_python_runtime, "processx::run",
                function(...) list(status = 1, stdout = "", stderr = "boom"))

  expect_warning(
    embed_python_runtime(
      output_dir = out, packages = "shiny", index_urls = "https://pypi.org/simple",
      version = "3.14.6", platform = "mac", arch = "arm64", verbose = FALSE
    ),
    "Failed to install some Python packages"
  )
})

test_that("embed_python_runtime embeds the interpreter even when packages is empty", {
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  install_rec <- mockery::mock(fs::path(out, "cached-py"))
  mockery::stub(embed_python_runtime, "install_python_standalone", install_rec)
  copy_rec <- mockery::mock()
  mockery::stub(embed_python_runtime, "copy_dir_contents", function(src, dst) {
    copy_rec(); fs::dir_create(dst, recurse = TRUE); invisible(dst)
  })
  mockery::stub(embed_python_runtime, "python_executable",
                function(...) fs::path(out, "cached-py", "bin", "python3"))
  run_rec <- mockery::mock(list(status = 0, stdout = "", stderr = ""))
  mockery::stub(embed_python_runtime, "processx::run", run_rec)

  embed_python_runtime(
    output_dir = out, packages = character(0), index_urls = "https://pypi.org/simple",
    version = "3.14.6", platform = "mac", arch = "arm64", verbose = FALSE
  )

  mockery::expect_called(install_rec, 1)
  mockery::expect_called(copy_rec, 1)
  mockery::expect_called(run_rec, 0)   # pip install NOT invoked
})

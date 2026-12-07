test_that("embed_r_runtime keeps the bundled library on the library path of R's install processes", {
  local_no_electron_lookup()
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  withr::local_envvar(R_LIBS_SITE = "/elsewhere/site")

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
  mockery::stub(embed_r_runtime, "detect_current_platform", function() "mac")
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ..., env = NULL) {
    run_rec(env = env)
    fs::dir_create(fs::path(out, "runtime", "R", "library", "shiny"), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out, packages = "shiny", repos = "https://cloud.r-project.org",
    version = "4.6.1", platform = "mac", arch = "arm64", verbose = FALSE
  )
  env <- mockery::mock_args(run_rec)[[1]]$env

  lib <- normalizePath(file.path(out, "runtime", "R", "library"))
  expect_equal(normalizePath(env[["R_LIBS_SITE"]]), lib)
  expect_equal(sum(names(env) == "R_LIBS_SITE"), 1)
})

test_that("embed_r_runtime installs packages from an empty directory without the caller's R startup files", {
  local_no_electron_lookup()
  skip_if_not_installed("mockery")
  out <- withr::local_tempdir()
  # The caller works inside a project, as when export() runs in an renv project.
  project <- withr::local_tempdir()
  writeLines("source('renv/activate.R')", file.path(project, ".Rprofile"))
  withr::local_dir(project)
  withr::local_envvar(
    R_ENVIRON = "/elsewhere/Renviron.site", R_PROFILE = "/elsewhere/Rprofile.site",
    R_ENVIRON_USER = "/home/me/.Renviron", R_PROFILE_USER = "/home/me/.Rprofile",
    SHINYELECTRON_TEST_VAR = "kept"
  )
  # Download settings a developer's profile may set: a longer time limit for
  # large Bioconductor data packages, and the download method and its extra
  # arguments for a proxy.
  withr::local_options(
    timeout = 900, download.file.method = "curl",
    download.file.extra = "--proxy 'http://proxy.example:3128' -H \"X-It: a\\b\""
  )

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
  mockery::stub(embed_r_runtime, "detect_current_platform", function() "mac")
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ..., wd = NULL, env = NULL) {
    # The working directory is inspected now, while it still exists.
    profile <- env[["R_PROFILE_USER"]]
    run_rec(
      wd = wd, env = env, wd_exists = !is.null(wd) && dir.exists(wd),
      wd_files = if (!is.null(wd)) list.files(wd, all.files = TRUE, no.. = TRUE),
      wd_is_project = !is.null(wd) && identical(normalizePath(wd), normalizePath(project)),
      profile = if (file.exists(profile)) readLines(profile),
      code = install_code_from(args)
    )
    fs::dir_create(fs::path(out, "runtime", "R", "library", "shiny"), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = out, packages = "shiny", repos = "https://cloud.r-project.org",
    version = "4.6.1", platform = "mac", arch = "arm64", verbose = FALSE
  )
  run_calls <- mockery::mock_args(run_rec)
  seen <- run_calls[[length(run_calls)]]

  # An empty directory of its own, removed afterwards.
  expect_true(seen$wd_exists)
  expect_length(seen$wd_files, 0)
  expect_false(seen$wd_is_project)
  expect_false(dir.exists(seen$wd))
  # Site file overrides are dropped, and the developer's own environ file and
  # profile are not read: a user R_LIBS_SITE would replace the bundled
  # library. The profile R reads instead only puts the bundled library first.
  # The rest of the environment is kept.
  expect_false(any(c("R_ENVIRON", "R_PROFILE") %in% names(seen$env)))
  expect_false(file.exists(seen$env[["R_ENVIRON_USER"]]))
  expect_false(any(grepl("/home/me", seen$profile, fixed = TRUE)))
  lib <- as.character(fs::path_abs(fs::path(out, "runtime", "R", "library")))
  expect_equal(seen$profile, sprintf(".libPaths(c(%s, .libPaths()))", encodeString(lib, quote = "'")))
  expect_equal(seen$env[["SHINYELECTRON_TEST_VAR"]], "kept")
  # The calling R's download settings, which its profile may have set, still
  # apply.
  first <- parse(text = seen$code)[[1]]
  expect_identical(first[[1]], as.name("options"))
  expect_equal(lapply(as.list(first)[-1], eval), list(
    timeout = 900, download.file.method = "curl",
    download.file.extra = "--proxy 'http://proxy.example:3128' -H \"X-It: a\\b\""
  ))
})

test_that("embed_r_runtime installs into the bundled library when the output folder is a relative path", {
  local_no_electron_lookup()
  skip_if_not_installed("mockery")
  # The caller names the output folder relative to its project, as in
  # export("app", "build").
  project <- withr::local_tempdir()
  withr::local_dir(project)

  mockery::stub(embed_r_runtime, "install_r_portable", function(...) fs::path(project, "cached-r"))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(fs::path(dst, "bin"), recurse = TRUE)
    writeLines("#!/bin/sh", fs::path(dst, "bin", "Rscript"))
    invisible(dst)
  })
  mockery::stub(embed_r_runtime, "r_executable",
                function(...) fs::path(project, "build", "runtime", "R", "bin", "Rscript"))
  mockery::stub(embed_r_runtime, "utils::available.packages",
                function(repos) matrix(nrow = 0, ncol = 0))
  mockery::stub(embed_r_runtime, "tools::package_dependencies", function(...) list())
  mockery::stub(embed_r_runtime, "detect_current_platform", function() "mac")
  run_rec <- mockery::mock()
  mockery::stub(embed_r_runtime, "processx::run", function(command, args, ..., wd = NULL, env = NULL) {
    code <- install_code_from(args)
    lib <- regmatches(code, regexec("lib = '([^']+)'", code))[[1]][2]
    lib_paths <- regmatches(code, regexec("\\.libPaths\\('([^']+)'\\)", code))[[1]][2]
    # The install runs in `wd`, so that is where the library has to be found from.
    run_rec(lib = lib, lib_paths = lib_paths,
            found_from_wd = withr::with_dir(wd, dir.exists(lib)))
    fs::dir_create(fs::path(project, "build", "runtime", "R", "library", "shiny"), recurse = TRUE)
    list(status = 0, stdout = "", stderr = "")
  })

  embed_r_runtime(
    output_dir = "build", packages = "shiny", repos = "https://cloud.r-project.org",
    version = "4.6.1", platform = "mac", arch = "arm64", verbose = FALSE
  )
  run_calls <- mockery::mock_args(run_rec)
  seen <- run_calls[[length(run_calls)]]

  expect_true(seen$found_from_wd)
  expect_equal(seen$lib_paths, seen$lib)
  expect_equal(
    normalizePath(seen$lib),
    normalizePath(file.path(project, "build", "runtime", "R", "library"))
  )
})

# Build a package with compiled code with the R running the tests and publish
# the binary in a local repository that the portable R `rscript` installs
# binaries from. Like a CRAN binary, it links the R framework by absolute path.
local_framework_binary_repo <- function(work, rscript) {
  src <- file.path(work, "tinycpkg")
  dir.create(file.path(src, "R"), recursive = TRUE)
  dir.create(file.path(src, "src"))
  writeLines(c(
    "Package: tinycpkg", "Version: 0.1.0", "Title: Test Package",
    "Description: A package used in tests.", "Author: Test Author",
    "Maintainer: Test Author <test@example.com>", "License: GPL-3"
  ), file.path(src, "DESCRIPTION"))
  writeLines(c("useDynLib(tinycpkg, .registration = TRUE)", "export(answer)"),
             file.path(src, "NAMESPACE"))
  writeLines("answer <- function() .Call(answer_c)", file.path(src, "R", "answer.R"))
  writeLines(c(
    "#include <R.h>",
    "#include <Rinternals.h>",
    "#include <R_ext/Rdynload.h>",
    "SEXP answer_c(void) { return Rf_ScalarInteger(42); }",
    "static const R_CallMethodDef entries[] = {{\"answer_c\", (DL_FUNC) &answer_c, 0}, {NULL, NULL, 0}};",
    "void R_init_tinycpkg(DllInfo *dll) {",
    "  R_registerRoutines(dll, NULL, entries, NULL, NULL);",
    "  R_useDynamicSymbols(dll, FALSE);",
    "}"
  ), file.path(src, "src", "answer.c"))

  build <- file.path(work, "build")
  host_lib <- file.path(work, "host-lib")
  dir.create(build)
  dir.create(host_lib)
  built <- processx::run(
    file.path(R.home("bin"), "R"), c("CMD", "INSTALL", "--build", "-l", host_lib, src),
    wd = build, error_on_status = FALSE
  )
  binary <- list.files(build, pattern = "\\.tgz$", full.names = TRUE)
  skip_if(built$status != 0 || length(binary) != 1,
          "Could not build a binary package with the R running the tests")
  links <- tryCatch(
    system2("otool", c("-L", file.path(host_lib, "tinycpkg", "libs", "tinycpkg.so")),
            stdout = TRUE),
    error = function(e) character(0)
  )
  skip_if_not(any(grepl("/Library/Frameworks/R.framework", links, fixed = TRUE)),
              "The R running the tests does not link the R framework")

  repo <- file.path(work, "repo")
  contrib <- processx::run(rscript, c(
    "--vanilla", "-e", sprintf("cat(contrib.url('file://%s', type = 'binary'))", repo)
  ))$stdout
  binary_dir <- sub("^file://", "", contrib)
  dir.create(binary_dir, recursive = TRUE)
  file.copy(binary, binary_dir)
  tools::write_PACKAGES(binary_dir, type = "mac.binary")
  # The calling R resolves dependencies from the source index.
  source_dir <- file.path(repo, "src", "contrib")
  dir.create(source_dir, recursive = TRUE)
  file.copy(list.files(binary_dir, pattern = "^PACKAGES", full.names = TRUE), source_dir)
  repo
}

test_that("embed_r_runtime installs with the portable R's own startup files", {
  skip_on_cran()
  skip_if_not_installed("mockery")
  skip_if_not(identical(detect_current_platform(), "mac"),
              "The portable R's shared-library fix-up is macOS only")
  arch <- detect_current_arch()
  portable <- cached_portable_r("mac", arch)
  skip_if(is.null(portable), "The portable R is not cached")
  version <- portable$version
  rscript <- portable$rscript

  work <- withr::local_tempdir()
  repo <- local_framework_binary_repo(work, rscript)
  marks <- file.path(work, "marks")
  dir.create(marks)
  # A project profile in the working directory, as renv's autoloader is.
  project <- file.path(work, "project")
  dir.create(project)
  writeLines(sprintf("writeLines('ran', '%s')", file.path(marks, "project-profile")),
             file.path(project, ".Rprofile"))
  # A site profile chosen for the calling R, which skips the portable R's own
  # Rprofile.site and its fix-up.
  site_profile <- file.path(work, "site.Rprofile")
  writeLines(sprintf("writeLines('ran', '%s')", file.path(marks, "site-profile")),
             site_profile)
  withr::local_dir(project)
  withr::local_envvar(R_PROFILE = site_profile)
  mockery::stub(embed_r_runtime, "install_r_portable",
                function(...) r_install_path(version, "mac", arch))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  out <- file.path(work, "out")
  dir.create(out)

  embed_r_runtime(
    output_dir = out, packages = "tinycpkg", repos = paste0("file://", repo),
    version = version, platform = "mac", arch = arch, verbose = FALSE
  )

  expect_length(list.files(marks), 0)
  lib <- file.path(out, "runtime", "R", "library")
  links <- system2("otool", c("-L", file.path(lib, "tinycpkg", "libs", "tinycpkg.so")),
                   stdout = TRUE)
  expect_false(any(grepl("/Library/Frameworks/R.framework", links, fixed = TRUE)))
  loaded <- processx::run(
    rscript, c("--vanilla", "-e", "cat(tinycpkg::answer())"),
    env = c("current", R_LIBS = lib), wd = work, error_on_status = FALSE
  )
  expect_equal(loaded$stdout, "42")
})

# A repository with source packages only: depA, and needsA, which depends on
# depA and on base packages, as airway depends on SummarizedExperiment. Neither
# has compiled code. Its binary index for the portable R `rscript` is empty, so
# type = "both" installs both from source.
local_source_only_repo <- function(work, rscript) {
  src <- file.path(work, "src")
  repo <- file.path(work, "repo")
  contrib <- file.path(repo, "src", "contrib")
  dir.create(contrib, recursive = TRUE)
  make <- function(name, depends) {
    dir.create(file.path(src, name, "R"), recursive = TRUE)
    writeLines(c(
      paste("Package:", name), "Version: 0.1.0", "Title: Test Package",
      "Description: A package used in tests.", "Author: Test Author",
      "Maintainer: Test Author <test@example.com>", "License: GPL-3",
      "NeedsCompilation: no",
      if (length(depends)) {
        c(paste("Depends:", depends), paste0("Imports: ", depends, ", methods, utils"))
      }
    ), file.path(src, name, "DESCRIPTION"))
    writeLines(c(
      paste0("export(", name, "_name)"),
      if (length(depends)) paste0("importFrom(", depends, ", ", depends, "_name)")
    ), file.path(src, name, "NAMESPACE"))
    writeLines(sprintf("%s_name <- function() '%s'", name, name),
               file.path(src, name, "R", "name.R"))
    withr::with_dir(src, utils::tar(
      file.path(contrib, paste0(name, "_0.1.0.tar.gz")), name,
      compression = "gzip", tar = "internal"
    ))
  }
  make("depA", character(0))
  make("needsA", "depA")
  tools::write_PACKAGES(contrib, type = "source")

  binary <- processx::run(rscript, c(
    "--vanilla", "-e", sprintf("cat(contrib.url('file://%s', type = 'binary'))", repo)
  ))$stdout
  binary_dir <- sub("^file://", "", binary)
  dir.create(binary_dir, recursive = TRUE)
  file.create(file.path(binary_dir, "PACKAGES"))
  repo
}

test_that("embed_r_runtime installs a source package whose dependencies are in the bundled library", {
  skip_on_cran()
  skip_if_not_installed("mockery")
  skip_if_not(identical(detect_current_platform(), "mac"),
              "Checked with the macOS portable R")
  arch <- detect_current_arch()
  portable <- cached_portable_r("mac", arch)
  skip_if(is.null(portable), "The portable R is not cached")
  version <- portable$version

  work <- withr::local_tempdir()
  repo <- local_source_only_repo(work, portable$rscript)
  mockery::stub(embed_r_runtime, "install_r_portable",
                function(...) r_install_path(version, "mac", arch))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  out <- file.path(work, "out")
  dir.create(out)

  # needsA's load test after its source install finds depA in the bundled
  # library, and its base dependencies count as installed.
  expect_no_error(embed_r_runtime(
    output_dir = out, packages = "needsA", repos = paste0("file://", repo),
    version = version, platform = "mac", arch = arch, verbose = FALSE
  ))

  lib <- file.path(out, "runtime", "R", "library")
  expect_setequal(list.dirs(lib, recursive = FALSE, full.names = FALSE),
                  c("depA", "needsA"))
})

test_that("embed_r_runtime installs a source package that loads a ready-made build installed with it", {
  skip_on_cran()
  skip_if_not_installed("mockery")
  skip_if_not(identical(detect_current_platform(), "mac"),
              "The portable R's shared-library fix-up is macOS only")
  arch <- detect_current_arch()
  portable <- cached_portable_r("mac", arch)
  skip_if(is.null(portable), "The portable R is not cached")
  version <- portable$version

  work <- withr::local_tempdir()
  # tinycpkg is a ready-made build that links the R framework by absolute
  # path, as CRAN's do; needsC has source only and imports it, as airway's
  # dependencies are ready-made builds.
  repo <- local_framework_binary_repo(work, portable$rscript)
  src <- file.path(work, "needsC")
  dir.create(file.path(src, "R"), recursive = TRUE)
  writeLines(c(
    "Package: needsC", "Version: 0.1.0", "Title: Test Package",
    "Description: A package used in tests.", "Author: Test Author",
    "Maintainer: Test Author <test@example.com>", "License: GPL-3",
    "NeedsCompilation: no", "Imports: tinycpkg"
  ), file.path(src, "DESCRIPTION"))
  writeLines(c("importFrom(tinycpkg, answer)", "export(twice)"),
             file.path(src, "NAMESPACE"))
  writeLines("twice <- function() 2L * answer()", file.path(src, "R", "twice.R"))
  # Whether an unfixed build loads depends on the machine (it crashed in
  # airway's load test on a Mac with R installed), so needsC fails to load,
  # and so fails its load test, while tinycpkg still links the R framework.
  writeLines(c(
    ".onLoad <- function(libname, pkgname) {",
    "  so <- getLoadedDLLs()[['tinycpkg']][['path']]",
    "  links <- system2('otool', c('-L', shQuote(so)), stdout = TRUE)",
    "  if (any(grepl('/Library/Frameworks/R.framework', links, fixed = TRUE))) {",
    "    stop('tinycpkg still links the R framework')",
    "  }",
    "}"
  ), file.path(src, "R", "zzz.R"))
  contrib <- file.path(repo, "src", "contrib")
  withr::with_dir(work, utils::tar(
    file.path(contrib, "needsC_0.1.0.tar.gz"), "needsC",
    compression = "gzip", tar = "internal"
  ))
  # install.packages(type = "both") looks for every package in the source
  # index, so it keeps tinycpkg's entry next to needsC's.
  tiny <- readLines(file.path(contrib, "PACKAGES"))
  unlink(file.path(contrib, c("PACKAGES.gz", "PACKAGES.rds")))
  writeLines(c(tiny, "", "Package: needsC", "Version: 0.1.0", "Imports: tinycpkg",
               "NeedsCompilation: no"),
             file.path(contrib, "PACKAGES"))

  mockery::stub(embed_r_runtime, "install_r_portable",
                function(...) r_install_path(version, "mac", arch))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  out <- file.path(work, "out")
  dir.create(out)

  # needsC's load test loads tinycpkg, which works once the portable R has
  # fixed tinycpkg's reference to R's shared library.
  expect_no_error(embed_r_runtime(
    output_dir = out, packages = "needsC", repos = paste0("file://", repo),
    version = version, platform = "mac", arch = arch, verbose = FALSE
  ))

  lib <- file.path(out, "runtime", "R", "library")
  loaded <- processx::run(
    portable$rscript, c("--vanilla", "-e", "cat(needsC::twice())"),
    env = c("current", R_LIBS = lib), wd = work, error_on_status = FALSE
  )
  expect_equal(loaded$stdout, "84")
})

test_that("embed_r_runtime ignores a user environ file that names another site library", {
  skip_on_cran()
  skip_if_not_installed("mockery")
  skip_if_not(identical(detect_current_platform(), "mac"),
              "Checked with the macOS portable R")
  arch <- detect_current_arch()
  portable <- cached_portable_r("mac", arch)
  skip_if(is.null(portable), "The portable R is not cached")
  version <- portable$version

  work <- withr::local_tempdir()
  repo <- local_source_only_repo(work, portable$rscript)
  # The developer's ~/.Renviron names a site library of its own, which would
  # replace the bundled library in the processes that load-test needsA.
  elsewhere <- file.path(work, "elsewhere")
  dir.create(elsewhere)
  writeLines(paste0("R_LIBS_SITE=", elsewhere), file.path(work, "user.Renviron"))
  withr::local_envvar(R_ENVIRON_USER = file.path(work, "user.Renviron"))
  mockery::stub(embed_r_runtime, "install_r_portable",
                function(...) r_install_path(version, "mac", arch))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  out <- file.path(work, "out")
  dir.create(out)

  expect_no_error(embed_r_runtime(
    output_dir = out, packages = "needsA", repos = paste0("file://", repo),
    version = version, platform = "mac", arch = arch, verbose = FALSE
  ))
  lib <- file.path(out, "runtime", "R", "library")
  expect_setequal(list.dirs(lib, recursive = FALSE, full.names = FALSE),
                  c("depA", "needsA"))
})

test_that("embed_r_runtime load-tests a source package with the bundled copy of a package R comes with", {
  skip_on_cran()
  skip_if_not_installed("mockery")
  skip_if_not(identical(detect_current_platform(), "mac"),
              "Checked with the macOS portable R")
  arch <- detect_current_arch()
  portable <- cached_portable_r("mac", arch)
  skip_if(is.null(portable), "The portable R is not cached")
  version <- portable$version

  # The repository has a codetools newer than the portable R's own, as CRAN
  # can have a newer Matrix, and needsNew, which needs that version. Both
  # are source only and install into the bundled library, never into R's own.
  work <- withr::local_tempdir()
  src <- file.path(work, "src")
  repo <- file.path(work, "repo")
  contrib <- file.path(repo, "src", "contrib")
  dir.create(contrib, recursive = TRUE)
  make <- function(name, version, imports = NULL) {
    dir.create(file.path(src, name, "R"), recursive = TRUE)
    writeLines(c(
      paste("Package:", name), paste("Version:", version), "Title: Test Package",
      "Description: A package used in tests.", "Author: Test Author",
      "Maintainer: Test Author <test@example.com>", "License: GPL-3",
      "NeedsCompilation: no", if (!is.null(imports)) paste("Imports:", imports)
    ), file.path(src, name, "DESCRIPTION"))
    writeLines(c(
      paste0("export(", name, "_name)"),
      if (!is.null(imports)) "importFrom(codetools, codetools_name)"
    ), file.path(src, name, "NAMESPACE"))
    writeLines(sprintf("%s_name <- function() '%s'", name, name),
               file.path(src, name, "R", "name.R"))
    withr::with_dir(src, utils::tar(
      file.path(contrib, sprintf("%s_%s.tar.gz", name, version)), name,
      compression = "gzip", tar = "internal"
    ))
  }
  make("codetools", "99.0")
  make("needsNew", "0.1.0", "codetools (>= 99.0)")
  tools::write_PACKAGES(contrib, type = "source")
  binary <- processx::run(portable$rscript, c(
    "--vanilla", "-e", sprintf("cat(contrib.url('file://%s', type = 'binary'))", repo)
  ))$stdout
  binary_dir <- sub("^file://", "", binary)
  dir.create(binary_dir, recursive = TRUE)
  file.create(file.path(binary_dir, "PACKAGES"))

  own <- file.path(dirname(dirname(portable$rscript)), "library", "codetools")
  skip_if_not(dir.exists(own), "The portable R has no codetools of its own")
  own_before <- read.dcf(file.path(own, "DESCRIPTION"), fields = "Version")[1, 1]

  mockery::stub(embed_r_runtime, "install_r_portable",
                function(...) r_install_path(version, "mac", arch))
  mockery::stub(embed_r_runtime, "copy_dir_contents", function(src, dst) {
    fs::dir_create(dst, recurse = TRUE)
    invisible(dst)
  })
  out <- file.path(work, "out")
  dir.create(out)

  # needsNew's load test must load the bundled codetools 99.0, which the app
  # will load, not the portable R's own older one.
  expect_no_error(embed_r_runtime(
    output_dir = out, packages = "needsNew", repos = paste0("file://", repo),
    version = version, platform = "mac", arch = arch, verbose = FALSE
  ))
  lib <- file.path(out, "runtime", "R", "library")
  expect_setequal(list.dirs(lib, recursive = FALSE, full.names = FALSE),
                  c("codetools", "needsNew"))
  expect_equal(read.dcf(file.path(own, "DESCRIPTION"), fields = "Version")[1, 1], own_before)
})

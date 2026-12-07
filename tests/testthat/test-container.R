test_that("detect_container_engine finds docker", {
  mockery::stub(detect_container_engine, "Sys.which", function(cmd) {
    if (cmd == "docker") "/usr/bin/docker" else ""
  })
  expect_equal(detect_container_engine(), "docker")
})

test_that("detect_container_engine finds podman when docker absent", {
  mockery::stub(detect_container_engine, "Sys.which", function(cmd) {
    if (cmd == "podman") "/usr/bin/podman" else ""
  })
  expect_equal(detect_container_engine(), "podman")
})

test_that("detect_container_engine respects config preference", {
  mockery::stub(detect_container_engine, "Sys.which", function(cmd) {
    if (cmd == "podman") "/usr/bin/podman"
    else if (cmd == "docker") "/usr/bin/docker"
    else ""
  })
  expect_equal(detect_container_engine("podman"), "podman")
})

test_that("detect_container_engine returns NULL when none found", {
  mockery::stub(detect_container_engine, "Sys.which", function(cmd) "")
  expect_null(detect_container_engine())
})

test_that("generate_container_config returns container backend settings", {
  result <- generate_container_config(
    config = list(container = list(
      engine = "podman",
      image = "myregistry/myimage",
      tag = "v2",
      pull_on_start = FALSE,
      volumes = list("/host" = "/data"),
      env = list(KEY = "value")
    ))
  )
  expect_type(result, "list")
  expect_equal(result$container_engine, "podman")
  expect_equal(result$container_image, "myregistry/myimage")
  expect_equal(result$container_tag, "v2")
  expect_false(result$pull_on_start)
  expect_equal(result$container_volumes, list("/host" = "/data"))
})

test_that("generate_container_config falls back to defaults", {
  # Without app_type the tag defaults to "latest" (no runtime to resolve)
  result_no_type <- generate_container_config(config = list())
  expect_equal(result_no_type$container_engine, "docker")
  expect_null(result_no_type$container_image)
  expect_true(result_no_type$pull_on_start)
  expect_equal(result_no_type$container_tag, "latest")

  # With app_type the default (NULL) tag resolves to the newest R
  local_mocked_bindings(r_portable_latest_version = function(platform = NULL) "4.6.3")
  result_with_type <- generate_container_config(config = list(), app_type = "r-shiny")
  expect_equal(result_with_type$container_tag, "4.6.3")
})

test_that("validate_container_available errors when no engine found", {
  mockery::stub(validate_container_available, "detect_container_engine", function(...) NULL)
  expect_error(validate_container_available(), "Docker.*Podman")
})

test_that("validate_config warns on invalid container.engine and resets to NULL", {
  cfg <- list(container = list(engine = "nope"))
  result <- expect_warning(
    validate_config(cfg),
    "engine"
  )
  expect_null(result$container$engine)
})

test_that("validate_config passes valid container engines unchanged", {
  for (eng in c("docker", "podman")) {
    cfg <- list(container = list(engine = eng))
    result <- cfg
    expect_no_warning(result <- validate_config(cfg))
    expect_equal(result$container$engine, eng)
  }
})

test_that("validate_config is unaffected when container section is absent", {
  cfg <- list(build = list(type = "r-shiny"))
  expect_no_warning(result <- validate_config(cfg))
  expect_null(result$container)
})

test_that("copy_and_bake_dockerfiles bakes R_VERSION into r-shiny Dockerfile", {
  out <- withr::local_tempdir()
  copy_and_bake_dockerfiles(out, "r-shiny",
    config = list(dependencies = list(r = list(version = "4.5.1"))),
    verbose = FALSE)
  df_content <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("^ARG R_VERSION=4\\.5\\.1$", df_content)))
})

test_that("copy_and_bake_dockerfiles bakes PY_VERSION (major.minor) into py-shiny Dockerfile", {
  out <- withr::local_tempdir()
  copy_and_bake_dockerfiles(out, "py-shiny",
    config = list(dependencies = list(python = list(version = "3.13.2"))),
    verbose = FALSE)
  df_content <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("^ARG PY_VERSION=3\\.13$", df_content)))
})

test_that("generate_container_config uses runtime version as container_tag when no BYO image", {
  result <- generate_container_config(
    config = list(
      container = list(),
      dependencies = list(r = list(version = "4.5.1"))
    ),
    app_type = "r-shiny"
  )
  expect_equal(result$container_tag, "4.5.1")
})

test_that("generate_container_config does not override tag when BYO image is set", {
  result <- generate_container_config(
    config = list(
      container = list(image = "myregistry/myimage"),
      dependencies = list(r = list(version = "4.5.1"))
    ),
    app_type = "r-shiny"
  )
  expect_equal(result$container_tag, "latest")
})

# Regression tests: verify that a merged default config (where container$tag is
# NULL) routes through the runtime version resolver, not back to "latest".
test_that("container image tag encodes the resolved runtime version for a merged config", {
  cfg <- default_config()
  cfg$dependencies$r$version <- "4.5.1"
  cc <- generate_container_config(cfg, "r-shiny")
  expect_equal(cc$container_tag, "4.5.1")
})

test_that("a default merged config tags with the newest R, not 'latest'", {
  local_mocked_bindings(r_portable_latest_version = function(platform = NULL) "4.6.3")
  cfg <- default_config()
  cc <- generate_container_config(cfg, "r-shiny")
  expect_equal(cc$container_tag, "4.6.3")
})

test_that("BYO container.image keeps the latest/explicit tag, not the runtime version", {
  cfg <- default_config()
  cfg$container$image <- "myrepo/myimg"
  expect_equal(generate_container_config(cfg, "r-shiny")$container_tag, "latest")
})

test_that("bake_dockerfile_dependencies bakes sysreqs + install.packages for R (no r-cran-*)", {
  out <- withr::local_tempdir()

  # Set up app dependencies manifest
  app_dir <- fs::path(out, "src", "app")
  fs::dir_create(app_dir, recurse = TRUE)
  jsonlite::write_json(
    list(language = "r", packages = list("shiny", "ggplot2")),
    fs::path(app_dir, "dependencies.json"),
    auto_unbox = TRUE
  )

  # Set up a minimal Dockerfile to bake into
  dockerfile_dir <- fs::path(out, "dockerfiles")
  fs::dir_create(dockerfile_dir)
  writeLines(
    c("FROM rocker/r-ver:4.6.0", "", "EXPOSE 3838"),
    fs::path(dockerfile_dir, "Dockerfile")
  )

  cfg <- list(dependencies = list(system_packages = c("libfoo-dev")))

  mockery::stub(
    bake_dockerfile_dependencies,
    "query_sysreqs",
    function(...) "libxml2-dev"
  )

  bake_dockerfile_dependencies(out, dockerfile_dir, config = cfg)

  df_content <- readLines(fs::path(dockerfile_dir, "Dockerfile"))

  # System-deps RUN line must appear with --force-confold and both packages
  expect_true(any(grepl("--force-confold", df_content)))
  expect_true(any(grepl("libxml2-dev", df_content)))
  expect_true(any(grepl("libfoo-dev", df_content)))

  # R package install line uses install.packages, not r-cran-*
  expect_true(any(grepl("install\\.packages", df_content)))
  expect_false(any(grepl("r-cran-", df_content)))
})

test_that("query_sysreqs parses the Posit sysreqs API response into apt packages", {
  skip_if_not_installed("mockery")
  fixture <- paste0(
    '{"requirements":[',
    '{"name":"fs","requirements":{"packages":["cmake","libuv1-dev"]}},',
    '{"name":"curl","requirements":{"packages":["libcurl4-openssl-dev","libssl-dev"]}}',
    ']}'
  )
  mockery::stub(query_sysreqs, "utils::download.file", function(url, destfile, ...) {
    writeLines(fixture, destfile)
    0L
  })
  res <- query_sysreqs(c("fs", "curl"))
  expect_setequal(res, c("cmake", "libuv1-dev", "libcurl4-openssl-dev", "libssl-dev"))
})

test_that("query_sysreqs returns character(0) when the lookup fails", {
  skip_if_not_installed("mockery")
  mockery::stub(query_sysreqs, "utils::download.file", function(...) stop("network down"))
  expect_equal(query_sysreqs("fs"), character(0))
})

test_that("rocker_ubuntu_release gives the Ubuntu release rocker/r-ver builds each R on", {
  expect_equal(rocker_ubuntu_release("4.1.3"), "20.04")
  expect_equal(rocker_ubuntu_release("4.2.1"), "20.04")
  expect_equal(rocker_ubuntu_release("4.2.2"), "22.04")
  expect_equal(rocker_ubuntu_release("4.4.1"), "22.04")
  expect_equal(rocker_ubuntu_release("4.4.2"), "24.04")
  expect_equal(rocker_ubuntu_release("4.6.1"), "24.04")
  expect_equal(rocker_ubuntu_release("4.6.2"), "26.04")
  expect_equal(rocker_ubuntu_release("4.7.0"), "26.04")
  # A tag with fewer parts names the newest R of that series.
  expect_equal(rocker_ubuntu_release("4.4"), "24.04")
  expect_equal(rocker_ubuntu_release("4.6"), "26.04")
  expect_equal(rocker_ubuntu_release("4"), "26.04")
  expect_equal(rocker_ubuntu_release("latest"), "26.04")
  expect_equal(rocker_ubuntu_release(NULL), "26.04")
})

test_that("a system-library lookup that cannot reach Package Manager does not ask again", {
  local_fake_bioc(soft = "rtracklayer", fields = c(rtracklayer = "Imports: XML"))
  asked <- mockery::mock()
  offline <- function(url, destfile, ...) {
    asked(url)
    warning("URL '", url, "': status was 'Couldn't resolve host name'")
    stop("cannot open URL '", url, "'")
  }
  mockery::stub(query_sysreqs, "utils::download.file", offline)

  sys <- suppressWarnings(query_sysreqs(c("shiny", "rtracklayer"), bioc_release = "3.24"))

  expect_equal(sys, character(0))
  urls <- vapply(mockery::mock_args(asked), `[[`, character(1), 1)
  expect_length(grep("/repos/cran/", urls, fixed = TRUE), 1)
})

test_that("query_sysreqs keeps the download warnings it reads to itself", {
  local_fake_bioc(soft = "rtracklayer", fields = c(rtracklayer = "Imports: XML"))
  for (status in c("HTTP status was '500 Internal Server Error'", "Couldn't resolve host name")) {
    asked <- mockery::mock()
    download <- function(url, destfile, ...) {
      asked(url)
      warning("URL '", url, "': status was '", status, "'")
      stop("cannot open URL '", url, "'")
    }
    mockery::stub(query_sysreqs, "utils::download.file", download)

    expect_no_warning(sys <- query_sysreqs(c("shiny", "rtracklayer"), bioc_release = "3.24"))

    expect_equal(sys, character(0))
    # The warnings are still read: CRAN is asked again after a rejection, but
    # not when Package Manager could not be reached.
    urls <- vapply(mockery::mock_args(asked), `[[`, character(1), 1)
    expect_length(grep("/repos/cran/", urls, fixed = TRUE), if (grepl("HTTP", status)) 2 else 1)
  }
})

# Stand in for Package Manager's system-requirements service. Like the real
# one, its CRAN and Bioconductor sources each answer only for their own
# packages and reject a whole query that names another, and the Bioconductor
# source needs a release. `cran` and `bioc` give each package's system
# libraries. Returns a download.file() for the service and a recorder of the
# addresses asked.
fake_sysreqs_service <- function(cran, bioc = list()) {
  asked <- mockery::mock()
  download <- function(url, destfile, ...) {
    asked(url)
    pkgs <- regmatches(url, gregexpr("(?<=pkgname=)[^&]+", url, perl = TRUE))[[1]]
    known <- cran
    if (grepl("/repos/bioconductor/", url, fixed = TRUE)) {
      if (!grepl("bioc_version=3.24", url, fixed = TRUE)) stop("HTTP status was '400 Bad Request'")
      known <- bioc
    }
    if (!all(pkgs %in% names(known))) stop("HTTP status was '500 Internal Server Error'")
    hits <- pkgs[lengths(known[pkgs]) > 0]
    reqs <- lapply(hits, function(n) list(name = n, requirements = list(packages = I(known[[n]]))))
    jsonlite::write_json(list(requirements = reqs), destfile, auto_unbox = TRUE)
    0L
  }
  list(download = download, asked = function() {
    vapply(mockery::mock_args(asked), `[[`, character(1), 1)
  })
}

# Use the real query_sysreqs(), asking `service`, wherever it is called.
local_sysreqs_service <- function(service, env = parent.frame()) {
  sysreqs <- query_sysreqs
  mockery::stub(sysreqs, "utils::download.file", service$download)
  testthat::local_mocked_bindings(query_sysreqs = sysreqs, .env = env)
}

bioc_3_24 <- paste0("https://bioconductor.org/packages/3.24/",
                    c("bioc", "data/annotation", "data/experiment"))

# An export folder with a dependency file and a minimal Dockerfile for
# bake_dockerfile_dependencies().
local_bake_inputs <- function(packages, repos, env = parent.frame()) {
  out <- withr::local_tempdir(.local_envir = env)
  fs::dir_create(fs::path(out, "src", "app"))
  jsonlite::write_json(
    list(language = "r", packages = as.list(packages), repos = as.list(repos)),
    fs::path(out, "src", "app", "dependencies.json"), auto_unbox = TRUE
  )
  fs::dir_create(fs::path(out, "dockerfiles"))
  writeLines(c("FROM rocker/r-ver:4.6.2", "", "EXPOSE 3838"),
             fs::path(out, "dockerfiles", "Dockerfile"))
  out
}

test_that("a Bioconductor package does not empty the system-library lookup", {
  local_fake_bioc(soft = c("Biostrings", "S4Vectors"),
                  fields = c(Biostrings = "Depends: S4Vectors"))
  service <- fake_sysreqs_service(
    cran = list(shiny = character(0), xml2 = "libxml2-dev"),
    bioc = list(Biostrings = character(0), S4Vectors = character(0))
  )
  out <- local_bake_inputs(c("xml2", "Biostrings"), c("https://cloud.r-project.org", bioc_3_24))
  local_sysreqs_service(service)

  bake_dockerfile_dependencies(out, fs::path(out, "dockerfiles"))

  dockerfile <- readLines(fs::path(out, "dockerfiles", "Dockerfile"))
  expect_true(any(grepl("apt-get install .* libxml2-dev", dockerfile)))
  bioc_asked <- grep("/repos/bioconductor/", service$asked(), value = TRUE, fixed = TRUE)
  expect_length(bioc_asked, 1)
  expect_match(bioc_asked, "pkgname=Biostrings", fixed = TRUE)
})

test_that("a CRAN-only image installs its packages with a plain RUN line", {
  local_mocked_bindings(query_sysreqs = function(...) character(0))
  out <- local_bake_inputs(c("shiny", "xml2"), "https://cloud.r-project.org")

  bake_dockerfile_dependencies(out, fs::path(out, "dockerfiles"))

  run <- grep("install.packages", readLines(fs::path(out, "dockerfiles", "Dockerfile")),
              value = TRUE, fixed = TRUE)
  expect_length(run, 1)
  # Only Bioconductor addresses name the image's Ubuntu release.
  expect_match(run, '^RUN R -e "install\\.packages\\(')
  expect_no_match(run, "os-release", fixed = TRUE)
})

test_that("dockerfile_r_version reads the ARG line, or else the FROM line's tag", {
  expect_equal(dockerfile_r_version(c("ARG R_VERSION=4.6.2", "FROM rocker/r-ver:${R_VERSION}")), "4.6.2")
  # A Dockerfile without the ARG line names the version in its tag.
  expect_equal(dockerfile_r_version(c("FROM rocker/r-ver:4.5.1", "EXPOSE 3838")), "4.5.1")
  expect_equal(dockerfile_r_version(c("ARG R_VERSION=4.6.2", "FROM rocker/r-ver:4.5.1")), "4.6.2")
  expect_null(dockerfile_r_version(c("FROM rocker/r-ver:${R_VERSION}")))
  expect_null(dockerfile_r_version(c("FROM python:3.14-slim")))
})

test_that("the system-library lookup asks for the Ubuntu release the image is built on", {
  local_no_r_lookup()
  asked <- mockery::mock(character(0), cycle = TRUE)
  local_mocked_bindings(query_sysreqs = asked)
  for (version in c("4.6.2", "4.5.1")) {
    out <- local_bake_inputs("xml2", "https://cloud.r-project.org")
    copy_and_bake_dockerfiles(out, "r-shiny", verbose = FALSE,
                              config = list(dependencies = list(r = list(version = version))))
  }
  releases <- vapply(mockery::mock_args(asked), function(a) a[[3]], character(1))
  expect_equal(releases, c("26.04", "24.04"))
})

test_that("the image installs Bioconductor packages from their repositories", {
  local_mocked_bindings(query_sysreqs = function(...) character(0))
  out <- local_bake_inputs("Biostrings", c("https://cloud.r-project.org", bioc_3_24))

  bake_dockerfile_dependencies(out, fs::path(out, "dockerfiles"))

  run <- grep("install.packages", readLines(fs::path(out, "dockerfiles", "Dockerfile")),
              value = TRUE, fixed = TRUE)
  expect_length(run, 1)
  # Package Manager serves Linux builds of the release. The RUN line names the
  # image's Ubuntu release, which it reads from /etc/os-release.
  expect_match(run, '^RUN \\. /etc/os-release && R -e "')
  code <- sub('^RUN \\. /etc/os-release && R -e "(.*)"$', "\\1", run)
  code <- gsub("${VERSION_CODENAME}", "noble", code, fixed = TRUE)
  withr::local_options(repos = c(CRAN = "https://p3m.example/cran"))
  got <- eval(parse(text = code)[[1]], list(
    install.packages = function(pkgs, repos = getOption("repos"), ...) {
      list(pkgs = pkgs, repos = unname(repos))
    }
  ), baseenv())
  expect_equal(got$pkgs, "Biostrings")
  expect_equal(got$repos, c(
    "https://p3m.example/cran",
    paste0("https://packagemanager.posit.co/bioconductor/__linux__/noble/latest/packages/3.24/",
           c("bioc", "data/annotation", "data/experiment"))
  ))
})

test_that("the image build fails, naming the packages, when a package did not install", {
  local_mocked_bindings(query_sysreqs = function(...) character(0))
  out <- local_bake_inputs(c("shiny", "Biostrings"), c("https://cloud.r-project.org", bioc_3_24))

  bake_dockerfile_dependencies(out, fs::path(out, "dockerfiles"))

  run <- grep("install.packages", readLines(fs::path(out, "dockerfiles", "Dockerfile")),
              value = TRUE, fixed = TRUE)
  code <- sub('^RUN (\\. /etc/os-release && )?R -e "(.*)"$', "\\2", run)
  # The shell expands ${VERSION_CODENAME} in the double-quoted R code, and
  # would end it or expand anything else at a quote, a dollar or a backtick.
  expect_no_match(gsub("${VERSION_CODENAME}", "", code, fixed = TRUE), '["$`]')

  # Run the R code with `installed` in the library; returns the status it
  # quits with, or 0 when it ends.
  run_code <- function(installed) {
    env <- new.env(parent = baseenv())
    env$install.packages <- function(...) invisible()
    env$installed.packages <- function(...) {
      matrix(installed, ncol = 1, dimnames = list(installed, "Package"))
    }
    env$quit <- function(save = "default", status = 0, ...) {
      rlang::abort("R quit", class = "fake_quit", status = status)
    }
    tryCatch({
      for (expr in parse(text = code)) eval(expr, env)
      0
    }, fake_quit = function(cnd) cnd$status)
  }

  expect_silent(status <- run_code(c("shiny", "Biostrings", "BiocGenerics")))
  expect_equal(status, 0)
  expect_message(status <- run_code("shiny"), "Packages that did not install: Biostrings",
                 fixed = TRUE)
  expect_equal(status, 1)
})

test_that("query_sysreqs asks Bioconductor for its packages and CRAN for the CRAN packages they need", {
  local_fake_bioc(soft = c("rtracklayer", "Rsamtools"),
                  fields = c(rtracklayer = "Imports: Rsamtools, XML"))
  # rtracklayer's answer stands for the libraries of the Bioconductor
  # packages it needs, which the real service includes.
  service <- fake_sysreqs_service(
    cran = list(shiny = character(0), XML = "libxml2-dev"),
    bioc = list(rtracklayer = c("libbz2-dev", "liblzma-dev"), Rsamtools = character(0))
  )
  mockery::stub(query_sysreqs, "utils::download.file", service$download)

  sys <- query_sysreqs(c("shiny", "rtracklayer"), bioc_release = "3.24")

  expect_equal(sys, c("libbz2-dev", "liblzma-dev", "libxml2-dev"))
  asked <- service$asked()
  expect_length(asked, 2)
  expect_match(asked[[1]], "/repos/cran/.*pkgname=shiny&pkgname=XML$")
  expect_match(asked[[2]], "/repos/bioconductor/.*bioc_version=3.24&pkgname=rtracklayer$")
})

test_that("a package CRAN does not have, needed by a Bioconductor package, does not empty the lookup", {
  local_fake_bioc(soft = "rtracklayer", fields = c(rtracklayer = "Imports: XML, GoneFromCRAN"))
  service <- fake_sysreqs_service(
    cran = list(curl = "libcurl4-openssl-dev", XML = "libxml2-dev"),
    bioc = list(rtracklayer = character(0))
  )
  mockery::stub(query_sysreqs, "utils::download.file", service$download)

  expect_equal(query_sysreqs(c("curl", "rtracklayer"), bioc_release = "3.24"),
               "libcurl4-openssl-dev")
})

test_that("a rejected lookup is asked again whatever download method reports it", {
  local_fake_bioc(soft = "rtracklayer", fields = c(rtracklayer = "Imports: XML, GoneFromCRAN"))
  service <- fake_sysreqs_service(
    cran = list(curl = "libcurl4-openssl-dev", XML = "libxml2-dev"),
    bioc = list(rtracklayer = character(0))
  )
  # download.file(method = "curl") or "wget" reports a rejection without
  # R's libcurl wording "HTTP status was".
  external <- function(url, destfile, ...) {
    tryCatch(service$download(url, destfile, ...),
             error = function(e) stop("'curl' call had nonzero exit status"))
  }
  mockery::stub(query_sysreqs, "utils::download.file", external)

  expect_equal(query_sysreqs(c("curl", "rtracklayer"), bioc_release = "3.24"),
               "libcurl4-openssl-dev")
  expect_length(grep("/repos/cran/", service$asked(), fixed = TRUE), 2)
})

test_that("a Bioconductor package does not empty the dependency file's system libraries", {
  local_fake_bioc(soft = "Biostrings")
  service <- fake_sysreqs_service(
    cran = list(xml2 = "libxml2-dev"),
    bioc = list(Biostrings = character(0))
  )
  local_sysreqs_service(service)

  manifest <- jsonlite::fromJSON(generate_dependency_manifest(
    c("xml2", "Biostrings"), "r",
    repos = c("https://cloud.r-project.org", bioc_3_24),
    bioconductor = list(release = "3.24", per_user = FALSE)
  ))

  expect_equal(manifest$system_deps$debian, "libxml2-dev")
  expect_equal(manifest$system_deps$fedora, "libxml2-dev")
})

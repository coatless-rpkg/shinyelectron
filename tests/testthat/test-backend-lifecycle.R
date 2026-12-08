# The start()/stop() lifecycle of the native R and Python backends and the
# container backend, driven under plain Node (no Electron) with fake Rscript,
# python3 and docker executables. See js/backend-lifecycle.js for the
# scenarios and js/fake-runtime.js for the fakes.

# What a run of js/backend-lifecycle.js recorded in `file`, one JSON line as
# each scenario starts and one as it ends: the results of the scenarios that
# ended, and the names of those that started but did not end, as when the run
# was stopped.
read_lifecycle_results <- function(file) {
  lines <- if (file.exists(file)) readLines(file, warn = FALSE) else character(0)
  events <- lapply(lines, function(line) {
    tryCatch(jsonlite::fromJSON(line, simplifyVector = FALSE), error = function(e) NULL)
  })
  # A line cut short when the run was stopped does not parse, and is left out.
  events <- Filter(function(e) is.list(e) && is.character(e$name), events)
  is_end <- vapply(events, function(e) identical(e$event, "end"), logical(1))
  ended <- events[is_end]
  started <- vapply(events[!is_end], function(e) e$name, character(1))
  ended_names <- vapply(ended, function(e) e$name, character(1))
  list(ended = ended, unfinished = setdiff(started, ended_names))
}

lifecycle_env <- function(env = parent.frame()) {
  c(
    "current",
    HOME = withr::local_tempdir(.local_envir = env),
    TMPDIR = withr::local_tempdir(.local_envir = env),
    SHINYELECTRON_DEBUG = ""
  )
}

test_that("backends start, stop, time out and hand over cleanly", {
  skip_on_cran()
  # The fake executables are shell scripts.
  skip_on_os("windows")
  node <- Sys.which("node")
  skip_if_not(nzchar(node), "Node.js not available")

  backends <- system.file("electron", "backends", package = "shinyelectron")
  results_file <- withr::local_tempfile(fileext = ".jsonl")
  # The lanes run side by side, and each scenario stops after 90 seconds at
  # most, one in each of the R, Python and container lanes after 120, with
  # 15 seconds more to stop what it started. So the run takes no longer than
  # its longest lane, the container lane with 28 scenarios: 105 seconds for
  # each, 30 seconds more for its long one, and a few seconds to stop, 50
  # minutes. A run that is stopped anyway still names every scenario that
  # ended and the ones it was running.
  result <- processx::run(
    node,
    c(test_path("js", "backend-lifecycle.js"), backends, results_file),
    env = lifecycle_env(),
    error_on_status = FALSE,
    timeout = 55 * 60
  )
  found <- read_lifecycle_results(results_file)
  expect_gt(length(found$ended), 0)
  for (scenario in found$ended) {
    expect(isTRUE(scenario$ok), paste0(scenario$name, ": ", scenario$message))
  }
  for (name in found$unfinished) {
    expect(FALSE, paste0(name, ": did not end before the run was stopped"))
  }
  expect_equal(result$status, 0, info = result$stderr)
})

test_that("a scenario that runs out of time is stopped before the next one in its lane begins", {
  skip_on_cran()
  skip_on_os("windows")
  node <- Sys.which("node")
  skip_if_not(nzchar(node), "Node.js not available")

  backends <- system.file("electron", "backends", package = "shinyelectron")
  results_file <- withr::local_tempfile(fileext = ".jsonl")
  # The "harness" lane: a scenario that starts an R server with a helper, a
  # container and a process of its own, with room for both starts on a busy
  # machine, then runs out of time ten seconds later, and one that checks
  # none of them still runs and the first started nothing more.
  result <- processx::run(
    node,
    c(test_path("js", "backend-lifecycle.js"), backends, results_file, "^harness: "),
    env = c(lifecycle_env(), SHINYELECTRON_LIFECYCLE_SELF_TEST = "true"),
    error_on_status = FALSE,
    timeout = 5 * 60
  )
  found <- read_lifecycle_results(results_file)
  expect_equal(
    vapply(found$ended, function(e) e$name, character(1)),
    c(
      "harness: a scenario that runs out of time",
      "harness: the next scenario of its lane finds nothing the one before started still running"
    )
  )
  expect_false(isTRUE(found$ended[[1]]$ok))
  expect_match(found$ended[[1]]$message, "timed out waiting for the scenario, for 10 seconds after its setup", fixed = TRUE)
  expect(isTRUE(found$ended[[2]]$ok), paste0(found$ended[[2]]$name, ": ", found$ended[[2]]$message))
  expect_equal(found$unfinished, character(0))
  expect_equal(result$status, 0, info = result$stderr)
})

test_that("a stopped run still names the scenarios it ended and the one it was running", {
  skip_on_cran()
  skip_on_os("windows")
  node <- Sys.which("node")
  skip_if_not(nzchar(node), "Node.js not available")

  backends <- system.file("electron", "backends", package = "shinyelectron")
  results_file <- withr::local_tempfile(fileext = ".jsonl")
  # Two scenarios of the R lane, which runs them one after the other. The
  # second takes a few seconds.
  first <- "R: stop() without a running server"
  second <- "R: a superseded start leaves the next server alone"
  run <- processx::process$new(
    node,
    c(test_path("js", "backend-lifecycle.js"), backends, results_file,
      "^R: (stop\\(\\) without a running server|a superseded start leaves the next server alone)$"),
    env = lifecycle_env(),
    stdout = "|", stderr = "|",
    cleanup_tree = TRUE
  )
  # kill_tree() lists the processes of the run, then signals them, and fails
  # when one has ended in between; the others are signalled all the same.
  kill_run <- function() tryCatch(run$kill_tree(), ps_error = function(e) NULL)
  on.exit(kill_run(), add = TRUE)

  deadline <- Sys.time() + 60
  while (run$is_alive() && Sys.time() < deadline &&
         !second %in% read_lifecycle_results(results_file)$unfinished) {
    Sys.sleep(0.05)
  }
  kill_run()

  found <- read_lifecycle_results(results_file)
  expect_equal(vapply(found$ended, function(e) e$name, character(1)), first)
  expect_true(isTRUE(found$ended[[1]]$ok))
  expect_equal(found$unfinished, second)
})

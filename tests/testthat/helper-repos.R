# Turn off the check that an app's R packages are on its repositories, which
# reads each repository's package index over the network, for tests about
# something else.
local_no_repo_check <- function(env = parent.frame()) {
  testthat::local_mocked_bindings(
    check_r_packages_on_repos = function(...) invisible(character(0)),
    .env = env
  )
}

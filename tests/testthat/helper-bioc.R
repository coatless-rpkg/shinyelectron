fake_map <- function() data.frame(
  bioc_version = c("3.22", "3.23", "3.24", "3.25", "3.25"),
  r_version    = c("4.5", "4.6", "4.6", "4.7", "4.8"),
  bioc_status  = c("out-of-date", "out-of-date", "release", "devel", "future")
)

# Stand in for Bioconductor: the release table is fake_map(), and every
# release's software, annotation and experiment repositories are folders on
# disk holding `soft`, `ann` and `exp`. `fields` adds lines to the named
# packages' entries. Returns the three addresses.
local_fake_bioc <- function(soft = character(), ann = character(), exp = character(),
                            fields = character(), env = parent.frame()) {
  urls <- c(
    BioCsoft = local_cran_repo(soft, fields, env = env),
    BioCann = local_cran_repo(ann, fields, env = env),
    BioCexp = local_cran_repo(exp, fields, env = env)
  )
  testthat::local_mocked_bindings(
    bioc_version_map_safe = function() fake_map(),
    bioc_repo_urls = function(release) urls,
    .env = env
  )
  urls
}

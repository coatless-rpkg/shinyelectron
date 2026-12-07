# The newest portable R in the shinyelectron cache for a platform and
# architecture, as `list(rscript, version)`, or NULL when none is cached. Tests
# that need a real portable R use whichever one is cached, so they never
# download one.
cached_portable_r <- function(platform, arch) {
  root <- fs::path(cache_dir(create = FALSE), "r", platform, arch)
  if (!fs::dir_exists(root)) {
    return(NULL)
  }
  versions <- basename(fs::dir_ls(root, type = "directory"))
  versions <- versions[grepl("^\\d+\\.\\d+\\.\\d+$", versions)]
  versions <- versions[order(numeric_version(versions), decreasing = TRUE)]
  for (version in versions) {
    rscript <- r_executable(version, platform, arch)
    if (!is.null(rscript)) {
      return(list(rscript = rscript, version = version))
    }
  }
  NULL
}

# The R code embed_r_runtime() gives the portable R, read from the file it
# names, while a stub of processx::run() runs: the file is removed afterwards.
install_code_from <- function(args) {
  paste(readLines(args[[length(args)]], warn = FALSE), collapse = "\n")
}

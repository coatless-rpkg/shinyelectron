# Builds the two versions the update rehearsal installs and serves, with the
# calls that "Rehearse an update locally" in vignettes/auto-updates.qmd gives.
#
# Run from the repository root:
#   Rscript e2e-tests/update-rehearsal/build.R <folder>
# The folder gets the app and, side by side, build-1.0.0 and build-1.1.0.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1) {
  stop("Usage: Rscript e2e-tests/update-rehearsal/build.R <folder>")
}

devtools::load_all(getwd(), quiet = TRUE)

dir.create(args[[1]], recursive = TRUE, showWarnings = FALSE)
setwd(args[[1]])

# The app the update-check spec builds. It runs on the machine's own R, the
# lightest strategy that really starts an app here. The config sets no
# version, so the first build takes the default, 1.0.0, as the guide says.
dir.create("app")
writeLines(
  'library(shiny); shinyApp(fluidPage("Update rehearsal"), function(input, output) {})',
  "app/app.R"
)
writeLines(c(
  "app:",
  '  name: "Update Rehearsal"',
  '  slug: "shinyelectron-update-rehearsal"',
  "",
  "build:",
  '  type: "r-shiny"',
  '  runtime_strategy: "system"'
), "app/_shinyelectron.yml")

# From here on, the guide's calls.
enable_auto_updates("app", provider = "generic", url = "http://127.0.0.1:8080/")
export("app", destdir = "build-1.0.0")

# "Then set app.version to "1.1.0" in _shinyelectron.yml and export into
# another folder."
config <- yaml::read_yaml("app/_shinyelectron.yml")
config$app$version <- "1.1.0"
yaml::write_yaml(config, "app/_shinyelectron.yml")

export("app", destdir = "build-1.1.0")

cat("\n_shinyelectron.yml after both builds:\n")
writeLines(readLines("app/_shinyelectron.yml"))
for (build in c("build-1.0.0", "build-1.1.0")) {
  cat("\n", build, "/electron-app/dist:\n", sep = "")
  writeLines(paste0("  ", list.files(file.path(build, "electron-app", "dist"))))
}

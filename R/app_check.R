#' Check Shiny Application Readiness for Export
#'
#' Validates that a Shiny application can be built as an Electron app.
#' Checks app structure, configuration, build targets, runtime availability,
#' dependencies, and signing credentials. Reports issues without aborting.
#'
#' Files named in `_shinyelectron.yml`, such as `icon` or `splash.image`, are
#' looked up relative to `appdir`, as [export()] does. A missing icon is an
#' error, because [export()] stops on it; other missing files are warnings.
#' So is an icon that a target platform cannot use, because of its format or
#' the size of its image, since that platform's build shows the default
#' Electron icon, and an `icons` entry that the build leaves out, since it
#' gives one icon to every target platform.
#'
#' A dependency problem that [export()] stops on is an error too: an R package
#' the app uses that is on neither `dependencies.r.repos` nor the Bioconductor
#' release, a Bioconductor release that does not suit the app's R, or a Python
#' requirement that points at a URL, a git repository, or a path. So are
#' `dependencies.r.local_packages` entries that cannot be read, and any such
#' entries when no R app uses the `bundled` strategy. Other dependency
#' problems are warnings.
#'
#' @section Suites:
#' When `appdir` holds a `_shinyelectron.yml` with an `apps` list, it is the
#' root of a multi-app suite, as for [export()]. The check then reports on
#' the suite's configuration first: each entry needs an `id`, a `name` and a
#' `path`, the ids must differ, the list needs at least two apps, and the
#' native apps of one language must share a runtime strategy. The settings
#' that apply to the whole suite, such as its build targets, icon, signing
#' and slug, are checked once, as for a single app. Each app is then checked
#' in its own folder with its own type and runtime strategy: its structure,
#' the runtime it needs, and its dependencies. The report lists each app's
#' result under its id, and the check fails when any app fails.
#'
#' @param appdir Character string. Path to the app directory, or to the root
#'   of a multi-app suite. Default ".".
#' @param app_type Character string or NULL. App type override.
#'   If NULL, reads from config or autodetects from files in `appdir`. Not
#'   used for a suite, whose apps take their type from their `apps` entries
#'   and `build.type`, as in [export()].
#' @param runtime_strategy Character string or NULL. Runtime strategy
#'   override. For a suite, the strategy of each app that sets none of its
#'   own, as in [export()].
#' @param platform Character vector or NULL. Target platforms override. If
#'   NULL, uses `build.platforms` from `_shinyelectron.yml`, then the current
#'   platform, as [export()] does. The architectures come from
#'   `build.architectures`, then the current architecture.
#' @param sign Logical or NULL. Signing override.
#' @param verbose Logical. Whether to print the report. Default TRUE.
#'
#' @return Invisible list with:
#'   \item{pass}{Logical. TRUE if no errors found.}
#'   \item{errors}{Character vector of fatal issues.}
#'   \item{warnings}{Character vector of non-fatal issues.}
#'   \item{info}{Character vector of informational notes.}
#'   \item{apps}{For a suite only. A list named by app id, with one entry for
#'     each app whose `apps` entry gives a `path`. Each entry holds the app's
#'     `type` and `runtime_strategy`, and its own `pass`, `errors`,
#'     `warnings` and `info`. The top-level `errors`, `warnings` and `info`
#'     also hold these, each starting with "App" and the app's id.}
#'
#' @examples
#' \donttest{
#' # Check a bundled example app
#' app_check(example_app("r"))
#'
#' # Check with explicit overrides
#' app_check(example_app("r"), app_type = "r-shiny", runtime_strategy = "system")
#' }
#'
#' @export
app_check <- function(appdir = ".", app_type = NULL, runtime_strategy = NULL,
                      platform = NULL, sign = NULL, verbose = TRUE) {

  errors <- character(0)
  warnings <- character(0)
  info <- character(0)

  app_name <- app_dir_name(appdir)

  if (verbose) {
    cli::cli_h1("App Check: {app_name}")
  }

  # --- Check: Directory exists ---
  if (!fs::dir_exists(appdir)) {
    errors <- c(errors, paste0("App directory does not exist: ", appdir))
    if (verbose) cli::cli_alert_danger("App directory does not exist: {.path {appdir}}")
    result <- list(pass = FALSE, errors = errors, warnings = warnings, info = info)
    return(invisible(result))
  }

  # --- Read config ---
  # read_config() reports YAML parse errors and questionable values as
  # warnings and carries on. A hard error (for example an invalid installer
  # setting) also stops export(), so it fails the check.
  read <- catch_conditions(read_config(appdir))
  for (msg in read$warnings) {
    warnings <- c(warnings, paste0("Config error: ", msg))
    if (verbose) cli::cli_alert_warning("Config: {msg}")
  }
  if (is.null(read$error)) {
    config <- read$value
    if (verbose) {
      if (is.null(find_config(appdir))) {
        cli::cli_alert_info("Config: no {.file _shinyelectron.yml} (using defaults)")
      } else if (length(read$warnings) == 0) {
        cli::cli_alert_success("Config: {.file _shinyelectron.yml} valid")
      }
    }
  } else {
    msg <- conditionMessage(read$error)
    errors <- c(errors, paste0("Config error: ", msg))
    if (verbose) cli::cli_alert_danger("Config: {msg}")
    config <- list()
  }

  # File paths in the config are relative to the app directory, as in export().
  config <- resolve_config_paths(config, appdir)

  # A config with an `apps` list makes `appdir` a suite root, as in export().
  # export() stops on a list of one app; the check reports that with the
  # suite's other problems and still checks the app.
  suite <- is.list(config$apps) && length(config$apps) >= 1

  if (suite) {
    # As in export(), the suite's type and strategy are the defaults for its
    # apps, and the runtime_strategy argument replaces the strategy.
    defaults <- resolve_suite_defaults(config, runtime_strategy)
    app_type <- defaults$app_type
    runtime_strategy <- defaults$runtime_strategy
    config$build$runtime_strategy <- runtime_strategy
  } else {
    # Resolve parameters. Order: function arg > config > autodetect (type)
    # or default (strategy).
    normalized <- normalize_app_type_arg(app_type, runtime_strategy)
    app_type <- normalized$app_type
    runtime_strategy <- normalized$runtime_strategy

    if (is.null(app_type)) {
      cfg_type <- config$build$type
      if (!is.null(cfg_type) && nzchar(cfg_type)) {
        cfg_normalized <- normalize_app_type_arg(cfg_type, runtime_strategy)
        app_type <- cfg_normalized$app_type
        runtime_strategy <- runtime_strategy %||% cfg_normalized$runtime_strategy
      }
    }
    if (is.null(app_type)) {
      app_type <- tryCatch(detect_app_type(appdir), error = function(e) NULL)
      if (is.null(app_type)) {
        errors <- c(errors, "Could not determine app type (no app.R/app.py/server.R+ui.R found)")
        if (verbose) cli::cli_alert_danger("App type: could not autodetect")
        return(invisible(list(pass = FALSE, errors = errors, warnings = warnings, info = info)))
      }
    }
    runtime_strategy <- runtime_strategy %||% config$build$runtime_strategy %||% "shinylive"
  }

  # Local R packages are relative to the app directory too. They are read
  # once here, as export() reads them, for every dependency check below.
  # export() stops when it cannot read them, and when no R app uses the
  # bundled strategy, whose library is the only one they go into, so those
  # fail the check; the dependency check then counts them as none. A warning
  # while reading them is reported.
  if (length(config$dependencies$r$local_packages) > 0) {
    bundled_r <- if (suite) {
      # An app entry that export() stops on first is reported with the suite.
      tryCatch(suppressWarnings(suite_has_bundled_r(config)), error = function(e) TRUE)
    } else {
      identical(runtime_strategy, "bundled") && grepl("^r-", app_type)
    }
    read_local <- catch_conditions(resolve_local_packages(
      config$dependencies$r$local_packages, base_dir = appdir, bundled_r = bundled_r
    ))
    for (msg in read_local$warnings) {
      warnings <- c(warnings, paste0("Local R packages: ", msg))
      if (verbose) cli::cli_alert_warning("Local R packages: {msg}")
    }
    if (!is.null(read_local$error)) {
      msg <- conditionMessage(read_local$error)
      errors <- c(errors, paste0("Local R packages: ", msg))
      if (verbose) cli::cli_alert_danger("Local R packages: {msg}")
    }
    config$dependencies$r$local_packages <- read_local$value %||% list()
  }

  # Targets as export() resolves them: the platform argument, else
  # build.platforms, else this machine, and build.architectures, else this
  # machine's architecture. An invalid platform argument is reported with the
  # target checks below, and the other checks use it as given, except for the
  # newest R.
  resolved <- catch_conditions(resolve_build_targets(platform, NULL, config))
  targets_err <- resolved$error
  targets <- resolved$value %||% list(
    platform = platform,
    arch = config$build$architectures %||% detect_current_arch(),
    from_config = character(0)
  )
  platform <- targets$platform
  # The dependency checks look up the newest R for the first target platform,
  # as export() does. When that platform is not valid, which the target
  # checks report, they look it up for this machine.
  r_platform <- if (isTRUE(platform[1] %in% SHINYELECTRON_DEFAULTS$valid_platforms)) {
    platform[1]
  }
  sign <- sign %||% isTRUE(config$signing$sign)

  if (verbose) {
    if (suite) {
      cli::cli_alert_info("Suite: {length(config$apps)} app{?s}")
      cli::cli_alert_info("Default type: {.val {app_type}}")
      cli::cli_alert_info("Default runtime strategy: {.val {runtime_strategy}}")
    } else {
      cli::cli_alert_info("Type: {.val {app_type}}")
      cli::cli_alert_info("Runtime strategy: {.val {runtime_strategy}}")
    }
    cli::cli_alert_info("Platform(s): {.val {platform}}")
    cli::cli_alert_info("Architecture(s): {.val {targets$arch}}")
  }

  # --- Check: App structure, or the suite's apps list ---
  if (suite) {
    found <- check_suite_config(config, verbose)
    strategies <- vapply(config$apps, function(a) {
      if (is.list(a)) resolve_app_strategy(a, config) else NA_character_
    }, character(1))
  } else {
    found <- check_app_structure(appdir, app_type, verbose)
    strategies <- runtime_strategy
  }
  errors <- c(errors, found$errors)

  # --- Check: Build targets ---
  # export() stops on an invalid platform, on a macOS target anywhere but
  # macOS, and on a bundled or auto-download build for more than one target.
  target_errs <- list(
    targets_err,
    catch_error(check_build_host(platform, targets$from_config)),
    catch_error(check_single_target(strategies, platform, targets$arch,
                                    apps = if (suite) config$apps,
                                    from_config = targets$from_config))
  )
  for (err in Filter(Negate(is.null), target_errs)) {
    errors <- c(errors, conditionMessage(err))
    if (verbose) cli::cli_alert_danger("Targets: {conditionMessage(err)}")
  }

  # --- Check: Electron support ---
  electron_problem <- electron_support_problem(config)
  if (!is.null(electron_problem)) {
    warnings <- c(warnings, electron_problem)
    if (verbose) cli::cli_alert_warning("Electron: {electron_problem}")
  }

  # --- Check: Brand ---
  brand <- read_brand_yml(appdir)
  if (!is.null(brand)) {
    if (verbose) cli::cli_alert_success("Brand: {.file _brand.yml} valid")
  }

  # --- Check: Node.js ---
  err <- catch_error({
    node_info <- validate_node_npm()
    if (verbose) cli::cli_alert_success("Node.js: {node_info$node_version} + npm {node_info$npm_version}")
  })
  if (!is.null(err)) {
    errors <- c(errors, err$message)
    if (verbose) cli::cli_alert_danger("Node.js: {err$message}")
  }

  # --- Check: Runtime, shinylive tooling and dependencies ---
  # A suite checks these for each of its apps, after the settings below.
  if (!suite) {
    for (found in list(
      check_app_runtime(app_type, runtime_strategy, config, verbose),
      check_app_dependencies(appdir, app_type, runtime_strategy, config, verbose,
                             platform = r_platform)
    )) {
      errors <- c(errors, found$errors)
      warnings <- c(warnings, found$warnings)
      info <- c(info, found$info)
    }
  }

  # --- Check: Signing ---
  if (sign) {
    if (verbose) cli::cli_alert_info("Code signing: {.val enabled}")
    # validate_signing_config emits warnings, doesn't error
    for (p in platform) {
      validate_signing_config(config, platform = p, sign = sign)
    }
  } else {
    info <- c(info, "Code signing: disabled")
    if (verbose) cli::cli_alert_info("Code signing: {.val disabled}")
  }

  # --- Check: Icon ---
  # export() picks `icon`, or else the `icons` entry for the platform it
  # builds, and stops when that file does not exist, so a missing icon is an
  # error. Check the icon each target platform would use.
  icons <- unique(Filter(Negate(is.null),
                         lapply(platform, function(p) config_icon(config, p))))
  if (length(icons) == 0) {
    info <- c(info, "Icon: not configured (default Electron icon)")
    if (verbose) cli::cli_alert_info("Icon: not configured (default Electron icon)")
  }
  for (icon in icons) {
    shown <- paste(format(icon$path), collapse = " ")
    if (config_file_exists(icon$path)) {
      if (verbose) cli::cli_alert_success("Icon: {.file {shown}}")
    } else {
      errors <- c(errors, paste0(icon$field, " file not found: ", shown))
      if (verbose) cli::cli_alert_danger("Icon: {.field {icon$field}} file not found: {.path {shown}}")
    }
  }
  # export() gives the icon of the first target platform to every target.
  # Before it builds anything, it warns about the `icons` entries of the
  # other targets, which go unused, and about the targets that cannot use the
  # icon, for its format or the size of its image.
  if (length(platform) > 0) {
    used <- config_icon(config, platform[1])
    checked <- catch_conditions({
      check_unused_icons(config, platform)
      if (!is.null(used) && config_file_exists(used$path)) {
        validate_icon(used$path, platform)
      }
    })
    for (msg in checked$warnings) {
      warnings <- c(warnings, msg)
      if (verbose) cli::cli_alert_warning("Icon: {msg}")
    }
  }

  # --- Check: Other files named in the config ---
  # export() warns about these and builds without them. It also warns about a
  # missing Windows certificate when it signs a Windows build.
  for (entry in missing_config_files(config)) {
    shown <- paste(format(entry$path), collapse = " ")
    if (is.null(entry$id)) {
      warnings <- c(warnings, paste0(entry$field, " file not found: ", shown))
      if (verbose) cli::cli_alert_warning("{.field {entry$field}} file not found: {.path {shown}}")
    } else {
      warnings <- c(warnings, paste0(entry$field, " file of app ", entry$id,
                                     " not found: ", shown))
      if (verbose) cli::cli_alert_warning("{.field {entry$field}} file of app {.val {entry$id}} not found: {.path {shown}}")
    }
  }
  cert <- config_value(config, c("signing", "win", "certificate_file"))
  if (sign && "win" %in% platform && !is.null(cert) &&
      !config_file_exists(cert)) {
    shown <- paste(format(cert), collapse = " ")
    warnings <- c(warnings, paste0("signing.win.certificate_file file not found: ", shown))
    if (verbose) cli::cli_alert_warning("{.field signing.win.certificate_file} file not found: {.path {shown}}")
  }

  # --- Check: Installer license ---
  # export() resolves installer.license_file against the app directory and
  # stops when the file is missing.
  license_file <- config$installer$license_file
  if (!is.null(license_file)) {
    err <- catch_error(resolve_installer_license(config, appdir))
    if (is.null(err)) {
      if (verbose) cli::cli_alert_success("Installer license: {.file {license_file}}")
    } else {
      errors <- c(errors, conditionMessage(err))
      if (verbose) cli::cli_alert_danger("Installer license: {conditionMessage(err)}")
    }
  }

  # --- Check: App slug and installer text ---
  # export() stops on an app slug it cannot use, and on a $ in the text a
  # Windows installer shows when it builds for Windows; other builds warn.
  # Without an app_name argument, export() takes the slug from app.slug or
  # the directory name, and the display name from app.name or the directory
  # name.
  err <- catch_error({
    slug <- resolve_app_slug(config, NULL, appdir)
    check_app_slug(slug)
    if (verbose) cli::cli_alert_success("App slug: {.val {slug}}")
  })
  if (!is.null(err)) {
    errors <- c(errors, conditionMessage(err))
    if (verbose) cli::cli_alert_danger("App slug: {conditionMessage(err)}")
  }
  # Other warnings can come before the $ check, so keep them all and carry on.
  text <- catch_conditions(
    check_installer_text(config$app$name %||% app_name, config,
                         windows = "win" %in% platform)
  )
  for (msg in text$warnings) {
    warnings <- c(warnings, msg)
    if (verbose) cli::cli_alert_warning("Installer text: {msg}")
  }
  if (!is.null(text$error)) {
    msg <- conditionMessage(text$error)
    errors <- c(errors, msg)
    if (verbose) cli::cli_alert_danger("Installer text: {msg}")
  }

  # --- Check: Each app of a suite ---
  if (suite) {
    checked_apps <- check_suite_apps(appdir, app_type, config, verbose,
                                     platform = r_platform)
    errors <- c(errors, checked_apps$errors)
    warnings <- c(warnings, checked_apps$warnings)
    info <- c(info, checked_apps$info)
  }

  # --- Result ---
  pass <- length(errors) == 0

  if (verbose) {
    cli::cli_h2("Result")
    if (suite) {
      for (i in seq_along(checked_apps$apps)) {
        id <- names(checked_apps$apps)[[i]]
        n <- length(checked_apps$apps[[i]]$errors)
        if (n == 0) {
          cli::cli_alert_success("App {.val {id}}: ready")
        } else {
          cli::cli_alert_danger("App {.val {id}}: {n} error{?s}")
        }
      }
    }
    if (pass) {
      cli::cli_alert_success("Ready to build! Run: {.code export(\"{appdir}\", \"output\")}")
    } else {
      cli::cli_alert_danger("{length(errors)} error{?s} found. Fix them before building.")
    }
    if (length(warnings) > 0) {
      cli::cli_alert_warning("{length(warnings)} warning{?s}")
    }
  }

  result <- list(
    pass = pass,
    errors = errors,
    warnings = warnings,
    info = info
  )
  if (suite) result$apps <- checked_apps$apps

  invisible(result)
}

#' Check an app's structure for [app_check()]
#'
#' @param appdir Character. The app directory.
#' @param app_type Character. `"r-shiny"` or `"py-shiny"`.
#' @param verbose Logical. Whether to print the result.
#' @return A list of the `errors`, `warnings` and `info` found.
#' @keywords internal
check_app_structure <- function(appdir, app_type, verbose) {
  errors <- character(0)
  err <- catch_error({
    if (app_type == "r-shiny") {
      validate_shiny_app_structure(appdir)
      entry <- if (fs::file_exists(fs::path(appdir, "app.R"))) {
        "app.R"
      } else {
        "server.R + ui.R"
      }
      if (verbose) cli::cli_alert_success("App structure: {.file {entry}} found")
    } else {
      validate_python_app_structure(appdir)
      if (verbose) cli::cli_alert_success("App structure: {.file app.py} found")
    }
  })
  if (!is.null(err)) {
    errors <- c(errors, conditionMessage(err))
    if (verbose) cli::cli_alert_danger("App structure: {err$message}")
  }
  list(errors = errors, warnings = character(0), info = character(0))
}

#' Check the runtime and tooling an app needs for [app_check()]
#'
#' A `system` app needs R, or Python with Shiny for Python, on this
#' computer; a `container` app needs a container engine, whose absence is a
#' warning; a `shinylive` app needs the shinylive package of its language.
#'
#' @inheritParams check_app_structure
#' @param runtime_strategy Character. The app's runtime strategy.
#' @param config List. The configuration.
#' @return A list of the `errors`, `warnings` and `info` found.
#' @keywords internal
check_app_runtime <- function(app_type, runtime_strategy, config, verbose) {
  errors <- character(0)
  warnings <- character(0)

  # --- Check: Runtime ---
  if (runtime_strategy == "system") {
    if (app_type == "r-shiny") {
      err <- catch_error({
        rscript_path <- validate_r_available()
        if (verbose) cli::cli_alert_success("R: available at {.path {rscript_path}}")
      })
      if (!is.null(err)) {
        errors <- c(errors, err$message)
        if (verbose) cli::cli_alert_danger("R: {err$message}")
      }
    }
    if (app_type == "py-shiny") {
      err <- catch_error({
        validate_python_available()
        if (verbose) cli::cli_alert_success("Python: available")
      })
      if (!is.null(err)) {
        errors <- c(errors, err$message)
        if (verbose) cli::cli_alert_danger("Python: {err$message}")
      } else {
        # Check that Shiny for Python is installed
        err <- catch_error({
          ver <- validate_python_shiny_installed()
          if (verbose) cli::cli_alert_success("Python shiny: {ver}")
        })
        if (!is.null(err)) {
          errors <- c(errors, err$message)
          if (verbose) cli::cli_alert_danger("Python shiny: {err$message}")
        }
      }
    }
  } else if (runtime_strategy == "container") {
    err <- catch_error({
      engine <- validate_container_available(config$container$engine)
      if (verbose) cli::cli_alert_success("Container engine: {.val {engine}}")
    })
    if (!is.null(err)) {
      warnings <- c(warnings, err$message)
      if (verbose) cli::cli_alert_warning("Container: {err$message}")
    }
  }

  # --- Check: shinylive tooling (only when strategy is shinylive) ---
  if (runtime_strategy == "shinylive") {
    if (app_type == "r-shiny") {
      if (requireNamespace("shinylive", quietly = TRUE)) {
        if (verbose) cli::cli_alert_success("shinylive R package: installed")
      } else {
        errors <- c(errors, "shinylive R package not installed")
        if (verbose) cli::cli_alert_danger("shinylive R package: not installed")
      }
    } else if (app_type == "py-shiny") {
      err <- catch_error({
        validate_python_available()
        validate_python_shinylive_installed()
        if (verbose) cli::cli_alert_success("Python shinylive: installed")
      })
      if (!is.null(err)) {
        errors <- c(errors, err$message)
        if (verbose) cli::cli_alert_danger("Python shinylive: {err$message}")
      }
    }
  }

  list(errors = errors, warnings = warnings, info = character(0))
}

#' Check an app's dependencies for [app_check()]
#'
#' @inheritParams check_app_runtime
#' @param appdir Character. The app directory.
#' @param resolve Function of no arguments that resolves the app's
#'   dependencies, as [resolve_app_dependencies()] does. A suite passes one
#'   that resolves them as [export()] does for that app of the suite.
#' @param platform Character or `NULL`. The first target platform, whose
#'   newest portable R the app uses when `dependencies.r.version` sets none,
#'   as in [export()].
#' @return A list of the `errors`, `warnings` and `info` found, and `deps`,
#'   the resolved dependencies or `NULL`.
#' @keywords internal
check_app_dependencies <- function(appdir, app_type, runtime_strategy, config,
                                   verbose, resolve = NULL, platform = NULL) {
  errors <- character(0)
  warnings <- character(0)
  info <- character(0)
  resolve <- resolve %||% function() {
    resolve_app_dependencies(appdir, app_type, runtime_strategy, config, platform)
  }
  dep_result <- NULL

  dep_check <- catch_conditions({
    dep_result <- resolve()
    if (!is.null(dep_result) && length(dep_result$packages) > 0) {
      dep_msg <- paste(dep_result$packages, collapse = ", ")
      info <- c(info, paste0("Dependencies (", dep_result$language, "): ", dep_msg))
      if (verbose) cli::cli_alert_success("Dependencies: {dep_msg}")
      bioc <- dep_result$bioconductor
      if (!is.null(bioc)) {
        bioc_msg <- if (isTRUE(bioc$per_user)) {
          "chosen on each user's computer"
        } else {
          "repositories added"
        }
        bioc_line <- paste0("Bioconductor ", bioc$release, ": ", bioc_msg)
        info <- c(info, bioc_line)
        if (verbose) cli::cli_alert_info(bioc_line)
      }
    } else if (runtime_strategy == "shinylive") {
      # shinylive handles its own deps, so resolve_app_dependencies returns NULL.
      # Still scan for informational purposes.
      detected <- tryCatch({
        if (app_type == "r-shiny") detect_r_dependencies(appdir)
        else detect_py_dependencies(appdir)
      }, error = function(e) character(0))
      if (length(detected) > 0) {
        lang <- if (app_type == "r-shiny") "R" else "Python"
        dep_msg <- paste(detected, collapse = ", ")
        info <- c(info, paste0("Dependencies (", lang, "): ", dep_msg))
        if (verbose) cli::cli_alert_success("Dependencies: {dep_msg}")
      }
    } else {
      info <- c(info, "No dependencies detected")
      if (verbose) cli::cli_alert_info("Dependencies: none detected")
    }
  })
  err <- dep_check$error
  for (w in dep_check$warnings) {
    warnings <- c(warnings, w)
    if (verbose) cli::cli_alert_warning("Dependencies: {w}")
  }
  # export() stops on packages it cannot install from the configured
  # repositories or index, and on a Bioconductor release it cannot use, so
  # those fail the check; their conditions share one class. Other errors stay
  # warnings, since dependency detection is best effort.
  if (inherits(err, "shinyelectron_dependency_unresolvable")) {
    errors <- c(errors, conditionMessage(err))
    if (verbose) cli::cli_alert_danger("Dependencies: {err$message}")
  } else if (!is.null(err)) {
    warnings <- c(warnings, paste0("Dependency check: ", err$message))
    if (verbose) cli::cli_alert_warning("Dependencies: {err$message}")
  }

  list(errors = errors, warnings = warnings, info = info, deps = dep_result)
}

#' Check a suite's apps list for [app_check()]
#'
#' Reports what [export()] stops on before it builds any app of a suite: a
#' list of one app, an entry without an `id`, `name` or `path`, two entries
#' with one id, and native apps of one language with different runtime
#' strategies.
#'
#' @param config List. The suite configuration, with its paths resolved.
#' @param verbose Logical. Whether to print the result.
#' @return A list of the `errors`, `warnings` and `info` found.
#' @keywords internal
check_suite_config <- function(config, verbose) {
  errs <- Filter(Negate(is.null), list(
    catch_error(check_suite_size(config)),
    catch_error(validate_suite_entries(config$apps)),
    catch_error(validate_suite_strategies(config$apps, config))
  ))
  errors <- vapply(errs, conditionMessage, character(1))
  if (verbose) {
    if (length(errors) == 0) {
      cli::cli_alert_success("Suite: {.field apps} valid")
    }
    for (msg in errors) cli::cli_alert_danger("Suite: {msg}")
  }
  list(errors = errors, warnings = character(0), info = character(0))
}

#' Check each app of a suite for [app_check()]
#'
#' Checks each app whose `apps` entry gives a `path`, in its own folder with
#' its own type and runtime strategy: its structure, the runtime and tooling
#' it needs, and its dependencies, which are resolved as [export()] resolves
#' them for a suite. An entry without an `id` gets no dependency check, since
#' that needs the id; [check_suite_config()] reports the missing id. The
#' bundled Python apps must not pin one package to different versions.
#'
#' @param appdir Character. The suite root.
#' @param suite_type Character. The suite's default app type.
#' @param config List. The suite configuration, with its paths resolved and
#'   `build.runtime_strategy` set to the suite's default strategy.
#' @param verbose Logical. Whether to print the result.
#' @param platform Character or `NULL`. The first target platform, as for
#'   [check_app_dependencies()].
#' @return A list of the `errors`, `warnings` and `info` found, each starting
#'   with "App" and the app's id, and `apps`, each app's own result, named by
#'   id.
#' @keywords internal
check_suite_apps <- function(appdir, suite_type, config, verbose, platform = NULL) {
  found <- list(errors = character(0), warnings = character(0),
                info = character(0), apps = list())

  # Each app's type, strategy and resolved dependencies, for the pin check.
  types <- strategies <- rep(NA_character_, length(config$apps))
  resolved <- vector("list", length(config$apps))
  for (i in seq_along(config$apps)) {
    entry <- config$apps[[i]]
    # check_suite_config() reports an entry without a path.
    if (!is.list(entry) || !is.character(entry$path) || !nzchar(entry$path)) next
    has_id <- is.character(entry$id) && length(entry$id) == 1 && nzchar(entry$id)
    id <- if (has_id) entry$id else paste("entry", i)
    path <- resolve_config_path(entry$path, appdir)
    app_type <- types[[i]] <- resolve_app_type(entry, config)
    runtime_strategy <- strategies[[i]] <- resolve_app_strategy(entry, config)

    if (verbose) {
      cli::cli_h2("App: {id}")
      cli::cli_alert_info("Type: {.val {app_type}}")
      cli::cli_alert_info("Runtime strategy: {.val {runtime_strategy}}")
    }

    if (!fs::dir_exists(path)) {
      if (verbose) cli::cli_alert_danger("App directory does not exist: {.path {path}}")
      parts <- list(list(errors = paste0("App directory does not exist: ", path)))
    } else {
      parts <- list(
        check_app_structure(path, app_type, verbose),
        check_app_runtime(app_type, runtime_strategy, config, verbose)
      )
      # The dependencies are resolved for this app alone, as export()
      # resolves them within the suite, which needs the app's id.
      # check_suite_config() reports an entry without one.
      if (has_id) {
        one <- config
        one$apps <- list(entry)
        parts[[3]] <- check_app_dependencies(
          path, app_type, runtime_strategy, config, verbose,
          resolve = function() {
            resolve_suite_dependencies(appdir, suite_type, one, verbose = FALSE,
                                       platform = platform)[[1]]
          }
        )
        resolved[i] <- list(parts[[3]]$deps)
      }
    }

    own <- list(
      type = app_type,
      runtime_strategy = runtime_strategy,
      pass = TRUE,
      errors = unlist(lapply(parts, `[[`, "errors")) %||% character(0),
      warnings = unlist(lapply(parts, `[[`, "warnings")) %||% character(0),
      info = unlist(lapply(parts, `[[`, "info")) %||% character(0)
    )
    own$pass <- length(own$errors) == 0
    found$apps <- c(found$apps, stats::setNames(list(own), id))
    prefix <- paste0("App ", id, ": ")
    for (kind in c("errors", "warnings", "info")) {
      if (length(own[[kind]]) > 0) {
        found[[kind]] <- c(found[[kind]], paste0(prefix, own[[kind]]))
      }
    }
  }

  # export() stops when the bundled Python apps pin one package to different
  # versions, since they share one library.
  err <- catch_error(check_py_pin_conflicts(
    suite_py_pin_specs(config$apps, resolved, types, strategies)
  ))
  if (!is.null(err)) {
    found$errors <- c(found$errors, conditionMessage(err))
    if (verbose) cli::cli_alert_danger("Suite: {conditionMessage(err)}")
  }

  found
}

#' Evaluate an expression and return its error
#'
#' Lets each check in [app_check()] record a failure in its own results.
#'
#' @param expr An expression, evaluated in the calling function's
#'   environment.
#' @return `NULL` when `expr` finishes without an error, otherwise the error
#'   condition.
#' @keywords internal
catch_error <- function(expr) {
  tryCatch({
    expr
    NULL
  }, error = identity)
}

#' Evaluate an expression, collecting its warnings and error
#'
#' Records every warning `expr` gives, in order, and lets it carry on, so
#' [app_check()] can report each one, and [query_sysreqs()] can read the
#' warnings of a download without showing them. An error ends the evaluation;
#' the warnings given before it are kept.
#'
#' @param expr An expression, evaluated in the calling function's
#'   environment.
#' @return A list with `value`, the value of `expr` or `NULL` after an error,
#'   `error`, the error condition or `NULL`, and `warnings`, the messages of
#'   the warnings given.
#' @keywords internal
catch_conditions <- function(expr) {
  # A calling handler cannot return values to the caller, so the warnings
  # go into a field of this local environment.
  collected <- new.env(parent = emptyenv())
  collected$warnings <- character(0)
  result <- tryCatch(
    list(
      value = withCallingHandlers(expr, warning = function(w) {
        collected$warnings <- c(collected$warnings, conditionMessage(w))
        invokeRestart("muffleWarning")
      }),
      error = NULL
    ),
    error = function(e) list(value = NULL, error = e)
  )
  c(result, list(warnings = collected$warnings))
}

#' Build the Whisker template variable list for the shared shell
#'
#' Constructs the named list passed to `whisker::whisker.render()` when
#' assembling the Electron app. Kept separate from `process_templates()`
#' so the variable construction is testable independently.
#'
#' Most variables here correspond to a `{{...}}` placeholder in
#' `inst/electron/shared/main.js`, `lifecycle.html`, or `launcher.html`.
#' The list is a superset: some entries are serialized into
#' `backend_config_json` (and consumed by the backend modules rather than a
#' template) or are reserved for future placeholders. Adding a new
#' placeholder requires adding it here.
#'
#' A configuration string that a template's JavaScript (`main.js` or an
#' inline `<script>` in an HTML template) places inside a single-quoted
#' literal also has an escaped `*_js` entry (see [js_str()]), which the
#' template renders with a triple mustache, as in `'{{{app_name_js}}}'`.
#' JSON inlined into a script is built with [json_for_script()]. The plain
#' entries are HTML-escaped by a double mustache and belong in HTML markup.
#'
#' The pages' colours and font reach them only as `theme_css` and
#' `launcher_theme_css`, one `--se-<name>: <value>;` line per entry, which
#' each page places unescaped in its `:root` rule. Every value in them is a
#' parsed hex colour, a CSS colour checked by `css_color()`, or a font list
#' checked by `brand_font_stack()`.
#'
#' @param app_name Character. Display name of the app.
#' @param app_slug Character. Path-safe slug derived from app_name.
#' @param app_type Character. `"r-shiny"` or `"py-shiny"`.
#' @param runtime_strategy Character. Resolved runtime strategy.
#' @param icon Character path to icon file, or NULL.
#' @param backend_module Character. Resolved backend filename
#'   (e.g., "native-r.js").
#' @param brand List or NULL. Parsed `_brand.yml` contents if present.
#' @param config List. Effective merged configuration.
#' @param is_multi_app Logical.
#' @param apps_manifest List or NULL. Multi-app manifest entries.
#' @return Named list suitable for Whisker rendering.
#' @keywords internal
generate_template_variables <- function(app_name, app_slug, app_type,
                                        runtime_strategy, icon,
                                        backend_module, brand, config,
                                        is_multi_app = FALSE,
                                        apps_manifest = NULL) {
  backend_config <- list(
    runtime_strategy = runtime_strategy,
    app_type = app_type,
    app_slug = app_slug,
    prompt_before_install = config$lifecycle$prompt_before_install %||%
      SHINYELECTRON_DEFAULTS$lifecycle$prompt_before_install,
    prompt_runtime_version = config$lifecycle$prompt_runtime_version %||%
      SHINYELECTRON_DEFAULTS$lifecycle$prompt_runtime_version,
    startup_timeout = lifecycle_timeout(config, "startup_timeout")
  )

  # The container backend reads its image/engine/volume settings from the
  # inlined backend config (see inst/electron/backends/container.js); fold
  # them in here so `_shinyelectron.yml` container settings reach runtime.
  if (identical(runtime_strategy, "container")) {
    backend_config <- c(backend_config, generate_container_config(config, app_type = app_type))
  }

  # Drop NULL entries: jsonlite serializes a NULL element as an empty object
  # ({}), which the JS side would read as a truthy value (e.g. an unset
  # container_image becoming {} instead of being absent).
  backend_config <- Filter(Negate(is.null), backend_config)

  # The About dialog shows the app metadata; its Visit Website button opens
  # the homepage, and its Email button writes to the author's email.
  metadata <- app_metadata(config)

  # Config strings that main.js or the lifecycle page script places inside
  # single-quoted JavaScript literals. Each one also gets a js_str()-escaped
  # `*_js` entry below.
  app_version <- config$app$version %||% SHINYELECTRON_DEFAULTS$app_version
  tray_tooltip <- config$tray$tooltip %||% app_name
  # copy_brand_assets() copies the app icon to icon_asset_path(), which keeps
  # its extension in lower case (icon.ico, icon.icns or icon.png).
  icon_file <- if (!is.null(icon)) basename(icon_asset_path(icon))
  # The tray shows tray.icon, which copy_brand_assets() copies to
  # assets/<tray_icon_file()>, or else the app icon. main.js joins the name
  # under assets/, so the template carries only the file name.
  tray_icon <- if (!is.null(config$tray$icon)) {
    tray_icon_file(config$tray$icon, icon)
  } else {
    icon_file
  }
  help_url <- config$menu$help_url %||% ""
  log_level <- config$app$log_level %||% SHINYELECTRON_DEFAULTS$logging$log_level
  log_dir <- config$app$log_dir %||% ""
  theme_vars <- shell_theme_vars(brand, config)

  list(
    app_name = app_name,
    app_name_js = js_str(app_name),
    app_slug = app_slug,
    app_type = app_type,
    app_version = app_version,
    app_version_js = js_str(app_version),

    # About dialog metadata. main.js renders each value only when its flag
    # is set, so a blank setting leaves out its line or button.
    app_description_js = js_str(metadata$description),
    has_app_description = is_nonempty_string(metadata$description),
    app_author_js = js_str(metadata$author$name),
    has_app_author = is_nonempty_string(metadata$author$name),
    app_email_js = js_str(metadata$author$email),
    has_app_email = is_nonempty_string(metadata$author$email),
    app_homepage_js = js_str(metadata$homepage),
    has_app_homepage = is_nonempty_string(metadata$homepage),
    app_copyright_js = js_str(metadata$copyright),
    has_app_copyright = is_nonempty_string(metadata$copyright),
    # The native About panel's credits hold the description and the author.
    has_about_credits = is_nonempty_string(metadata$description) ||
      is_nonempty_string(metadata$author$name),
    has_icon = !is.null(icon),
    # Carry the real file name so the BrowserWindow icon path is not broken.
    icon_file = icon_file %||% "icon.png",
    window_width = config$window$width %||% SHINYELECTRON_DEFAULTS$window_width,
    window_height = config$window$height %||% SHINYELECTRON_DEFAULTS$window_height,
    server_port = config$server$port %||% SHINYELECTRON_DEFAULTS$server_port,
    backend_module = backend_module,
    backend_config_json = json_for_script(backend_config),

    # The pages' colours and font, as CSS custom properties: the startup page's
    # from _brand.yml and the splash and preloader settings, the launcher's
    # from _brand.yml alone.
    theme_css = theme_css_vars(theme_vars),
    launcher_theme_css = theme_css_vars(brand_theme(brand)),
    app_name_initial = substr(app_name, 1, 1),

    # Lifecycle
    shutdown_timeout = lifecycle_timeout(config, "shutdown_timeout"),

    # System tray
    tray_enabled = config$tray$enabled %||% SHINYELECTRON_DEFAULTS$tray$enabled,
    minimize_to_tray = config$tray$minimize_to_tray %||% SHINYELECTRON_DEFAULTS$tray$minimize_to_tray,
    close_to_tray = config$tray$close_to_tray %||% SHINYELECTRON_DEFAULTS$tray$close_to_tray,
    tray_tooltip = tray_tooltip,
    tray_tooltip_js = js_str(tray_tooltip),
    has_tray_icon = !is.null(tray_icon),
    tray_icon = tray_icon,
    tray_icon_js = js_str(tray_icon),

    # Menus
    menu_enabled = config$menu$enabled %||% SHINYELECTRON_DEFAULTS$menu$enabled,
    menu_template = config$menu$template %||% SHINYELECTRON_DEFAULTS$menu$template,
    menu_minimal = identical(config$menu$template %||% "default", "minimal"),
    show_dev_tools = config$menu$show_dev_tools %||% SHINYELECTRON_DEFAULTS$menu$show_dev_tools,
    help_url = help_url,
    help_url_js = js_str(help_url),
    # whisker renders a section for "", so gate Help > Documentation on a
    # real URL rather than on the value itself.
    has_help_url = is_nonempty_string(config$menu$help_url),

    # Auto-updates. isTRUE() is the test generate_package_json() uses to add
    # the updater dependency, so main.js loads the updater only when it ships.
    updates_enabled = isTRUE(config$updates$enabled),
    update_provider = config$updates$provider %||% SHINYELECTRON_DEFAULTS$updates$provider,
    check_on_startup = config$updates$check_on_startup %||% SHINYELECTRON_DEFAULTS$updates$check_on_startup,
    auto_download = config$updates$auto_download %||% SHINYELECTRON_DEFAULTS$updates$auto_download,
    auto_install = config$updates$auto_install %||% SHINYELECTRON_DEFAULTS$updates$auto_install,
    update_owner = config$updates$github$owner %||% "",
    update_repo = config$updates$github$repo %||% "",

    # Splash screen
    splash_enabled = config$splash$enabled %||% SHINYELECTRON_DEFAULTS$splash$enabled,
    splash_duration = config$splash$duration %||% SHINYELECTRON_DEFAULTS$splash$duration,
    splash_text = config$splash$text %||% SHINYELECTRON_DEFAULTS$splash$text,
    has_splash_image = !is.null(config$splash$image),
    splash_image = if (!is.null(config$splash$image)) "assets/splash-image.png" else "",

    # Preloader
    preloader_style = config$preloader$style %||% SHINYELECTRON_DEFAULTS$preloader$style,
    preloader_style_spinner = identical(config$preloader$style %||% "spinner", "spinner"),
    preloader_style_bar = identical(config$preloader$style %||% "spinner", "bar"),
    preloader_style_dots = identical(config$preloader$style %||% "spinner", "dots"),
    preloader_message = config$preloader$message %||% SHINYELECTRON_DEFAULTS$preloader$message,

    # Custom lifecycle HTML
    has_custom_splash = !is.null(config$lifecycle$custom_splash_html),
    custom_splash_html = config$lifecycle$custom_splash_html %||% "",
    has_custom_error = !is.null(config$lifecycle$custom_error_html),
    custom_error_html = config$lifecycle$custom_error_html %||% "",

    # Logging
    log_level = log_level,
    log_level_js = js_str(log_level),
    has_log_dir = !is.null(config$app$log_dir),
    log_dir = log_dir,
    log_dir_js = js_str(log_dir),

    # Multi-app
    is_multi_app = is_multi_app,
    apps_json = if (is_multi_app) json_for_script(apps_manifest) else "[]",
    # Each suite app's startup colours by app id, which the startup page picks
    # from by the ?app= in its address.
    app_themes_json = if (is_multi_app) json_for_script(app_themes(apps_manifest)) else "{}"
  )
}

#' Escape a value for a single-quoted JavaScript string literal
#'
#' Rendered templates place configuration strings between single quotes in
#' JavaScript, both in `main.js` and in the inline `<script>` of
#' `lifecycle.html`, as in `title: 'Close {{{app_name_js}}}'`. This escapes
#' backslashes and then single quotes, turns carriage returns and line feeds
#' into spaces, and writes U+2028, U+2029, and every `<` as escape sequences
#' (`<` becomes `\u003C`). No value can then end the literal early, change
#' its meaning (a Windows path keeps its backslashes), or end or disturb an
#' HTML `<script>` block. Double quotes are left alone, so use the result
#' only inside single quotes.
#'
#' Render the result with a triple mustache (`{{{name_js}}}`). A double
#' mustache would HTML-escape it again and turn `&` into `&amp;`. HTML
#' markup, such as the page title in `lifecycle.html`, keeps the double
#' mustache.
#'
#' @param x A character vector, a non-character scalar (coerced with
#'   [as.character()], such as a version that YAML read as a number), or
#'   `NULL`.
#' @return A character vector, or `NULL` when `x` is `NULL`.
#' @keywords internal
js_str <- function(x) {
  if (is.null(x)) return(NULL)
  if (!is.character(x) && length(x) == 1L) x <- as.character(x)
  x <- gsub("\\", "\\\\", x, fixed = TRUE)
  x <- gsub("'", "\\'", x, fixed = TRUE)
  x <- gsub("\r", " ", x, fixed = TRUE)
  x <- gsub("\n", " ", x, fixed = TRUE)
  x <- gsub("\u2028", "\\u2028", x, fixed = TRUE)
  x <- gsub("\u2029", "\\u2029", x, fixed = TRUE)
  x <- gsub("<", "\\u003C", x, fixed = TRUE)
  x
}

#' Serialize a value as JSON to inline in a script
#'
#' JSON from [jsonlite::toJSON()] is a valid JavaScript expression, but a
#' string in it that contains `<!--` followed by `<script` can stop the HTML
#' parser from ending the surrounding `<script>` block at its closing tag. This
#' writes every `<` as `\u003C`, and U+2028 and U+2029 as escape sequences,
#' so the JSON stays valid and keeps its value. Templates use it for every
#' JSON value they inline into script code, such as
#' `var apps = {{{apps_json}}};` in `launcher.html` and the backend config in
#' `main.js`.
#'
#' @param x Value to serialize (with `auto_unbox = TRUE`).
#' @return A single string of JSON.
#' @keywords internal
json_for_script <- function(x) {
  json <- as.character(jsonlite::toJSON(x, auto_unbox = TRUE))
  json <- gsub("<", "\\u003C", json, fixed = TRUE)
  json <- gsub("\u2028", "\\u2028", json, fixed = TRUE)
  gsub("\u2029", "\\u2029", json, fixed = TRUE)
}

#' Test for a single non-empty string
#'
#' Template flags use this so an optional setting renders only when it holds
#' real text: `NULL`, `""`, `NA`, and non-character values all count as unset.
#'
#' @param x Value to test.
#' @return `TRUE` or `FALSE`.
#' @keywords internal
is_nonempty_string <- function(x) {
  is.character(x) && length(x) == 1L && !is.na(x) && nzchar(x)
}

# The theme of each app in a suite's manifest, by app id. An app without one
# is left out, and the startup page keeps the suite's colours for it.
app_themes <- function(apps_manifest) {
  themed <- Filter(function(a) !is.null(a$theme), apps_manifest)
  stats::setNames(lapply(themed, `[[`, "theme"), vapply(themed, `[[`, character(1), "id"))
}

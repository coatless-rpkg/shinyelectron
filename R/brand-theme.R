# Colours and font for the shell's own pages (the launcher and the startup,
# progress, error and shutdown screens), worked out from a _brand.yml.

#' The shell's colours without a brand
#'
#' These are the exact colours the launcher and startup screens have always
#' used, so a project without a `_brand.yml` looks as it did.
#'
#' @keywords internal
#' @noRd
SHELL_THEME_DEFAULT <- list(
  background = "#f8fafc",
  foreground = "#1e293b",
  muted = "#64748b",
  subtle = "#94a3b8",
  surface = "#ffffff",
  tag = "#f1f5f9",
  border = "#e2e8f0",
  border_strong = "#cbd5e1",
  fg_soft = "#475569",
  primary = "#2563eb",
  on_primary = "#ffffff",
  error_title = "#991b1b",
  error_text = "#7f1d1d",
  error_surface = "#fee2e2",
  warning_text = "#92400e",
  warning_surface = "#fef3c7",
  font = "system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
)

# The text colours offered on primary-coloured buttons and badges.
ON_PRIMARY_CHOICES <- c("#ffffff", "#111827")

# Font names that already are system fonts: a preset naming one of these adds
# nothing to the stack.
SYSTEM_FONT_NAMES <- c(
  "system-ui", "-apple-system", "BlinkMacSystemFont", "sans-serif", "serif",
  "monospace", "Segoe UI"
)

# Preset colours read from bslib, by preset name, for the whole R session. A
# preset that could not be read is stored as FALSE, so its message shows once.
brand_preset_cache <- new.env(parent = emptyenv())

#' Read a brand colour as `#rrggbb`
#'
#' @param x A colour from a brand: `#rgb`, `#rrggbb`, `#rrggbbaa` (the alpha is
#'   dropped) or a colour name R knows.
#' @return A lower-case `"#rrggbb"` string, or `NULL` for anything else, so a
#'   brand value never reaches a page unless it is a plain colour.
#' @keywords internal
#' @noRd
parse_brand_color <- function(x) {
  if (!is.character(x) || length(x) != 1L || is.na(x)) return(NULL)
  x <- trimws(x)
  if (grepl("^#[0-9A-Fa-f]{3}$", x)) {
    digits <- strsplit(substring(x, 2), "")[[1]]
    return(tolower(paste0("#", paste(rep(digits, each = 2), collapse = ""))))
  }
  if (grepl("^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$", x)) {
    return(tolower(substr(x, 1, 7)))
  }
  if (grepl("^[A-Za-z]+$", x) && tolower(x) %in% grDevices::colors()) {
    rgb <- grDevices::col2rgb(x)
    return(tolower(grDevices::rgb(rgb[1], rgb[2], rgb[3], maxColorValue = 255)))
  }
  NULL
}

hex_to_rgb <- function(hex) {
  strtoi(substring(hex, c(2, 4, 6), c(3, 5, 7)), 16L)
}

#' Blend two colours
#'
#' @param a,b Colours as `"#rrggbb"`.
#' @param amount How far to go from `a` toward `b`, from 0 to 1.
#' @return The blend as `"#rrggbb"`.
#' @keywords internal
#' @noRd
mix_colors <- function(a, b, amount) {
  rgb <- round(hex_to_rgb(a) * (1 - amount) + hex_to_rgb(b) * amount)
  tolower(grDevices::rgb(rgb[1], rgb[2], rgb[3], maxColorValue = 255))
}

relative_luminance <- function(hex) {
  channel <- hex_to_rgb(hex) / 255
  linear <- ifelse(channel <= 0.04045, channel / 12.92, ((channel + 0.055) / 1.055)^2.4)
  sum(c(0.2126, 0.7152, 0.0722) * linear)
}

#' Contrast between two colours, as WCAG 2 defines it
#'
#' @param a,b Colours as `"#rrggbb"`.
#' @return A ratio from 1 to 21.
#' @keywords internal
#' @noRd
contrast_ratio <- function(a, b) {
  lum <- sort(c(relative_luminance(a), relative_luminance(b)), decreasing = TRUE)
  (lum[1] + 0.05) / (lum[2] + 0.05)
}

# The one of `choices` with the most contrast against `color`.
best_contrast <- function(color, choices) {
  ratios <- vapply(choices, contrast_ratio, numeric(1), b = color)
  choices[[which.max(ratios)]]
}

is_dark_color <- function(color) {
  identical(best_contrast(color, c("#ffffff", "#000000")), "#ffffff")
}

# The least blend of `fg` into `bg`, starting at `from`, that reaches `ratio`
# against every colour in `against`; `fg` itself when none does.
readable_blend <- function(bg, fg, from, ratio, against) {
  for (amount in seq(from, 1, by = 0.05)) {
    color <- mix_colors(bg, fg, amount)
    if (all(vapply(against, contrast_ratio, numeric(1), b = color) >= ratio)) {
      return(color)
    }
  }
  fg
}

bslib_installed <- function() requireNamespace("bslib", quietly = TRUE)

#' Read a Bootswatch preset's colours and font from bslib
#'
#' @param preset A preset name, such as `"darkly"`.
#' @return `list(background, foreground, primary, font)`, or `NULL` when bslib
#'   is not installed or does not know the name. `font` is `NULL` when the
#'   preset uses the system font.
#' @keywords internal
#' @noRd
brand_preset_colors <- function(preset) {
  cached <- brand_preset_cache[[preset]]
  if (!is.null(cached)) return(if (isFALSE(cached)) NULL else cached)

  colors <- read_bslib_preset(preset)
  assign(preset, colors %||% FALSE, envir = brand_preset_cache)
  colors
}

read_bslib_preset <- function(preset) {
  if (!bslib_installed()) {
    cli::cli_inform(c(
      "i" = "Ignoring the {.val {preset}} theme in {.file _brand.yml}: the shell
             reads its colours from the {.pkg bslib} package, which is not installed."
    ))
    return(NULL)
  }
  vars <- tryCatch(
    bslib::bs_get_variables(
      bslib::bs_theme(preset = preset),
      c("body-bg", "body-color", "primary", "font-family-sans-serif")
    ),
    error = function(e) NULL
  )
  if (is.null(vars)) {
    cli::cli_inform(c(
      "i" = "Ignoring the {.val {preset}} theme in {.file _brand.yml}: {.pkg bslib}
             does not know a theme by that name."
    ))
    return(NULL)
  }
  first_font <- gsub("^[\"' ]+|[\"' ]+$", "", strsplit(vars[["font-family-sans-serif"]], ",")[[1]][1])
  list(
    background = parse_brand_color(vars[["body-bg"]]),
    foreground = parse_brand_color(vars[["body-color"]]),
    primary = parse_brand_color(vars[["primary"]]),
    font = if (!is.na(first_font) && !first_font %in% SYSTEM_FONT_NAMES) first_font
  )
}

#' The font list for a brand's base font
#'
#' @param family The `typography.base` value of a brand: a family name, or a
#'   list with `family`.
#' @return The family, quoted, then today's system fonts; today's system fonts
#'   alone when the family is missing or is not a plain font name.
#' @keywords internal
#' @noRd
brand_font_stack <- function(family) {
  if (is.list(family)) family <- family$family
  if (!is.character(family) || length(family) != 1L || is.na(family) ||
      !grepl("^[A-Za-z0-9 ._-]+$", family)) {
    return(SHELL_THEME_DEFAULT$font)
  }
  paste0("\"", trimws(family), "\", ", SHELL_THEME_DEFAULT$font)
}

#' The shell's colours and font for a brand
#'
#' Reads `color.background`, `color.foreground`, `color.primary` and
#' `typography.base` from a brand. A Bootswatch theme named under
#' `defaults: shiny: theme: preset` fills what those leave out. Without a
#' background or foreground, the neutral colours stay as they are today;
#' with one, the others are blended from it so that text stays readable on a
#' dark or a light brand.
#'
#' @param brand A parsed `_brand.yml`, after [resolve_brand_palette()], or
#'   `NULL`.
#' @return A list with the names of `SHELL_THEME_DEFAULT`.
#' @keywords internal
#' @noRd
brand_theme <- function(brand) {
  if (!is.list(brand)) brand <- list()
  color <- if (is.list(brand$color)) brand$color else list()
  bg <- parse_brand_color(color$background)
  fg <- parse_brand_color(color$foreground)
  primary <- parse_brand_color(color$primary)
  family <- brand$typography$base

  preset <- brand$defaults$shiny$theme$preset
  if (is.character(preset) && length(preset) == 1L && !is.na(preset) && nzchar(preset)) {
    filled <- brand_preset_colors(preset)
    bg <- bg %||% filled$background
    fg <- fg %||% filled$foreground
    primary <- primary %||% filled$primary
    family <- family %||% filled$font
  }

  theme <- SHELL_THEME_DEFAULT
  theme$primary <- primary %||% theme$primary
  theme$on_primary <- best_contrast(theme$primary, ON_PRIMARY_CHOICES)
  theme$font <- brand_font_stack(family)
  if (is.null(bg) && is.null(fg)) return(theme)

  bg <- bg %||% best_contrast(fg, c(SHELL_THEME_DEFAULT$background, SHELL_THEME_DEFAULT$foreground))
  fg <- fg %||% best_contrast(bg, c(SHELL_THEME_DEFAULT$background, SHELL_THEME_DEFAULT$foreground))
  surface <- mix_colors(bg, fg, 0.06)

  theme$background <- bg
  theme$foreground <- fg
  theme$surface <- surface
  theme$tag <- mix_colors(bg, fg, 0.10)
  theme$border <- mix_colors(bg, fg, 0.16)
  theme$border_strong <- mix_colors(bg, fg, 0.28)
  theme$subtle <- readable_blend(bg, fg, 0.50, 3, bg)
  theme$muted <- readable_blend(bg, fg, 0.70, 4.5, c(bg, surface))
  theme$fg_soft <- mix_colors(bg, fg, 0.85)

  if (is_dark_color(bg)) {
    theme$error_title <- "#fca5a5"
    theme$error_text <- "#fecaca"
    theme$error_surface <- mix_colors(bg, "#ef4444", 0.18)
    theme$warning_text <- "#fde68a"
    theme$warning_surface <- mix_colors(bg, "#f59e0b", 0.18)
  }
  theme
}

# A colour the developer set in _shinyelectron.yml (splash or preloader). It
# may be any CSS value, such as rgb() or a url() with a colour, as the docs
# allow; anything that could end the declaration or the <style> block is
# dropped.
config_css_value <- function(x) {
  if (!is.character(x) || length(x) != 1L || is.na(x)) return(NULL)
  x <- trimws(x)
  if (!nzchar(x) || grepl("[<>{};\\\\\n\r]", x)) return(NULL)
  x
}

#' Everything the shell's pages style themselves with
#'
#' @param brand A parsed `_brand.yml`, or `NULL`.
#' @param config The app's configuration, for its `splash` and `preloader`
#'   settings, which win over the brand.
#' @return The entries of `brand_theme()` plus `splash_background`,
#'   `preloader_background` and `splash_text`.
#' @keywords internal
#' @noRd
shell_theme_vars <- function(brand, config) {
  theme <- brand_theme(brand)
  # The config is merged with the defaults, so the default text colour means
  # that none was set.
  default_text <- SHINYELECTRON_DEFAULTS$splash$text_color
  text_color <- config$splash$text_color
  splash_text <- if (!identical(text_color, default_text)) config_css_value(text_color)
  if (is.null(splash_text)) {
    unbranded <- identical(theme$background, SHELL_THEME_DEFAULT$background) &&
      identical(theme$foreground, SHELL_THEME_DEFAULT$foreground)
    splash_text <- if (unbranded) default_text else theme$muted
  }
  c(theme, list(
    splash_background = config_css_value(config$splash$background) %||% theme$background,
    preloader_background = config_css_value(config$preloader$background) %||% theme$background,
    splash_text = splash_text
  ))
}

#' Write a theme as CSS custom properties
#'
#' @param vars A named list of CSS values, such as `shell_theme_vars()` gives.
#' @return One `--se-<name>: <value>;` line per entry, with `_` in a name
#'   written as `-`.
#' @keywords internal
#' @noRd
theme_css_vars <- function(vars) {
  paste0("--se-", gsub("_", "-", names(vars)), ": ", unlist(vars), ";", collapse = "\n")
}

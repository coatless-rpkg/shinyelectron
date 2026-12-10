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

# `color` itself when it reaches `ratio` against every colour in `against`,
# else the least blend of it toward `target` that does; `target` when none
# does.
readable_toward <- function(color, target, ratio, against) {
  for (amount in seq(0, 1, by = 0.05)) {
    blended <- mix_colors(color, target, amount)
    if (all(vapply(against, contrast_ratio, numeric(1), b = blended) >= ratio)) {
      return(blended)
    }
  }
  target
}

# White or black, whichever contrasts more with `color`: one of them always
# reaches 4.5:1.
extreme_on <- function(color) best_contrast(color, c("#ffffff", "#000000"))

# Text for a background: today's slate text or off-white when it reads,
# else white or black.
readable_text_on <- function(bg) {
  text <- best_contrast(bg, c(SHELL_THEME_DEFAULT$background, SHELL_THEME_DEFAULT$foreground))
  if (contrast_ratio(text, bg) >= 4.5) text else extreme_on(bg)
}

# `x[[name]]` for each name in turn, or NULL as soon as a step is not a list,
# so a misshapen _brand.yml reads as one that leaves the value out.
pluck_list <- function(x, ...) {
  for (name in c(...)) {
    if (!is.list(x)) return(NULL)
    x <- x[[name]]
  }
  x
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
  # A theme left out because bslib was missing is read again once bslib is
  # installed, without restarting R.
  if (identical(cached, "no bslib") && bslib_installed()) cached <- NULL
  if (!is.null(cached)) return(if (is.list(cached)) cached)

  colors <- read_bslib_preset(preset)
  assign(preset, colors %||% if (bslib_installed()) FALSE else "no bslib",
         envir = brand_preset_cache)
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
  bg <- parse_brand_color(pluck_list(brand, "color", "background"))
  fg <- parse_brand_color(pluck_list(brand, "color", "foreground"))
  primary <- parse_brand_color(pluck_list(brand, "color", "primary"))
  family <- pluck_list(brand, "typography", "base")

  preset <- pluck_list(brand, "defaults", "shiny", "theme", "preset")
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

  bg <- bg %||% readable_text_on(fg)
  fg <- fg %||% readable_text_on(bg)
  c(theme_colors(bg, fg, theme$primary), list(font = theme$font))
}

#' The shell's colours for a background and text colour
#'
#' The cards, borders and grey text are blended from the two. Error and
#' warning text, and the secondary button's label, start from today's colours
#' and move toward white or black until they read at 4.5:1, so they stay
#' readable on a mid-tone background too.
#'
#' @param bg,fg,primary Colours as `"#rrggbb"`.
#' @return A list with the names of `SHELL_THEME_DEFAULT` but `font`.
#' @keywords internal
#' @noRd
theme_colors <- function(bg, fg, primary) {
  dark <- is_dark_color(bg)
  surface <- mix_colors(bg, fg, 0.06)
  border <- mix_colors(bg, fg, 0.16)
  error_surface <- if (dark) mix_colors(bg, "#ef4444", 0.18) else SHELL_THEME_DEFAULT$error_surface
  warning_surface <- if (dark) mix_colors(bg, "#f59e0b", 0.18) else SHELL_THEME_DEFAULT$warning_surface
  list(
    background = bg,
    foreground = fg,
    muted = readable_blend(bg, fg, 0.70, 4.5, c(bg, surface)),
    subtle = readable_blend(bg, fg, 0.50, 3, bg),
    surface = surface,
    tag = mix_colors(bg, fg, 0.10),
    border = border,
    border_strong = mix_colors(bg, fg, 0.28),
    fg_soft = readable_toward(mix_colors(bg, fg, 0.85), extreme_on(border), 4.5, border),
    primary = primary,
    on_primary = best_contrast(primary, ON_PRIMARY_CHOICES),
    error_title = readable_toward(if (dark) "#fca5a5" else "#991b1b", extreme_on(bg), 4.5, bg),
    error_text = readable_toward(if (dark) "#fecaca" else "#7f1d1d", extreme_on(bg), 4.5,
                                 c(bg, error_surface)),
    error_surface = error_surface,
    warning_text = readable_toward(if (dark) "#fde68a" else "#92400e", extreme_on(warning_surface),
                                   4.5, warning_surface),
    warning_surface = warning_surface
  )
}

# The CSS colour functions a splash or preloader setting may use. Inside the
# parentheses only letters, digits, spaces and . , % / + - are allowed, so a
# value can neither leave its declaration nor open a comment or a string.
CSS_COLOR_FUNCTION <- "^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\([-+0-9A-Za-z.,%/ ]*\\)$"

#' Read a splash or preloader colour from _shinyelectron.yml
#'
#' @param x The value as written: a hex colour, a colour name, or one CSS
#'   colour function such as `rgb(26, 26, 46)`. A trailing `;` is dropped.
#' @return The colour as written, or `NULL` for anything else.
#' @keywords internal
#' @noRd
css_color <- function(x) {
  if (!is.character(x) || length(x) != 1L || is.na(x)) return(NULL)
  value <- trimws(sub(";+\\s*$", "", trimws(x)))
  if (!is.null(parse_brand_color(value)) || grepl("^[A-Za-z]+$", value) ||
      grepl(CSS_COLOR_FUNCTION, value)) {
    return(value)
  }
  NULL
}

#' Everything the startup page styles itself with
#'
#' The splash and preloader settings win over the brand. When the brand's
#' text does not read on one of their colours, that part of the page gets
#' text colours worked out for it instead.
#'
#' @param brand A parsed `_brand.yml`, or `NULL`.
#' @param config The app's configuration, for its `splash` and `preloader`
#'   settings.
#' @return The entries of `brand_theme()`, for the screens after the splash,
#'   plus `splash_background`, `splash_foreground`, `preloader_background` and
#'   `splash_text`.
#' @keywords internal
#' @noRd
shell_theme_vars <- function(brand, config) {
  base <- brand_theme(brand)
  theme <- base

  # Every screen after the splash sits on the preloader's background.
  preloader_bg <- css_color(config$preloader$background)
  preloader_hex <- parse_brand_color(preloader_bg)
  if (!is.null(preloader_hex) && contrast_ratio(base$foreground, preloader_hex) < 4.5) {
    theme <- c(theme_colors(preloader_hex, readable_text_on(preloader_hex), base$primary),
               list(font = base$font))
  }

  splash_bg <- css_color(config$splash$background) %||% base$background
  splash_hex <- parse_brand_color(splash_bg)
  splash_fg <- if (is.null(splash_hex) || contrast_ratio(base$foreground, splash_hex) >= 4.5) {
    base$foreground
  } else {
    readable_text_on(splash_hex)
  }

  # The config is merged with the defaults, so the default text colour means
  # that none was set.
  default_text <- SHINYELECTRON_DEFAULTS$splash$text_color
  text_color <- config$splash$text_color
  splash_text <- if (!identical(text_color, default_text)) css_color(text_color)
  if (is.null(splash_text)) {
    unbranded <- identical(base$background, SHELL_THEME_DEFAULT$background) &&
      identical(base$foreground, SHELL_THEME_DEFAULT$foreground)
    splash_text <- if (unbranded && (is.null(splash_hex) || contrast_ratio(default_text, splash_hex) >= 4.5)) {
      default_text
    } else if (is.null(splash_hex) || identical(splash_hex, base$background)) {
      base$muted
    } else {
      readable_blend(splash_hex, splash_fg, 0.70, 4.5, splash_hex)
    }
  }

  c(theme, list(
    splash_background = splash_bg,
    splash_foreground = splash_fg,
    preloader_background = preloader_bg %||% base$background,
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

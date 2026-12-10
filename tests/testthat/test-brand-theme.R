# Empty the preset cache now and again when the calling test ends.
local_empty_preset_cache <- function(env = parent.frame()) {
  rm(list = ls(brand_preset_cache), envir = brand_preset_cache)
  withr::defer(rm(list = ls(brand_preset_cache), envir = brand_preset_cache), envir = env)
}

preset_brand <- function(preset, ...) {
  list(defaults = list(shiny = list(theme = list(preset = preset))), ...)
}

# The text the shell draws on colours it derives must read, whatever the
# brand: error and warning text, and the secondary button's label.
expect_readable_status <- function(t, info = NULL) {
  pairs <- list(
    c("error_title", "background"), c("error_text", "background"),
    c("error_text", "error_surface"), c("warning_text", "warning_surface"),
    c("fg_soft", "border")
  )
  for (pair in pairs) {
    ratio <- contrast_ratio(t[[pair[1]]], t[[pair[2]]])
    expect_true(ratio >= 4.5, info = paste(info, pair[1], "on", pair[2], round(ratio, 2)))
  }
  expect_true(t$on_primary %in% c("#ffffff", "#111827"), info = info)
  other <- setdiff(c("#ffffff", "#111827"), t$on_primary)
  expect_true(contrast_ratio(t$on_primary, t$primary) >= contrast_ratio(other, t$primary), info = info)
}

# The colour rules every derived theme must meet, light or dark.
expect_readable_theme <- function(t) {
  expect_gte(contrast_ratio(t$muted, t$background), 4.5)
  expect_gte(contrast_ratio(t$muted, t$surface), 4.5)
  expect_gte(contrast_ratio(t$subtle, t$background), 3)
  expect_false(t$surface == t$background)
  expect_false(t$border == t$background)
  expect_readable_status(t)
}

test_that("brand_theme without a brand is today's theme", {
  expect_identical(brand_theme(NULL), SHELL_THEME_DEFAULT)
  expect_identical(brand_theme(list()), SHELL_THEME_DEFAULT)
})

test_that("parse_brand_color reads hex and colour names and drops the rest", {
  expect_identical(parse_brand_color("#222"), "#222222")
  expect_identical(parse_brand_color("#1A1A2E"), "#1a1a2e")
  expect_identical(parse_brand_color("#1a1a2eff"), "#1a1a2e")
  expect_identical(parse_brand_color("darkslategray"), "#2f4f4f")
  for (bad in list("rgb(34,34,34)", "red; }", "</style>", NA, 1, c("#fff", "#000"), NULL)) {
    expect_null(parse_brand_color(bad))
  }
})

test_that("a brand with only primary or typography keeps today's neutral colours", {
  t <- brand_theme(list(color = list(primary = "#ff0000")))
  keep <- setdiff(names(SHELL_THEME_DEFAULT), c("primary", "on_primary"))
  expect_identical(t[keep], SHELL_THEME_DEFAULT[keep])
  expect_identical(t$primary, "#ff0000")

  t <- brand_theme(list(typography = list(base = list(family = "Lato"))))
  keep <- setdiff(names(SHELL_THEME_DEFAULT), "font")
  expect_identical(t[keep], SHELL_THEME_DEFAULT[keep])
  expect_true(startsWith(t$font, "\"Lato\", system-ui"))
})

test_that("a dark brand gives readable text", {
  t <- brand_theme(list(color = list(
    background = "#222222", foreground = "#ffffff", primary = "#375a7f"
  )))
  expect_identical(names(t), names(SHELL_THEME_DEFAULT))
  expect_readable_theme(t)
})

test_that("a light brand gives readable text", {
  t <- brand_theme(list(color = list(
    background = "#ffffff", foreground = "#212529", primary = "#2c3e50"
  )))
  expect_identical(names(t), names(SHELL_THEME_DEFAULT))
  expect_readable_theme(t)
})

test_that("a preset fills colours the brand leaves out", {
  local_mocked_bindings(brand_preset_colors = function(preset) {
    if (identical(preset, "darkly")) {
      list(background = "#222222", foreground = "#ffffff", primary = "#375a7f", font = "Lato")
    }
  })
  t <- brand_theme(preset_brand("darkly", color = list(primary = "#00ff00")))
  expect_identical(t$background, "#222222")
  expect_identical(t$foreground, "#ffffff")
  expect_identical(t$primary, "#00ff00")
  expect_true(startsWith(t$font, "\"Lato\""))
})

test_that("an unknown preset or missing bslib gives one message and today's theme", {
  local_empty_preset_cache()
  local_mocked_bindings(bslib_installed = function() FALSE)
  expect_message(t <- brand_theme(preset_brand("darkly")), "bslib")
  expect_identical(t, SHELL_THEME_DEFAULT)
  expect_no_message(t <- brand_theme(preset_brand("darkly")))
  expect_identical(t, SHELL_THEME_DEFAULT)
})

test_that("an unknown preset name gives a message naming it", {
  skip_if_not_installed("bslib")
  local_empty_preset_cache()
  expect_message(t <- brand_theme(preset_brand("nope")), "nope")
  expect_identical(t, SHELL_THEME_DEFAULT)
})

test_that("brand_preset_colors reads a preset from bslib", {
  skip_if_not_installed("bslib")
  skip_on_cran()
  local_empty_preset_cache()
  expect_identical(
    brand_preset_colors("darkly"),
    list(background = "#222222", foreground = "#ffffff", primary = "#375a7f", font = "Lato")
  )
})

test_that("mid-tone brands keep error and button text readable", {
  brands <- list(
    c("#686dc3", "#ffffff"), c("#5b6ee1", "#ffffff"), c("#1565c0", "#ffffff"),
    c("#4a7c59", "#ffffff"), c("#808080", "#000000")
  )
  for (b in brands) {
    t <- brand_theme(list(color = list(background = b[1], foreground = b[2])))
    expect_readable_status(t, info = b[1])
  }
})

test_that("a brand with only a background gets text that reads on it", {
  for (bg in c("#3a8f8f", "#686dc3", "#222222", "#ffffff")) {
    t <- brand_theme(list(color = list(background = bg)))
    expect_true(contrast_ratio(t$foreground, bg) >= 4.5, info = bg)
  }
})

test_that("every Bootswatch theme keeps error and button text readable", {
  skip_if_not_installed("bslib")
  skip_on_cran()
  for (preset in bslib::bootswatch_themes(5)) {
    t <- brand_theme(preset_brand(preset))
    expect_readable_status(t, info = preset)
  }
})

test_that("installing bslib after the message lets the theme work in the same session", {
  skip_if_not_installed("bslib")
  local_empty_preset_cache()
  bslib_state <- new.env()
  bslib_state$installed <- FALSE
  local_mocked_bindings(bslib_installed = function() bslib_state$installed)
  expect_message(brand_theme(preset_brand("darkly")), "bslib")
  bslib_state$installed <- TRUE
  expect_identical(brand_theme(preset_brand("darkly"))$background, "#222222")
})

test_that("a misshapen _brand.yml is read as far as it makes sense", {
  misshapen <- list(
    list(defaults = list(shiny = list(theme = "darkly"))),
    list(defaults = list(shiny = "darkly")),
    list(defaults = "x"),
    list(typography = "Lato"),
    list(typography = list(base = 12)),
    list(color = "red"),
    "just text"
  )
  for (brand in misshapen) {
    expect_no_error(t <- brand_theme(brand))
    expect_identical(t, SHELL_THEME_DEFAULT)
  }
})

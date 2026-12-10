# Empty the preset cache now and again when the calling test ends.
local_empty_preset_cache <- function(env = parent.frame()) {
  rm(list = ls(brand_preset_cache), envir = brand_preset_cache)
  withr::defer(rm(list = ls(brand_preset_cache), envir = brand_preset_cache), envir = env)
}

preset_brand <- function(preset, ...) {
  list(defaults = list(shiny = list(theme = list(preset = preset))), ...)
}

# The colour rules every derived theme must meet, light or dark.
expect_readable_theme <- function(t) {
  expect_gte(contrast_ratio(t$muted, t$background), 4.5)
  expect_gte(contrast_ratio(t$muted, t$surface), 4.5)
  expect_gte(contrast_ratio(t$subtle, t$background), 3)
  expect_false(t$surface == t$background)
  expect_false(t$border == t$background)
  expect_gte(contrast_ratio(t$error_text, t$error_surface), 4.5)
  expect_gte(contrast_ratio(t$error_title, t$background), 4.5)
  expect_gte(contrast_ratio(t$warning_text, t$warning_surface), 4.5)
  expect_true(t$on_primary %in% c("#ffffff", "#111827"))
  other <- setdiff(c("#ffffff", "#111827"), t$on_primary)
  expect_gte(contrast_ratio(t$on_primary, t$primary), contrast_ratio(other, t$primary))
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

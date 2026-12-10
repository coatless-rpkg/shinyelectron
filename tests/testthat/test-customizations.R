# Helper: build a minimal config that satisfies generate_template_variables.
# Tests then layer overrides on top of this base.
.cust_base_config <- function(splash = list(), preloader = list()) {
  list(
    app = list(version = "1.0.0"),
    window = list(width = 1200L, height = 800L),
    server = list(port = 3838L),
    splash = splash,
    preloader = preloader,
    tray = list(),
    menu = list(),
    updates = list(),
    lifecycle = list(),
    container = list()
  )
}

.cust_template_vars <- function(splash = list(), preloader = list(),
                                brand = NULL) {
  generate_template_variables(
    app_name = "Test App",
    app_slug = "test-app",
    app_type = "r-shiny",
    runtime_strategy = "shinylive",
    icon = NULL,
    backend_module = "shinylive.js",
    brand = brand,
    config = .cust_base_config(splash = splash, preloader = preloader)
  )
}

# The value of one of the page's custom properties.
.property <- function(root, name) {
  found <- regmatches(root, regexpr(paste0("--se-", name, ": [^;]+;"), root))
  sub(paste0("^--se-", name, ": (.*);$"), "\\1", found)
}

test_that("SHINYELECTRON_DEFAULTS$splash matches the wired schema", {
  defaults <- SHINYELECTRON_DEFAULTS$splash
  expect_true(defaults$enabled)
  expect_equal(defaults$duration, 1500L)
  expect_null(defaults$background)
  expect_null(defaults$image)
  expect_equal(defaults$text, "Loading...")
  expect_equal(defaults$text_color, "#333333")
  expect_false("width" %in% names(defaults))
  expect_false("height" %in% names(defaults))
})

test_that("SHINYELECTRON_DEFAULTS$preloader matches the wired schema", {
  defaults <- SHINYELECTRON_DEFAULTS$preloader
  expect_equal(defaults$style, "spinner")
  expect_equal(defaults$message, "Loading application...")
  expect_null(defaults$background)
  expect_false("enabled" %in% names(defaults))
})

test_that("splash defaults flow through to template variables", {
  vars <- .cust_template_vars()
  expect_true(vars$splash_enabled)
  expect_equal(vars$splash_duration, 1500L)
  expect_equal(vars$splash_text, "Loading...")
  expect_equal(.property(vars$theme_css, "splash-text"), "#333333")
})

test_that("colours reach the templates only through the theme's CSS properties", {
  vars <- .cust_template_vars(
    splash = list(background = "#000000", text_color = "#ffffff"),
    preloader = list(background = "#222222")
  )
  expect_null(vars$splash_background)
  expect_null(vars$splash_text_color)
  expect_null(vars$preloader_background)
})

test_that("splash.enabled FALSE flows through to template variables", {
  vars <- .cust_template_vars(splash = list(enabled = FALSE))
  expect_false(vars$splash_enabled)
})

test_that("splash.duration overrides flow through to template variables", {
  vars <- .cust_template_vars(splash = list(duration = 3000L))
  expect_equal(vars$splash_duration, 3000L)
})

test_that("splash.background falls back to brand background, then to a literal default", {
  no_brand <- .cust_template_vars()
  expect_equal(.property(no_brand$theme_css, "splash-background"), "#f8fafc")

  with_brand <- .cust_template_vars(brand = list(color = list(background = "#1a1a2e")))
  expect_equal(.property(with_brand$theme_css, "splash-background"), "#1a1a2e")

  override <- .cust_template_vars(
    splash = list(background = "#000000"),
    brand = list(color = list(background = "#1a1a2e"))
  )
  expect_equal(.property(override$theme_css, "splash-background"), "#000000")
})

test_that("preloader.background falls back to brand background, then to a literal default", {
  no_brand <- .cust_template_vars()
  expect_equal(.property(no_brand$theme_css, "preloader-background"), "#f8fafc")

  with_brand <- .cust_template_vars(brand = list(color = list(background = "#1a1a2e")))
  expect_equal(.property(with_brand$theme_css, "preloader-background"), "#1a1a2e")

  override <- .cust_template_vars(
    preloader = list(background = "#222222"),
    brand = list(color = list(background = "#1a1a2e"))
  )
  expect_equal(.property(override$theme_css, "preloader-background"), "#222222")
})

# Render one of the shell's pages the way render_shared_templates() does.
.render_page <- function(page, vars) {
  path <- system.file("electron", "shared", page, package = "shinyelectron")
  whisker::whisker.render(paste(readLines(path, warn = FALSE), collapse = "\n"), vars)
}

# The page's :root rule, which holds the theme's custom properties.
.root_rule <- function(html) regmatches(html, regexpr(":root \\{[^}]*\\}", html))

.has_property <- function(root, name, value) {
  grepl(paste0("--se-", name, ": ", value), root, fixed = TRUE)
}

test_that("with no brand the pages render today's colours", {
  vars <- .cust_template_vars()
  for (page in c("launcher.html", "lifecycle.html")) {
    html <- .render_page(page, vars)
    root <- .root_rule(html)
    expect_length(root, 1)
    for (name in names(SHELL_THEME_DEFAULT)) {
      value <- paste0(SHELL_THEME_DEFAULT[[name]], ";")
      expect_true(.has_property(root, gsub("_", "-", name), value), info = paste(page, name))
    }
    if (page == "lifecycle.html") {
      expect_true(.has_property(root, "splash-background", "#f8fafc;"))
      expect_true(.has_property(root, "splash-foreground", "#1e293b;"))
      expect_true(.has_property(root, "preloader-background", "#f8fafc;"))
      expect_true(.has_property(root, "splash-text", "#333333;"))
    }

    # Every other colour on the page comes from those properties, but for the
    # error icon's red and white and the cards' shadows.
    rest <- sub(root, "", html, fixed = TRUE)
    hexes <- regmatches(rest, gregexpr("#[0-9A-Fa-f]{3,8}\\b", rest))[[1]]
    expect_equal(setdiff(hexes, "#ef4444"), character(0), info = page)
    whites <- regmatches(rest, gregexpr(":\\s*white\\b", rest))[[1]]
    expect_length(whites, if (page == "lifecycle.html") 1L else 0L)
    rgba_lines <- grep("rgba\\(", strsplit(rest, "\n")[[1]], value = TRUE)
    expect_true(all(grepl("box-shadow", rgba_lines)), info = page)
  }
})

test_that("a brand's colours and font reach the pages", {
  brand <- list(
    color = list(background = "#222222", foreground = "#ffffff"),
    typography = list(base = list(family = "Lato"))
  )
  vars <- .cust_template_vars(brand = brand)
  for (page in c("launcher.html", "lifecycle.html")) {
    root <- .root_rule(.render_page(page, vars))
    expect_true(.has_property(root, "background", "#222222;"), info = page)
    expect_true(.has_property(root, "font", "\"Lato\", system-ui"), info = page)
  }
  root <- .root_rule(.render_page("lifecycle.html", vars))
  expect_true(.has_property(root, "splash-background", "#222222;"))
  # Without a splash text colour of its own, the splash text is the brand's grey.
  expect_true(.has_property(root, "splash-text", paste0(brand_theme(brand)$muted, ";")))
})

test_that("a brand cannot inject into the pages", {
  vars <- .cust_template_vars(
    splash = list(background = "#000; } body { display:none }"),
    brand = list(
      color = list(background = "</style><script>x</script>"),
      typography = list(base = list(family = "x; } body { display:none"))
    )
  )
  for (page in c("launcher.html", "lifecycle.html")) {
    html <- .render_page(page, vars)
    expect_false(grepl("</style><script>", html, fixed = TRUE), info = page)
    expect_false(grepl("display:none }", html, fixed = TRUE), info = page)
    expect_false(grepl("body { display:none", html, fixed = TRUE), info = page)
    root <- .root_rule(html)
    expect_true(.has_property(root, "background", "#f8fafc;"), info = page)
    expect_true(.has_property(root, "font", paste0(SHELL_THEME_DEFAULT$font, ";")), info = page)
  }
})

test_that("splash and preloader settings still win over the brand", {
  vars <- .cust_template_vars(
    splash = list(background = "#1a1a2e", text_color = "#eaeaea"),
    preloader = list(background = "#ffffff"),
    brand = list(color = list(background = "#222222", foreground = "#ffffff"))
  )
  root <- .root_rule(.render_page("lifecycle.html", vars))
  expect_true(.has_property(root, "splash-background", "#1a1a2e;"))
  expect_true(.has_property(root, "preloader-background", "#ffffff;"))
  expect_true(.has_property(root, "splash-text", "#eaeaea;"))
})

test_that("a splash or preloader colour that could break the page is not used", {
  for (bad in c("rgb(30, 30, 30", "#123456 /* dark", "url('bg.png #111111", "red; }")) {
    vars <- .cust_template_vars(
      splash = list(background = bad, text_color = bad),
      preloader = list(background = bad)
    )
    root <- .root_rule(.render_page("lifecycle.html", vars))
    expect_identical(.property(root, "splash-background"), "#f8fafc", info = bad)
    expect_identical(.property(root, "preloader-background"), "#f8fafc", info = bad)
    expect_identical(.property(root, "splash-text"), "#333333", info = bad)
  }
})

test_that("validate_config drops a splash or preloader colour that is not a CSS colour", {
  for (bad in c("rgb(30, 30, 30", "#123456 /* dark", "url('bg.png #111111", "red; }", "12")) {
    expect_warning(v <- validate_config(list(splash = list(background = bad))), "splash.background")
    expect_null(v$splash$background)
    expect_warning(v <- validate_config(list(preloader = list(background = bad))), "preloader.background")
    expect_null(v$preloader$background)
    expect_warning(v <- validate_config(list(splash = list(text_color = bad))), "splash.text_color")
    expect_identical(v$splash$text_color, SHINYELECTRON_DEFAULTS$splash$text_color)
  }
})

test_that("CSS colours in splash and preloader settings are kept", {
  for (good in c("#1a1a2e", "darkslategray", "rebeccapurple", "transparent",
                 "rgb(30 30 30 / 50%)", "hsl(220, 20%, 10%)")) {
    expect_no_warning(v <- validate_config(list(splash = list(background = good))))
    expect_identical(v$splash$background, good)
  }
  # A trailing semicolon, as in CSS, is forgiven.
  expect_no_warning(v <- validate_config(list(preloader = list(background = "#1a1a2e;"))))
  expect_identical(v$preloader$background, "#1a1a2e")
})

test_that("text stays readable on a splash or preloader colour unlike the brand's", {
  dark <- list(color = list(background = "#222222", foreground = "#ffffff"))
  cases <- list(
    list(brand = dark, bg = "#ffffff"),
    list(brand = NULL, bg = "#1a1a2e"),
    list(brand = list(color = list(background = "#ffffff", foreground = "#212529")), bg = "#000000")
  )
  for (case in cases) {
    vars <- .cust_template_vars(
      splash = list(background = case$bg),
      preloader = list(background = case$bg),
      brand = case$brand
    )
    root <- .root_rule(.render_page("lifecycle.html", vars))
    for (text in c("splash-foreground", "splash-text", "foreground", "muted", "error-title")) {
      ratio <- contrast_ratio(.property(root, text), case$bg)
      expect_true(ratio >= 4.5, info = paste(case$bg, text, round(ratio, 2)))
    }
  }
})

test_that("with splash off, the startup page opens in the preloader's colours", {
  page <- .render_page("lifecycle.html", .cust_template_vars(splash = list(enabled = FALSE)))
  expect_match(page, '<body class="no-splash">', fixed = TRUE)
  page <- .render_page("lifecycle.html", .cust_template_vars())
  expect_match(page, '<body class="">', fixed = TRUE)
})

test_that("preloader_style booleans are mutually exclusive and match preloader.style", {
  spinner <- .cust_template_vars(preloader = list(style = "spinner"))
  expect_true(spinner$preloader_style_spinner)
  expect_false(spinner$preloader_style_bar)
  expect_false(spinner$preloader_style_dots)

  bar <- .cust_template_vars(preloader = list(style = "bar"))
  expect_false(bar$preloader_style_spinner)
  expect_true(bar$preloader_style_bar)
  expect_false(bar$preloader_style_dots)

  dots <- .cust_template_vars(preloader = list(style = "dots"))
  expect_false(dots$preloader_style_spinner)
  expect_false(dots$preloader_style_bar)
  expect_true(dots$preloader_style_dots)
})

test_that("preloader_style defaults to spinner when not set", {
  vars <- .cust_template_vars()
  expect_equal(vars$preloader_style, "spinner")
  expect_true(vars$preloader_style_spinner)
})

test_that("validate_config rejects invalid preloader.style and falls back to spinner", {
  bad <- list(preloader = list(style = "wiggle"))
  expect_warning(validated <- validate_config(bad), "preloader style")
  expect_equal(validated$preloader$style, "spinner")
})

test_that("validate_config rejects invalid menu.template and falls back to default", {
  bad <- list(menu = list(template = "custom"))
  expect_warning(validated <- validate_config(bad), "menu template")
  expect_equal(validated$menu$template, "default")
})

test_that("validate_config rejects negative splash.duration and falls back to default", {
  bad <- list(splash = list(duration = -100))
  expect_warning(validated <- validate_config(bad), "splash.duration")
  expect_equal(validated$splash$duration, SHINYELECTRON_DEFAULTS$splash$duration)
})

test_that("resolve_brand_palette resolves brand.yml color references", {
  brand <- list(color = list(
    palette = list(plum = "#6d28d9", mist = "#fdf7ff"),
    primary = "plum", background = "mist", foreground = "#111111"
  ))
  out <- resolve_brand_palette(brand)
  expect_equal(out$color$primary, "#6d28d9")     # palette reference resolved
  expect_equal(out$color$background, "#fdf7ff")   # palette reference resolved
  expect_equal(out$color$foreground, "#111111")   # literal colour left untouched

  # A brand with no palette is returned unchanged.
  plain <- list(color = list(primary = "#abcdef"))
  expect_identical(resolve_brand_palette(plain), plain)
  expect_identical(resolve_brand_palette(list()), list())
})

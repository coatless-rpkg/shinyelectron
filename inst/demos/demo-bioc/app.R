library(shiny)
library(bslib)
library(Biostrings)

detect_backend <- function() {
  if (file.exists("/.dockerenv") || file.exists("/run/.containerenv")) return("container")
  if (grepl("wasm", Sys.info()[["machine"]])) return("shinylive")
  # Check for runtime manifest (auto-download writes this at build time)
  app_dir <- getwd()
  if (file.exists(file.path(app_dir, "runtime-manifest.json"))) return("auto-download")
  r_home <- R.home()
  if (grepl("portable-r", r_home)) return("bundled")
  if (grepl("runtime.R", r_home)) return("bundled")
  "system"
}

backend_label <- detect_backend()
app_title <- paste("Sequence Tool", tools::toTitleCase(backend_label))

# A short open reading frame: its reverse complement is
# TCAGCGGCCCATTACAATGGCCAT and it translates to MAIVMGR*.
default_sequence <- "ATGGCCATTGTAATGGGCCGCTGA"

# The DNA letters in pasted text: a FASTA header line, spaces and line
# breaks are left out, and lower case is read as upper case.
sequence_letters <- function(text) {
  lines <- strsplit(text, "\r?\n")[[1]]
  lines <- lines[!startsWith(trimws(lines), ">")]
  toupper(gsub("[[:space:]]", "", paste(lines, collapse = "")))
}

ui <- page_navbar(
  title = app_title,
  window_title = paste("shinyelectron", app_title),
  theme = bs_theme(version = 5, preset = "shiny", font_scale = 0.92),
  fillable = TRUE,
  nav_spacer(),
  nav_item(input_dark_mode()),

  nav_panel(
    title = "Sequence",
    padding = "1.2rem",

    layout_columns(
      col_widths = c(3, 3, 3, 3),
      value_box("Length", textOutput("length"), theme = "primary"),
      value_box("GC Content", textOutput("gc"), theme = "success"),
      value_box("Backend", textOutput("backend"), theme = "info"),
      value_box("Biostrings", textOutput("biostrings"), theme = "warning")
    ),

    layout_columns(
      col_widths = c(5, 7),
      card(
        card_header("DNA Sequence"),
        card_body(
          textAreaInput("seq", NULL, value = default_sequence, rows = 8,
                        width = "100%", resize = "vertical"),
          p(class = "text-muted small",
            "Paste DNA letters or a FASTA record. The header line, spaces",
            "and line breaks are ignored.")
        )
      ),
      card(
        card_header("Results"),
        card_body(
          h6("Reverse complement"),
          tags$pre(
            textOutput("revcomp", inline = TRUE),
            style = "white-space: pre-wrap; word-break: break-all;"
          ),
          h6("Protein translation"),
          tags$pre(
            textOutput("protein", inline = TRUE),
            style = "white-space: pre-wrap; word-break: break-all;"
          ),
          p(class = "text-muted small",
            "Translation uses the standard genetic code from the first base.",
            "Bases after the last full codon are left out, and codons with",
            "ambiguous letters show as X.")
        )
      )
    )
  )
)

server <- function(input, output, session) {
  dna <- reactive({
    letters <- sequence_letters(input$seq)
    validate(need(nzchar(letters), "Paste a DNA sequence."))
    sequence <- tryCatch(DNAString(letters), error = function(e) NULL)
    validate(need(
      !is.null(sequence),
      "Use DNA letters only: A, C, G, T and the IUPAC codes such as N."
    ))
    sequence
  })

  output$backend <- renderText(backend_label)
  output$biostrings <- renderText(as.character(packageVersion("Biostrings")))
  output$length <- renderText(paste(format(length(dna()), big.mark = ","), "bp"))
  output$gc <- renderText({
    sprintf("%.1f%%", 100 * letterFrequency(dna(), "GC", as.prob = TRUE))
  })
  output$revcomp <- renderText(as.character(reverseComplement(dna())))
  output$protein <- renderText({
    sequence <- dna()
    full_codons <- length(sequence) - length(sequence) %% 3
    validate(need(full_codons >= 3, "Translation needs at least three bases."))
    protein <- tryCatch(
      translate(subseq(sequence, 1, full_codons), if.fuzzy.codon = "X"),
      error = function(e) NULL
    )
    validate(need(!is.null(protein), "This sequence cannot be translated."))
    as.character(protein)
  })
}

shinyApp(ui, server)

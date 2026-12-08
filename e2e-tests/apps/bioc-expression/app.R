# Expression explorer: DESeq2 on the airway RNA-seq counts, dexamethasone
# treated against untreated airway smooth muscle cells. It needs a
# Bioconductor software package with compiled code (DESeq2) and an
# experiment-data package that Bioconductor offers as source only (airway).
library(shiny)
library(bslib)
library(DESeq2)
library(airway)

# Fit once, when the app starts, so every session reads the same results.
data("airway", package = "airway")
airway$dex <- relevel(airway$dex, ref = "untrt")
dds <- DESeqDataSet(airway, design = ~ cell + dex)
dds <- dds[rowSums(counts(dds)) >= 10, ]
dds <- DESeq(dds, quiet = TRUE)
fit <- results(dds, contrast = c("dex", "trt", "untrt"))
fit <- fit[order(fit$padj), ]
fit <- fit[!is.na(fit$padj), ]
top_gene <- rownames(fit)[1]

gene_symbols <- if ("gene_name" %in% names(rowData(dds))) {
  setNames(rowData(dds)$gene_name, rownames(dds))
} else {
  setNames(rep(NA_character_, nrow(dds)), rownames(dds))
}

gene_label <- function(gene) {
  symbol <- gene_symbols[[gene]]
  if (is.na(symbol) || !nzchar(symbol)) gene else paste0(gene, " (", symbol, ")")
}

ui <- page_sidebar(
  title = "Expression Explorer",
  theme = bs_theme(version = 5, preset = "shiny", font_scale = 0.92),
  sidebar = sidebar(
    width = 320,
    selectizeInput("gene", "Gene", choices = NULL),
    p(class = "text-muted small",
      "Genes are listed from the smallest adjusted p-value, for treated",
      "against untreated samples.")
  ),
  layout_columns(
    col_widths = c(4, 4, 4),
    value_box("Top gene", textOutput("top-gene"), theme = "primary"),
    value_box("Genes tested", textOutput("n_genes"), theme = "info"),
    value_box("Adjusted p < 0.05", textOutput("n_significant"), theme = "success")
  ),
  layout_columns(
    col_widths = c(7, 5),
    card(
      card_header(textOutput("gene_title", inline = TRUE)),
      plotOutput("counts", height = "300px")
    ),
    card(
      card_header("DESeq2 result"),
      tableOutput("gene_result")
    )
  )
)

server <- function(input, output, session) {
  updateSelectizeInput(session, "gene", choices = rownames(fit),
                       selected = top_gene, server = TRUE)

  gene <- reactive({
    req(input$gene %in% rownames(fit))
    input$gene
  })

  output[["top-gene"]] <- renderText(top_gene)
  output$n_genes <- renderText(format(nrow(fit), big.mark = ","))
  output$n_significant <- renderText(format(sum(fit$padj < 0.05), big.mark = ","))
  output$gene_title <- renderText(paste("Normalized counts for", gene_label(gene())))

  # Read gene() on its own line: inside an S4 method call, req()'s silent
  # stop while no gene is chosen would show as an error.
  output$counts <- renderPlot({
    g <- gene()
    counts <- plotCounts(dds, gene = g, intgroup = "dex", returnData = TRUE)
    oldpar <- par(mar = c(4, 4, 1, 1))
    on.exit(par(oldpar))
    stripchart(count ~ dex, data = counts, vertical = TRUE, log = "y",
               method = "jitter", jitter = 0.1, pch = 19, cex = 1.4,
               col = c("#6c757d", "#0d6efd"), las = 1,
               group.names = c("Untreated", "Treated"),
               xlab = "", ylab = "Normalized count")
  })

  output$gene_result <- renderTable({
    g <- gene()
    row <- fit[g, ]
    data.frame(
      Measure = c("Mean normalized count", "Log2 fold change",
                  "Standard error", "P-value", "Adjusted p-value"),
      Value = c(
        format(row$baseMean, digits = 4),
        format(row$log2FoldChange, digits = 3),
        format(row$lfcSE, digits = 3),
        format(row$pvalue, digits = 3),
        format(row$padj, digits = 3)
      )
    )
  }, striped = TRUE, width = "100%")
}

shinyApp(ui, server)

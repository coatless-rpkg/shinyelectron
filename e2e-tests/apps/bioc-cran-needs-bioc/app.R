# A CRAN package that needs Bioconductor: the app's code uses only WGCNA,
# which is on CRAN but imports Bioconductor packages (GO.db, AnnotationDbi,
# impute and preprocessCore). GO.db is an annotation package, which
# Bioconductor offers as source only.
library(shiny)

# A fixed matrix: four measurements of 20 samples, the second a noisy copy
# of the first.
set.seed(1)
first <- rnorm(20)
measurements <- cbind(
  a = first,
  b = first + rnorm(20, sd = 0.5),
  c = rnorm(20),
  d = rnorm(20)
)
correlations <- WGCNA::cor(measurements)

ui <- fluidPage(
  titlePanel("WGCNA correlations"),
  p("Correlation of measurements a and b, computed with WGCNA::cor():"),
  h2(textOutput("cor-value")),
  tableOutput("matrix")
)

server <- function(input, output, session) {
  output[["cor-value"]] <- renderText(sprintf("%.3f", correlations["a", "b"]))
  output$matrix <- renderTable(round(correlations, 3), rownames = TRUE)
}

shinyApp(ui, server)

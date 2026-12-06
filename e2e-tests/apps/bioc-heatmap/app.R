# Interactive heatmap: a Bioconductor package that is itself a Shiny toolkit
# (InteractiveComplexHeatmap), drawing a ComplexHeatmap heatmap.
library(shiny)
library(ComplexHeatmap)
library(InteractiveComplexHeatmap)

# A fixed random matrix, so every run draws the same heatmap.
set.seed(1)
values <- matrix(
  rnorm(40 * 12), nrow = 40,
  dimnames = list(paste0("gene", 1:40), paste0("sample", 1:12))
)
values[1:10, 1:6] <- values[1:10, 1:6] + 2

# makeInteractiveComplexHeatmap() draws it on a null device. Drawing it here
# would open R's default device, which writes Rplots.pdf into the app folder.
heatmap <- Heatmap(values, name = "value", column_title = "Fixed random matrix")

ui <- fluidPage(
  titlePanel("Interactive heatmap"),
  p("Heatmap: ", textOutput("heatmap-ready", inline = TRUE)),
  InteractiveComplexHeatmapOutput("ht"),
  # Tell the server once the main heatmap image has arrived.
  tags$script(HTML(
    "$(document).on('shiny:value', function(event) {
       if (event.name === 'ht_heatmap') {
         Shiny.setInputValue('heatmap_drawn', true);
       }
     });"
  ))
)

server <- function(input, output, session) {
  makeInteractiveComplexHeatmap(input, output, session, heatmap, "ht")
  output[["heatmap-ready"]] <- renderText({
    req(input$heatmap_drawn)
    "ready"
  })
}

shinyApp(ui, server)

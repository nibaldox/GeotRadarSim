# Coverage Export Specification

## Purpose

Export coverage analysis results to PDF reports, PNG images, and CSV data files for documentation and further analysis.

## Requirements

### Requirement: PDF Report Export

The system MUST generate a technical PDF ("PDF técnico") for the active analysis containing the terrain mesh size, each
radar's profile name, position and settings, the coverage summary and the shadow-zone summary. For geometric-v2 results
it MUST add the useful-coverage and quality table. The PDF is a document for people: every label MUST be in Spanish.

#### Scenario: Generate PDF report

- GIVEN a coverage analysis has been completed
- WHEN the user requests PDF export
- THEN the system generates a PDF titled "GeotRadarSim — Informe técnico de cobertura"
- AND it states "Terreno: malla N × M celdas" (the resolution appears once, in the "Resolución" row of the summary
  table), the radar profile name as the interface shows it, the position coordinates, the useful-coverage and quality
  table ("Concepto" / "Valor", for geometric-v2 results), the summary table ("Indicador" / "Valor") and the
  shadow-zone table ("Zona" / "Celdas")
- AND any character outside the PDF font's range (WinAnsi) prints as its ASCII equivalent (for example "≥" as ">=") or
  as "?", never as garbage bytes

#### Scenario: PDF with multiple radars

- GIVEN multiple radars are placed with completed analysis
- WHEN the user exports to PDF
- THEN the report includes each radar's model name, position and settings under its number ("Radar n")

#### Scenario: PDF without internal codes

- GIVEN a completed analysis
- WHEN the PDF is exported
- THEN the text MUST NOT contain a terrain identifier, an analysis identifier (`los-job-…`), an internal radar identifier,
  nor the labels "Terrain ID", "Analysis ID", "Terrain Epoch" or "Analysis Generation"
- AND a radar profile that no longer exists in the catalog MUST be shown as "Sin datos", never as its identifier

### Requirement: Image Export

The system SHOULD export the current 3D viewport as a PNG image.

#### Scenario: Export current view as PNG

- GIVEN a 3D visualization is displayed
- WHEN the user requests image export
- THEN the system captures the current viewport at display resolution as a downloadable PNG

### Requirement: CSV Data Export

The system SHOULD export the per-cell coverage states of the active analysis as a CSV file. For geometric-v2 results the
data columns are `row,col,state,incidence,projection,shadowed`; legacy results keep `row,col,state,quality,shadowed`.
Column headers and per-cell values are a stable contract: the data header MUST NOT be renamed or translated.

#### Scenario: Export coverage CSV

- GIVEN a coverage analysis has been completed
- WHEN the user requests data export
- THEN the system generates a CSV with the `#` metadata lines followed by the data header
  `row,col,state,incidence,projection,shadowed` and one row per grid cell

#### Scenario: CSV without internal codes

- GIVEN a completed analysis
- WHEN the CSV is exported
- THEN the file MUST NOT contain the lines `# Terrain ID`, `# Analysis ID(s)` or `# Radar n ID`, nor a terrain or
  analysis identifier; `# Radar n Model` keeps the radar profile id (catalog id)
- AND every other `#` line, the data header and the cell values remain as before

#### Scenario: CSV with no analysis data

- GIVEN no coverage analysis has been run
- WHEN the user attempts data export
- THEN the system disables the export action with a message indicating analysis is required

### Requirement: Interference Risk Rows

With two or more selected radars on the same terrain, the system MUST add the interference risk to the meeting report
and to the CSV, and MUST keep the exports of a single-radar analysis byte-for-byte unchanged. The technical PDF and the
plan exports MUST NOT carry the interference risk.

#### Scenario: CSV interference block

- GIVEN two or more selected radars on the same terrain
- WHEN the user exports the CSV
- THEN the file gains an interference block after the scan rows and before the visibility percentage line: a
  `# Riesgo de interferencia` comment, the evaluated pair count, the pairs omitted by same position, the worst level and
  one row per pair with the columns `n`, `radar A`, `radar B`, `nivel`, `distancia m`, `banda A`, `banda B`,
  `línea de vista`, `A apunta a B`, `B apunta a A`, `pared compartida ha` and `motivo`

#### Scenario: Single radar keeps the same bytes

- GIVEN a single selected radar
- WHEN the user exports the CSV or the meeting report
- THEN no interference rows or block are added and the file keeps its previous bytes

#### Scenario: Meeting report block

- GIVEN two or more selected radars
- WHEN the meeting report PDF is generated
- THEN the «Cobertura consolidada» page gains a «Riesgo de interferencia» block with one line per pair, and the pairs
  that do not fit are counted in a summary line instead of being dropped silently

### Requirement: Export File Names

The three exports of the analysis footer MUST be named with the local date and time of the export, in the same format as
the meeting report, and MUST NOT contain the terrain identifier.

#### Scenario: File names

- GIVEN a completed analysis and the local time 2026-11-22 09:05
- WHEN the user exports the PDF técnico, the CSV and the PNG
- THEN the files are named `informe-tecnico-2026-11-22-0905.pdf`, `datos-cobertura-2026-11-22-0905.csv` and
  `vista-terreno-2026-11-22-0905.png`

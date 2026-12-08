# Radar Planning Specification

## Purpose

Radar planning by pit periods: a plan compares up to ten topographies of the same pit, keeps a stable identity for each
radar across them, flags positions that stop being usable (mined, covered by fill, without data or outside the terrain),
calculates the figures of each operational radar on a channel of its own, and exports a PDF, a CSV and an editable JSON
document. It is a geometric aid for placement. It does not calculate signal, SNR or detection probability, and it is not
a mine plan.

## Requirements

### Requirement: Periods and Terrains

The plan MUST contain between 1 and 10 periods. Each period MUST have a name of 1 to 60 characters, an optional date in
`YYYY-MM-DD` form, and at most one terrain reference. All terrains of a plan MUST share one grid resolution, and the app
MUST NOT reproject them: all periods use one local coordinate frame.

#### Scenario: Period limit

- GIVEN a plan with 10 periods
- WHEN the user adds another period
- THEN the plan MUST NOT create an eleventh period
- AND the app MUST report that a plan admits up to 10 periods

#### Scenario: Terrain with a different resolution

- GIVEN a plan whose periods use a 2 m grid
- WHEN the user loads a terrain for another period at 1 m
- THEN the app MUST reject the terrain with "Todos los períodos deben tener la misma resolución."
- AND the period MUST keep its previous terrain

#### Scenario: Period identifiers are internal

- GIVEN any plan
- WHEN the plan is shown, exported or saved
- THEN the internal period identifiers (`P#`) MUST NOT appear as labels in the UI, the PDF or the CSV

### Requirement: Automatic Viewer Coverage

When a period is shown in the viewer, its operational radars' coverage MUST be calculated and displayed automatically.

#### Scenario: Viewing a period

- GIVEN a period with a loaded terrain and operational radars
- WHEN the user shows it in the viewer, confirming history removal when needed
- THEN the viewer MUST display the union of its operational radars without another action
- AND the Radar section MUST retain the last team that was run (Equipo 2 in the example) after the run

### Requirement: Radar Identity and Placements

The plan MUST contain between 0 and 8 radars. Each radar MUST keep a stable identity (`R#`) across periods and MUST be
labelled "Equipo n" in the UI and the exports. Each radar MUST have exactly one placement per period: either an
installed position (x, y, antenna height and the terrain elevation at installation) or "not installed". Its parameters
MUST be frozen when the radar is added to the plan and MUST NOT be re-read from the live Radar section.

#### Scenario: Radar added from the current profile

- GIVEN the Radar section has a selected profile
- WHEN the user adds a radar to the plan
- THEN the radar MUST copy the profile, its overrides and its scan time once
- AND it MUST be "not installed" in every period

#### Scenario: Radar added without a profile

- GIVEN the Radar section has no selected profile
- WHEN the user adds a radar to the plan
- THEN the app MUST NOT add the radar
- AND it MUST report "Primero selecciona un perfil de radar."

#### Scenario: Placement carried forward

- GIVEN a radar installed at position P in period A
- WHEN the user places the radar at a new position in period A
- THEN the new position MUST be copied to the following periods that held position P
- AND the periods before A and later manual placements MUST NOT change

### Requirement: Mining Threshold and Strict States

Each installed placement MUST be classified against the terrain of its period using the plan's mining threshold. The
threshold MUST default to 2 m and MUST accept values from 0.1 m to 50 m. The classification MUST be strict: a difference
equal to the threshold MUST be **OPERATIONAL**. The states MUST be:

- **MINED** ("Minada: reubicar") when the terrain is lower than the installation elevation by more than the threshold;
- **FILLED** ("Cubierta por relleno: reubicar") when the terrain is higher by more than the threshold;
- **NO_DATA** ("Sin datos: reubicar") when the position has no terrain data;
- **OUTSIDE** ("Fuera del terreno: reubicar") when the position is outside the terrain;
- **OPERATIONAL** ("Operativa") otherwise;
- **NOT_INSTALLED** ("Sin instalar") for a radar not placed in the period;
- "Sin terreno" when the period has no terrain loaded.

#### Scenario: Difference equal to the threshold

- GIVEN a placement installed at elevation 1000.0 m and a threshold of 2 m
- WHEN the terrain at the position is 998.0 m in the period
- THEN the state MUST be OPERATIONAL

#### Scenario: Difference beyond the threshold

- GIVEN a placement installed at elevation 1000.0 m and a threshold of 2 m
- WHEN the terrain at the position is 997.9 m in the period
- THEN the state MUST be MINED

#### Scenario: Threshold out of range

- GIVEN the user enters a threshold of 0 m or 60 m
- WHEN the value is committed
- THEN the plan MUST keep its previous threshold
- AND the app MUST report "El umbral debe estar entre 0,1 y 50 m."

#### Scenario: Warning about a later period

- GIVEN a placement that is OPERATIONAL in the current period and MINED in a later period with terrain
- WHEN the radar detail is shown
- THEN the app MUST warn "Se mina en <período>" for that later period

### Requirement: Validity of Figures

The figures of a period MUST be calculated on the plan's own evaluation channel. A result MUST be shown only when its
evaluation key equals the key of the current configuration. The key MUST include the terrain identity, the quality
policy, the metric, the mining threshold, the period area and, for every radar, its effective parameters and its
placement. When the key differs, the app MUST show "Sin calcular" and MUST NOT show the old figures. Non-operational
radars MUST show no figures.

#### Scenario: Figures after a placement change

- GIVEN a period whose figures were calculated
- WHEN the user moves a radar in that period
- THEN the figures of that period MUST show "Sin calcular" until they are calculated again
- AND the app MUST NOT show the previous values

#### Scenario: Calculate all

- GIVEN a plan with several periods, some with missing or outdated figures
- WHEN the user clicks "Calcular todos"
- THEN the app MUST calculate only the periods that are missing or outdated, in order
- AND it MUST show progress as "Calculando período i de n…"
- AND "Cancelar" MUST stop the calculation and discard any partial figures of the period in progress

#### Scenario: Stale result discarded

- GIVEN a period is being calculated
- WHEN the plan, the policy or the metric changes before the calculation ends
- THEN the app MUST discard every result of that period
- AND it MUST NOT publish partial or mixed figures

### Requirement: Own Channel Does Not Touch History

The calculations of the plan MUST run on their own evaluation channel. They MUST NOT add or remove entries in the
analysis history, MUST NOT change the active terrain, and MUST NOT change the terrain epochs of the viewer.

#### Scenario: Calculation with a populated history

- GIVEN the analysis history contains entries
- WHEN the user runs "Calcular todos"
- THEN the history MUST contain the same entries, in the same order, when the calculation ends

### Requirement: View Period With Confirmation

Viewing a period MUST make its terrain the active terrain. Because the viewer holds one terrain at a time, the change
MUST clear the analysis history, the viewer's radar position, the deployed radars and the area drawn in the viewer. When
the history contains an entry that does not match an operational radar of the viewed period, the app MUST ask for
confirmation with
an inline message "Ver «<período>» borra el historial del terreno actual y calcula su cobertura." before it changes the
terrain. Cancelling MUST leave the active terrain unchanged. The plan, its states and its figures MUST NOT be cleared.

#### Scenario: Plan coverage without confirmation

- GIVEN every history entry matches an operational radar of the viewed period, including during calculation
- WHEN the user asks to view another period
- THEN the app MUST switch periods without confirmation and calculate its coverage

#### Scenario: Confirmation with history

- GIVEN the history has an entry that does not match an operational radar of the viewed period
- WHEN the user asks to view another period
- THEN the app MUST show the confirmation with "Ver" and "Cancelar"
- AND no terrain change MUST happen before the user confirms

#### Scenario: Cancelled view

- GIVEN the confirmation is visible
- WHEN the user cancels it
- THEN the active terrain and the history MUST stay as they were

#### Scenario: Period without terrain

- GIVEN a period with no terrain loaded
- WHEN the user tries to view it
- THEN the view control MUST be disabled

#### Scenario: Example plan opens on the current period

- GIVEN the user loads the example plan
- WHEN the load ends and the analysis history is empty at that moment
- THEN it MUST contain nine periods: Actual, T1, T2, T3, Año 1, Año 2, Año 3, Año 4 and Año 5
- AND Equipo 1 MUST start at the suggested crest and relocate in Año 1, with mining warnings in earlier periods
- AND Equipo 2 MUST remain operational at its initial position throughout the plan
- AND every period MUST carry a date: "Actual" the first day of the current month (local time) and the others 3, 6, 9, 12, 24, 36, 48 and 60 months after it
- AND the viewer MUST show the "Actual" period, as if the user had chosen to view it, without asking for confirmation
- AND the figures of "Actual" MUST be calculated afterwards
- AND, when the history has entries at that moment, the viewer, the active terrain and the history MUST stay as they were
- AND the history MUST NOT be cleared by the load
- AND a plan replaced during the load MUST NOT be shown

#### Scenario: Plan saved with the previous example

- GIVEN a saved plan refers to an example terrain with `sampleAsset` `p1`, `p2` or `p3`
- WHEN the user opens it
- THEN it MUST be rejected before confirmation with «Este plan usa terrenos del ejemplo anterior, que ya no están disponibles. Para ver el ejemplo nuevo, recarga la página y elige «Plan de ejemplo».»
- AND the current plan and its automatic coverage MUST remain unchanged
- AND the terrain MUST NOT be migrated or substituted

### Requirement: Suggestion Exclusion

When a period is in view and later periods have a terrain, "Sugerir ubicación" MUST offer the checkbox "No usar posiciones
que se minan después", checked by default. When checked, the suggestion MUST exclude every candidate that would be MINED,
FILLED, NO_DATA or OUTSIDE in a later period with a terrain, and the panel MUST state the number of excluded positions.
The exclusion MUST be read once when the suggestion starts and MUST be frozen for that run. If the exclusion belongs to
another terrain, the suggestion MUST fail with "La exclusión del plan pertenece a otro terreno; vuelve a ver el período."

#### Scenario: Default exclusion

- GIVEN a viewed period with a later period that has a terrain
- WHEN the user opens "Sugerir ubicación"
- THEN the checkbox "No usar posiciones que se minan después" MUST be checked

#### Scenario: Exclusion stale

- GIVEN a suggestion is running with exclusion
- WHEN the plan's exclusion mask belongs to a terrain that is no longer the active one
- THEN the suggestion MUST fail with the stale-exclusion message
- AND it MUST NOT publish a position

#### Scenario: Suggestion requires a viewed period

- GIVEN the period of the radar is not in view
- WHEN the user asks for a suggestion
- THEN the app MUST NOT start a suggestion
- AND it MUST report "Para sugerir, primero ve este período en el visor."

### Requirement: Analyze Viewed Period in the Viewer

"Analizar en el visor" MUST run only for the period in view and only when at least one radar is OPERATIONAL in that
period. It MUST run the normal analysis of each operational radar, in ascending order of radar number, and the normal
analysis MUST add one history entry per radar labelled "R n". Non-operational radars MUST be skipped and listed in the
confirmation. The entries MUST be selected together only when every radar completes. The figures of the run MUST equal
the figures of the plan for the same period (same terrain grid, same radar effective parameters, same position and same
WASM engine), with zero tolerance, except when the TypeScript engine is forced. A run that is cancelled, superseded or
fails MUST NOT select a partial union as the period's coverage, and it MUST report which entries remain in the history.

#### Scenario: Run on the viewed period

- GIVEN the period in view has two operational radars and one mined radar
- WHEN the user confirms "Analizar en el visor"
- THEN the app MUST analyse the two operational radars
- AND the confirmation MUST list the mined radar as skipped with its state

#### Scenario: Figures equal the plan

- GIVEN a completed run for a period
- WHEN the user compares the union of the history entries with the plan's figures for that period
- THEN the cell states and the coverage figures MUST be equal

#### Scenario: Run superseded by a change

- GIVEN a run is in progress
- WHEN the user changes the radar, the position, the terrain or the history
- THEN the run MUST stop
- AND the app MUST NOT select the union of the run
- AND it MUST report "El plan, el período o el radar cambiaron durante el análisis; no se mostró la unión."

#### Scenario: Viewer analysis lock

- GIVEN a suggestion is running
- WHEN the user asks to analyse the period in the viewer
- THEN the app MUST NOT start the analysis
- AND it MUST report "Ya hay una sugerencia de ubicación en curso."

### Requirement: Plan JSON With Closed Schema and Fingerprints

The plan SHALL be saved as a JSON document with `format: "geotradar-radar-plan"` and `version: 1`. The schema MUST be
closed: any unknown key MUST reject the document, as MUST any object with a non-plain prototype and any key named
`__proto__`, `constructor` or `prototype`. Every number MUST be finite. The document MUST store each terrain as a
reference (format, SHA-256 of its bytes, resolution, rows, columns, bounds and the SHA-256 of its canonical grid). It MUST
NOT store terrain grids, file names, terrain identifiers, analysis identifiers or results. Opening a document MUST be
fail-closed: an invalid document MUST NOT leave a partially loaded plan. A document with a version greater than 1 MUST be
rejected.

#### Scenario: Unknown key

- GIVEN a plan document with an extra key in a period object
- WHEN the user opens it
- THEN the app MUST reject the document with "El archivo no es un plan válido de GeotRadarSim."
- AND the current plan MUST stay unchanged

#### Scenario: Newer version

- GIVEN a plan document with `version: 2`
- WHEN the user opens it
- THEN the app MUST reject it with "Este plan se guardó con una versión más nueva de la app."

#### Scenario: Oversized file

- GIVEN a file larger than 1 MiB
- WHEN the user chooses it to open
- THEN the app MUST reject it before reading its content with "El archivo es demasiado grande para ser un plan."

#### Scenario: Results are not saved

- GIVEN a plan with calculated figures
- WHEN the plan is saved
- THEN the document MUST NOT contain figures or evaluation keys

### Requirement: Terrain Fingerprints When Reopening a Plan

When a plan is opened, each period with a terrain MUST become pending until its terrain is available. Example terrains
MUST load from the public samples and their file fingerprint MUST be verified. An STL or DXF terrain MUST be supplied by
the user. A file whose SHA-256 differs from the stored fingerprint MUST be refused with "Este archivo no es el terreno
guardado para «<período>»." and the period MUST stay pending. A file with the same fingerprint but a different canonical
grid fingerprint MUST be accepted with the notice "El terreno se reconstruyó distinto que al guardar; las cifras se
recalculan.", and the figures MUST be calculated again. While a period is pending, its states MUST show "Sin terreno" and
its figures MUST NOT be used.

#### Scenario: Wrong terrain file

- GIVEN a pending period with a stored SHA-256 fingerprint
- WHEN the user chooses a file with a different fingerprint
- THEN the app MUST refuse the file
- AND the period MUST stay pending

#### Scenario: Pending period in exports

- GIVEN a plan with a pending period
- WHEN the user exports the PDF or the CSV
- THEN the pending period MUST NOT appear as calculated

### Requirement: PDF and CSV Without Stale Figures or Internal Names

The PDF "Plan de monitoreo" and the CSV of the plan MUST contain only figures whose evaluation key equals the current key
of their period. The export MUST capture the plan's signature when the user clicks, MUST compare that signature after
every asynchronous step and before the download, and MUST cancel the download when the signature changed. Both documents
MUST NOT contain internal names: terrain identifiers, file names, sample names, analysis identifiers, or internal plan
identifiers (`P#`, `R#`). Non-finite values MUST NOT appear: the CSV MUST leave them empty, and the PDF MUST show "Sin
datos". The PDF MUST state in its annex that the plan is a geometric aid that does not calculate signal or detection. The
CSV header MUST state the classification thresholds as provisional and not certified.

#### Scenario: Plan changed during export

- GIVEN the user has started a PDF export
- WHEN the policy changes while the export is being generated
- THEN the app MUST NOT download the file
- AND it MUST report "El plan cambió mientras se generaba; vuelve a intentarlo."

#### Scenario: CSV without internal names

- GIVEN a plan with installed radars
- WHEN the CSV is exported
- THEN the file MUST NOT contain a terrain identifier, a file name or an internal radar identifier

#### Scenario: CSV numbers

- GIVEN a figure that is not finite
- WHEN the CSV is written
- THEN the cell MUST be empty
- AND the CSV MUST NOT contain the text `NaN` or `Infinity`

### Requirement: Gantt Chart in the Plan PDF

The PDF "Plan de monitoreo" MUST include the page "Carta Gantt de los equipos" right after the title page and before the
page "Línea de tiempo de instalaciones y reubicaciones". Each period MUST be a snapshot of the pit at its date, and the
bar of a radar MUST run from one snapshot to the next while the radar occupies the same position. A bar that starts at a
snapshot where the radar is not operational MUST be drawn faded. Installing, relocating, retiring and "falta planificar
la reubicación" MUST be marked with the same classification as "Qué pasa y cuándo". The page MUST use only lines,
rectangles, polygons and text, MUST NOT use text under 8 pt and MUST NOT let text overlap or leave the margins. The
page MUST be legible when projected: it MUST say when, where and why each radar is installed, relocated or retired
where it fits, and MUST count what does not fit. The "Informe para reunión" MUST NOT change.

#### Scenario: Complete dates in order

- GIVEN a plan of two or more periods whose dates are all valid and strictly increasing in plan order
- WHEN the PDF is exported
- THEN the Gantt page MUST place each snapshot on a time scale proportional to the days between the dates
- AND it MUST draw a line at each 1 January that falls strictly between the first and the last date
- AND it MUST label each of those years centred on its span (from its 1 January to the next 1 January, cut at the end of
  the axis), and the span before the first of those lines with the previous year, and MUST leave out a label that does
  not fit in its span with 2 mm to spare, keeping the line

#### Scenario: Snapshot labels that do not fit

- GIVEN snapshots so close that the name or the date of a period does not fit above its snapshot
- WHEN the PDF is exported
- THEN the page MUST NOT draw a name that keeps fewer than 3 characters of the original before the ellipsis
- AND it MUST draw a date whole or not at all
- AND two names of the same level MUST be at least 3 mm apart, and snapshots closer than that MUST go on two levels
- AND two dates of the same level MUST be at least 1.5 mm apart
- AND the first and the last period MUST always carry a label, reserved before the interior periods: when it does not
  fit at once, the interior neighbour at the same level MUST be left out instead
- AND the label of the first period MAY extend to the left over the column of radar names, never past the left margin
- AND a period whose name is drawn but whose date does not fit, even at 8 pt, MUST count as a period left without a
  label
- AND it MUST say how many periods were left without a label (name or date) and that their names and dates are in the
  timeline, using
  "Un período quedó sin rótulo por falta de espacio; su nombre y su fecha están en la línea de tiempo." or
  "N períodos quedaron sin rótulo por falta de espacio; sus nombres y fechas están en la línea de tiempo."

#### Scenario: Missing or unordered dates

- GIVEN a plan with a period without a valid date, or with repeated or out-of-order dates
- WHEN the PDF is exported
- THEN the Gantt page MUST draw the periods at equal distance
- AND it MUST say "Faltan fechas o no van en orden: los períodos se dibujan a igual distancia, no a escala de tiempo."

#### Scenario: Single period

- GIVEN a plan with a single period
- WHEN the PDF is exported
- THEN the Gantt page MUST exist and show only the milestones
- AND it MUST say "El plan tiene un solo período: la carta Gantt necesita al menos dos para dibujar tramos."

#### Scenario: Coordinates on the bars

- GIVEN a radar installed in a position
- WHEN the PDF is exported
- THEN each bar MUST carry the coordinates of its position as "E x · N y", with the same format as the period pages
- AND the text size MUST follow the bar height: 12 pt from 11 mm, 10 pt from 8 mm, 9 pt from 6.5 mm and 8 pt below
- AND when that text does not fit in the bar it MUST try the coordinates in one line at each smaller size down to 8 pt,
  one point at a time, then in two lines ("E x" above and "N y" below, centred in the bar, only when both lines fit in
  its height), then "Posición k" the same way, then nothing
- AND the width of every text on the page MUST be measured with the non-breaking space as wide as the viewer draws it,
  as a space
- AND the text MUST be white or dark, whichever has the higher contrast against the bar

#### Scenario: State on the faded stretch

- GIVEN a radar whose position no longer serves
- WHEN the PDF is exported
- THEN the faded bar MUST say the state of the position ("Minada", "Cubierta", "Sin datos" or "Fuera"), the same as the
  state on the period page and as the cells of the timeline page, except on the snapshot where those cells say
  "Instalar" or "Reubicar", and nothing else when it does not fit
- AND the first bar of each position in a row, even when faded, MUST say where it is, as "Minada · E x · N y", trying
  each size down to 8 pt before falling back to the state alone, which is also what a later faded bar of the same
  position says
- AND a first bar of its position that did not say where it is MUST be counted in the note under the legend
- AND two consecutive faded stretches in the same position with a different state MUST be two bars

#### Scenario: Reason below a relocation

- GIVEN a relocation
- WHEN the PDF is exported
- THEN the page MUST write its reason below the diamond, centred on it and moved inside the axis when it would leave it:
  "Se mina", "Cubierta por relleno", "Sin datos del terreno", "Fuera del terreno" or "Cambio planificado"
- AND the reason MUST come from the same classification as the event in "Qué pasa y cuándo"
- AND a reason that does not fit in its row MUST be left out, and so MUST one that comes within 1.5 mm of a text already
  drawn on the same line, the one drawn first winning
- AND a reason that is left out MUST NOT be cut, and MUST be counted in the note under the legend
- AND the text under a diamond MUST have a background of the colour of its row, 0.6 mm wider on every side, so that the
  line of the period does not cross it

#### Scenario: Where the radar goes in the last snapshot

- GIVEN a radar installed or relocated in the last period, which has no bar after it
- WHEN the PDF is exported
- THEN the page MUST write its coordinates below the diamond, on the line after the reason (on the first line when
  the diamond has no reason, and on the second even when its reason was left out), with the same size, colour, inward
  shift and fit rule as the reason
- AND coordinates that do not fit MUST be left out and counted in the note under the legend, and so MUST coordinates
  that would touch a text already drawn under the row (a reason or other coordinates) or put their background over it

#### Scenario: What does not fit is counted

- GIVEN reasons left out, or bars that carry coordinates but ended in "Posición k" or in no text, or coordinates of the
  last snapshot left out
- WHEN the PDF is exported
- THEN the page MUST say below the legend "En el gráfico no caben N motivos y M ubicaciones." (without the part that
  is zero, and with "1 motivo" and "1 ubicación" in the singular), counting exactly what was not drawn
- AND the verb MUST be "cabe" when there is a single part and its count is 1 ("En el gráfico no cabe 1 motivo."), and
  "caben" otherwise
- AND it MUST follow it with "El detalle de cada cambio está en la línea de tiempo (página 3) y en la página de cada
  período.", on the same line

#### Scenario: The date of a relocation

- GIVEN a relocation
- WHEN the PDF is exported
- THEN the legend MUST say "Reubicar (antes de esa fecha)" and the annex MUST say that a relocation must be done before
  the date of its diamond

#### Scenario: Rows that adapt to the number of radars

- GIVEN a plan with between 1 and 8 radars
- WHEN the PDF is exported
- THEN the rows MUST be up to 45 mm tall and share the space down to y = 170 mm
- AND the bars MUST be between 5 and 13 mm tall and the milestones between 3.2 and 8 mm, in proportion to the row, and a
  milestone MUST NOT be larger than the distance to the next milestone of the same row minus 1 mm (never below 3.2 mm)
- AND the radar names MUST be 14 pt when the row is at least 36 mm tall, 12 pt from 18 mm and 10 pt otherwise
- AND the reason below a relocation MUST be 10 pt when the row is at least 36 mm tall, 9 pt from 18 mm and 8 pt
  otherwise

#### Scenario: Type for projecting

- GIVEN any plan
- WHEN the PDF is exported
- THEN the period names MUST be 10 pt bold and their dates 9 pt, down to 8 pt to fit, unless that leaves a period
  without its name or its date, in which case the page MUST be laid out again at 9 pt and 8 pt and the note MUST count
  what that layout leaves out
- AND the year labels and the legend MUST be 9 pt

#### Scenario: Pointer to the timeline page

- GIVEN any plan
- WHEN the PDF is exported
- THEN the page MUST end with "El detalle de cada cambio está en la línea de tiempo (página 3) y en la página de cada
  período.", in 9 pt body colour, in one line, which carries the count of what does not fit when there is one
- AND no element of the page MUST go below y = 192 mm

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
page "Línea de tiempo de instalaciones y reubicaciones". Each period MUST be a snapshot of the pit at its date. The
chart MUST have one row per location, not one per radar, so that a radar that moves is not read as one that stays: a bar
shows which radar occupies the location and for how long, an arrow marks each move with its reason, hatching marks a
location that was left because it no longer served and "Libre" says that it is empty until another radar arrives. A bar
that starts at a snapshot where the radar is not operational MUST be drawn faded. Installing, relocating, retiring and
"falta planificar la reubicación" MUST be marked with the same classification as "Qué pasa y cuándo". The page MUST use
only lines, rectangles, polygons and text, MUST NOT use text under 8 pt and MUST NOT let text overlap or leave the
margins. The "Informe para reunión" MUST NOT change.

#### Scenario: One row per location

- GIVEN a plan with radars installed in positions
- WHEN the PDF is exported
- THEN the chart MUST have one row for each distinct text of coordinates "E x · N y" together with the elevation in
  whole metres ("no elevation" when there is none), shared by every stay of any radar at that text and elevation, and a
  stay without coordinates MUST have a row of its own
- AND the same coordinates at another elevation, as happens after mining, MUST be another row, each with its own name
  and the same coordinates
- AND the rows MUST follow the order of the plan: radar by radar and, within each radar, in time order, each location
  placed the first time a stay uses it, so that the origin and the destination of a move are together whenever the
  destination was not used by an earlier radar
- AND two stays in the same location that overlap in time MUST go in separate rows of that location, the second right
  below the first, with the same name and the same coordinates, and the bars of a row MUST NOT overlap
- AND a location that nobody occupies MUST NOT have a row

#### Scenario: Name and coordinates of a row

- GIVEN a row
- WHEN the PDF is exported
- THEN the left column MUST be 30 mm wide and carry the name "Cota n m", with n the installation ground elevation of the
  stays of that row rounded to metres like `roundTenths` (a half goes away from zero and the sign is kept) and a
  non-breaking space as thousands separator ("Cota 1 010 m"), in 12 pt bold, down to 9 pt to fit, and the coordinates
  below in 8 pt, in one line when they fit in 28 mm and otherwise split at " · " into two lines ("E x" and "N y")
- AND the name MUST go down in size, to 9 pt at least, when the block does not fit in the row height minus 1 mm, and the
  coordinates MUST never be smaller than 8 pt nor cut
- AND without an elevation the row MUST carry only the coordinates, and without coordinates "Sin coordenadas"
- AND the block MUST be centred in the row and MUST NOT touch the milestone of the first snapshot

#### Scenario: Bars with the radar and the time

- GIVEN a stay of a radar
- WHEN the PDF is exported
- THEN its bar MUST have the colour of the radar and the text "Equipo k · duración", then "Equipo k" and, when neither
  fits, no text, trying each size down to 8 pt one point at a time and with the colour of the highest contrast
- AND the duration MUST be "N días" or "1 día" under 30 days and, from 30 days, "N meses" or "1 mes" with
  N = max(1, round(days / 30.4375)), and MUST be left out when the periods are evenly spaced
- AND a faded bar MUST say "Equipo k · estado", then the state ("Minada", "Cubierta", "Sin datos" or "Fuera"), then
  "Equipo k", and nothing when none fits
- AND a radar without its name on a bar MUST NOT be counted as left out, because the legend carries its colour

#### Scenario: Location that no longer serves and "Libre"

- GIVEN a radar that leaves a location whose position no longer served
- WHEN the PDF is exported
- THEN the row of that location MUST show hatching, at the height of the bar, from the snapshot of the move to the start
  of the next stay in that location or to the last snapshot, made of lines at 45 degrees of 0.25 mm every 2.2 mm cut to
  the rectangle by computing the segments, with a text "Minada en Año 1" ("Fuera del terreno en Año 1" for "Fuera") or,
  when it does not fit, "Minada", in 9 pt over a white patch
- AND the snapshot in the text MUST be the first one in which the position stopped serving, counted backwards from the
  move within the stay while the state is the same, and the snapshot of the move when it stopped serving at that very
  one; the hatching MUST still start at the snapshot of the move
- AND there MUST NOT be hatching when another stay occupies the location at the snapshot of the move, nor when the
  stretch has no length
- AND each gap between two stays in the same location that no hatching covers MUST be drawn as a rectangle of the height
  of the bar with a dashed edge of 0.3 mm and the word "Libre" in 9 pt when it fits

#### Scenario: Moves with their reason

- GIVEN a relocation to another location
- WHEN the PDF is exported
- THEN the chart MUST draw a full arrow at the snapshot of the move when the destination is on the same sheet, the
  arrow reaches its diamond and its vertical stretch does not pass through the box of a milestone of an intermediate
  row: it goes from the edge of the bar of the origin to the edge of the destination diamond measured at its own x (its
  tip when the arrow is not shifted), with a white halo of 1.4 mm and a line of 0.5 mm with an arrowhead of 2.6 by 2 mm
- AND the arrows of one sheet MUST be drawn with all the halos first and then all the lines
- AND arrows of the same snapshot on the same sheet whose vertical stretches touch MUST be spread in x, ordered by the
  row of origin, with a step of `clamp((milestone - 0.8) / (k - 1), 1, 1.8)` mm for k of them, the whole group shifted
  to stay 0.5 mm inside the axis, and a lone arrow MUST stay at x
- AND an arrow that ends up farther than half the milestone minus 0.4 mm from the tip of its diamond MUST become a move
  with a label
- AND any other move (the full arrow would pass through a milestone of another row, or the destination is on another
  sheet) MUST be a move with a label: a short arrow of 3.5 mm with a halo from the edge of the bar of the origin towards
  the destination, and next to it, trying the texts in order, "reason · pasa a destination", "Pasa a destination"
  and "reason" (on the same sheet) or "reason · pasa a destination, pág. N", "Pasa a destination, pág. N" and
  "Pasa a la pág. N" (on another sheet, with N the page of the PDF of the destination row), where the destination is
  the name of the row or "otra ubicación"; the arrow stays even when no text fits, and then the move counts as left
  out
- AND the arrival from another sheet MUST say "Viene de la pág. N" (N the page of the origin) to the left of its
  diamond when it fits, and when it does not it MUST be left out without being counted
- AND the reason, from the same classification as the event in "Qué pasa y cuándo" ("Se mina", "Cubierta por
  relleno", "Sin datos del terreno", "Fuera del terreno" or "Cambio planificado"), MUST try four places in order
  and keep the first that does not clash: to the left of its arrow next to the bar of the origin, ending 1.2 mm before
  it; to its right, from 1.2 mm; and the same two sides next to the bar of the destination, on the side that faces the
  origin; the text goes below the bar when the move goes down and above it when it goes up, with a background patch
- AND for the texts the box of an arrow MUST have two parts: the shaft, its line plus a clearance, and the head, which
  is half the width of the head plus 0.3 mm (1.3 mm) to each side of the axis and as tall as the head; this holds for
  the own arrow and for the arrows of others, and no patch MUST cut the shaft or the head of any arrow
- AND a text at the height of the head of its own arrow (always the text of a move with a label) MUST be placed
  1.3 mm from the axis of the arrow plus the margin of its patch (so the patch leaves 0.3 mm to the head), and when it
  no longer fits there the next text of the chain is tried and, if none is left, the move counts as left out
- AND the patch of every text that has one MUST stay inside the margins of the page, not only its ink
- AND a text that does not fit in its row or that touches a bar, a milestone, an arrow or a text already drawn MUST be
  left out and counted in the note under the legend
- AND the text of a bar, of a hatching and of "Libre" MUST go in the widest stretch of its rectangle that no arrow or
  milestone takes (the arrow box is its line plus half the halo and 0.3 mm, and its head 1.3 mm to each side of the
  axis), and the patch of a hatching MUST NOT cover an arrow

#### Scenario: Order of drawing and milestones

- GIVEN any plan
- WHEN the PDF is exported
- THEN the page MUST draw the bars first, then the hatching and the "Libre" rectangles, then the arrows, then the
  milestones and finally the texts with their patches, so that no milestone is cut
- AND several milestones of the same snapshot and row MUST go side by side: the arrival or installation at x and the
  others to its left, 0.4 mm apart and in the order retirement, then pending
- AND a milestone MUST NOT be larger than the distance to the next milestone of the same row minus 1 mm (never below
  3.2 mm), counting those placed side by side
- AND when the snapshots are so close that milestones do not fit at 3.2 mm, the milestones MUST shrink together down to
  2.4 mm to leave 0.3 mm free next to the milestones of the neighbouring snapshots, and only below that minimum MAY they
  touch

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
- AND the label of the first period MAY extend to the left over the column of row names, never past the left margin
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

#### Scenario: More than 9 locations

- GIVEN a plan with more than 9 locations
- WHEN the PDF is exported
- THEN the chart MUST go on as many sheets as `max(1, ceil(rows / 9))`, the rows shared in order and evenly (the sheets
  differ by at most one row and the first ones carry the extra row, so that 25 rows give 9, 8 and 8)
- AND the first sheet MUST be titled "Carta Gantt de los equipos" and the next ones "Carta Gantt de los equipos
  (continuación)", each with the scale note, the period labels, the years, the legend, the note and the pointer
- AND the note of each sheet MUST count only its own omissions
- AND the page count of the PDF MUST be the number of periods plus 4 plus the number of sheets of the chart, which is
  the same as before when the chart has one sheet, and the footer MUST number the pages accordingly

#### Scenario: No radar installed

- GIVEN a plan without any radar installed
- WHEN the PDF is exported
- THEN the sheet MUST say "No hay equipos instalados en el plan." in 10 pt body colour under the period labels

#### Scenario: Legend

- GIVEN any plan
- WHEN the PDF is exported
- THEN the legend MUST list, in this order, a colour square with the name of every radar of the plan; then "Instalar",
  "Reubicar (antes de esa fecha)", "Traslado" (a short arrow), "Retirar" and "Falta planificar la reubicación"; then
  "Equipo en una ubicación que ya no sirve" (a grey bar at 0.45), "Ubicación que se dejó porque ya no servía" (hatching)
  and "Libre" (a dashed edge), in at most 3 lines of 9 pt

#### Scenario: What does not fit is counted

- GIVEN reasons left out
- WHEN the PDF is exported
- THEN the page MUST say below the legend "En el gráfico no caben N motivos." (with "En el gráfico no cabe 1 motivo."
  in the singular), counting exactly what was not drawn on that sheet
- AND it MUST follow it with "El detalle de cada cambio está en la línea de tiempo (página N) y en la página de cada
  período.", on the same line, with N = 2 + the number of sheets

#### Scenario: The date of a relocation

- GIVEN a relocation
- WHEN the PDF is exported
- THEN the legend MUST say "Reubicar (antes de esa fecha)" and the annex MUST say that a relocation must be done before
  the date of its diamond

#### Scenario: Rows that adapt to the number of locations

- GIVEN a sheet with between 1 and 9 rows
- WHEN the PDF is exported
- THEN the rows MUST be up to 45 mm tall and share the space left by the legend of up to 3 lines, the note and the
  pointer, without going below y = 192 mm, and in the worst case (two levels of labels, a legend of 3 lines and 8
  radars) each row MUST be at least 11.85 mm tall, what the reason of a move needs (a bar of 5 mm and, on each side,
  0.7 mm, the 8 pt text and 0.1 mm)
- AND the bars MUST be between 5 and 13 mm tall and the milestones between 3.2 and 8 mm (down to 2.4 mm when the
  snapshots are close), in proportion to the row
- AND the reason of a move MUST be 10 pt when the row is at least 36 mm tall, 9 pt from 18 mm and 8 pt otherwise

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
- THEN every sheet MUST end with "El detalle de cada cambio está en la línea de tiempo (página N) y en la página de cada
  período.", with N the real page of the timeline, in 9 pt body colour, in one line, which carries the count of what
  does not fit when there is one
- AND no element of the page MUST go below y = 192 mm

#### Scenario: Reading guide in the annex

- GIVEN any plan
- WHEN the PDF is exported
- THEN the annex MUST say that each row of the Gantt chart is a location with its elevation and its coordinates, that
  the bar shows which radar occupies it and for how long, that the arrow marks each move with its reason, that the
  hatching marks a location that was left because it no longer served, with the snapshot in which it stopped serving and
  without evaluating it again afterwards, and that "Libre" says that it stays empty until another radar arrives, with
  "Libre" between « and »


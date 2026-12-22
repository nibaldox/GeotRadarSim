# 📡 GeotRadarSim — Getting Started Guide

This guide explains the browser app's terrain, geometric LOS, and sensitivity workflows. The outputs are geometric estimates on a gridded terrain surface, not measured radar performance.

---

## What this tool does

GeotRadarSim evaluates whether terrain-grid samples are geometrically within configured range/elevation/azimuth limits and unobstructed by the triangulated grid surface. It does **not** calculate SNR, received power, detection probability, RF propagation, or field performance. Do not interpret a color or percentage as a validated radar measurement.

---

## Step 1 — Load terrain

Choose one of the following:

### Load the synthetic example

Click **Terreno sintético**. The app loads a bundled synthetic open pit of about 1.4 × 1.1 km (benches, berms, ramp, phases and a waste dump; 301 m of relief). It was generated from scratch with fixed parameters and seed, contains no real survey data, and is meant for trying the app. The 2 m grid (680 × 536 nodes) is stored in `frontend/public/samples/` with 1 cm height precision. It was generated with the previous importer (IDW, sampled facets); importing its source STL today gives an equivalent grid (mean difference 0.2 m) but not an identical one. It loads at the import resolution or 2 m, whichever is coarser; coarser grids are rebuilt from the 2 m base by inverse-distance weighting (IDW).

### Upload DXF or STL

1. Click **Upload DXF / STL**.
2. Select a `.dxf` or `.stl` file.
3. The browser worker converts its coordinates to a regular elevation grid. The upload dialog previews the file before importing: for STL it shows **Triángulos** (the facet count); for DXF, **Puntos analizados** (the points read).

DXF point, line, 3D-face, polyline, and lightweight-polyline coordinates are read as terrain samples. STL input may be ASCII or binary. An STL is turned into the grid by rasterizing its triangles: each node takes the elevation of the triangle that contains it (linear interpolation); where triangles overlap, the highest one wins; nodes that no triangle covers stay without data. All facets are used, with no sampling. LOS is still computed on the resulting grid, not ray-traced against the original STL mesh. DXF points are gridded by local inverse-distance weighting (IDW), not Delaunay triangulation.

If the grid has nodes without data **inside** the terrain contour, the **Terreno** section shows "Terreno con huecos: N nodos sin dato dentro del contorno". They appear dark in the viewer and are left out of the analysis; the usual cause is a missing triangle or a gap in the STL. Nodes without data **outside** the contour (the edge of an irregular pit outline) are normal and do not trigger the notice.

### Grid resolution

The **Grid Resolution** slider ranges from 0.5 m to 5 m (initial value 1 m) and sets the terrain-grid spacing used for uploaded terrain and for the synthetic example (never finer than 2 m for the example). Smaller spacing creates more grid samples; the app's grid and LOS-work limits still apply.

Grid nodes are spaced from each X/Y minimum by the selected resolution. A span divisible by the resolution (within floating-point tolerance) includes its endpoint; a non-divisible span is truncated at the last node not beyond the requested/input maximum. Metadata maxima report that real last node—for example, 200 m at 3 m resolution gives 67 nodes ending at 198 m. Each axis requires at least two nodes, so an extent shorter than one resolution is rejected rather than producing a degenerate surface.

> DXF elevation: `POINT` uses its parsed `position`; `LWPOLYLINE` uses a finite vertex Z when present and otherwise falls back to the entity's finite elevation. Missing or non-finite required coordinates/elevations are rejected rather than converted to zero.

---

## Step 2 — Configure the viewpoint limits

Choose one of the bundled profile labels in **Radar Model**, then optionally set minimum/maximum range, minimum/maximum elevation, azimuth center, and scan aperture. Distances are in metres and angular limits are in degrees. The azimuth convention is 0° north, 90° east, 180° south, and 270° west.

The selected model names use hard-coded local software profiles; they are **not validated operating limits**. GroundProbe SSR-FX, IBIS-ArcSAR360 and Reutech MSR default to 50–2500 m and −60° to +60° elevation. CHCNAV PS-2000 defaults to 50–5000 m and −30° to +30° elevation; its maximum range and vertical adjustment are taken from the manufacturer's December 2025 datasheet, while its 50 m near limit is an application default because that datasheet publishes none. GroundProbe SSR-FX and Reutech MSR use a −75° to +75° azimuth sector; IBIS-ArcSAR360 and CHCNAV PS-2000 use 360°. Override them only with values appropriate to the scenario you are evaluating.

If either azimuth center or aperture is entered, an omitted center defaults to 0° and an omitted aperture uses that profile's configured horizontal width. The configured horizontal range is a geometric cutoff, not a statement about the actual instrument's detection range.

**Tiempo de escaneo (min)** is the time for the full factory azimuth sector. The application defaults are 4 min for GroundProbe SSR-FX, IBIS-ArcSAR360 and Reutech MSR, and 2 min for CHCNAV PS-2000. These are app defaults or values entered by the user, not manufacturer data; only PS-2000 matches its datasheet (360° in 120 s). Set an override in **Parámetros**; changing it invalidates the current result and requires **Aplicar**. Wall time scales proportionally with the smallest azimuth arc containing visible grid nodes, within the current area to monitor when valid, and ignores elevation. If that area contains no valid nodes, all visible nodes are used. An aperture override wider than the factory sector can produce a wall time longer than the configured time. For multiple radars scanning in parallel, the network time is the slowest radar. The figures appear in **Resultados**, the figures bar, history detail, the meeting report and CSV.

### Custom radar profiles

Click **Radar personalizado** below the model selector to define your own profile: a name (unique, up to 40 characters), an optional manufacturer, an optional **Banda** (band: **Sin especificar**, **X**, **Ku** or **Otra**), minimum/maximum range in metres (up to 100 000 m), minimum/maximum elevation in degrees (−90° to +90°), and the coverage, either **360°** or **Sector** centred on 0° with an aperture of 1°–359°. **Guardar** validates the values, adds the profile at the end of the selector under **Personalizados** and selects it; **Cancelar** discards the form. Custom profiles work like the bundled ones in LOS, the radar network and the exports, and their values are yours, not manufacturer data.

Profiles are stored only in this browser's local storage (up to 20); nothing is uploaded, and they do not follow you to another browser or device. Clearing the site data removes them. To delete one, select it and click **Eliminar perfil**; a profile used by a placed radar cannot be deleted until that radar is removed. Earlier history entries are kept; the analysis freezes the scan time and factory sweep as well as the profile id, so the scan figure remains available even if the profile is deleted. When you reactivate one whose profile was deleted, **Resultados** notes that the profile no longer exists; model-dependent figures other than the frozen scan data can show no data, and re-running it reports that the radar model was not found. A profile deleted in another tab disappears from the selector here too. To edit a profile, delete it and create it again.

Custom profiles also accept a scan time in minutes; profiles saved before this field existed load with 4 min. They also accept the optional **Banda**; profiles saved before this field existed load with **Sin especificar**, and because a profile cannot be edited, giving one a band means creating it again.

Names and manufacturers must contain at least one letter or digit and cannot include control, invisible-formatting or line-separator characters. The three PDFs (the technical report, the meeting report and the plan PDF) use a Latin-1 font, so characters outside that range (for example, many non-Latin scripts, emoji or symbols) print in them as an ASCII equivalent ("≥" as ">=") or as "?", even though they display unchanged in the app.

---

## Step 3 — Place the viewpoint and run LOS

Click a point on the rendered terrain. The app places the viewpoint 2 m above the sampled surface and starts a LOS analysis. You can also enter X/Y/Z coordinates in the position controls and apply them.

The straight ray is checked against triangles of the generated terrain grid. The imported STL faces are not tested directly.

---

## Step 4 — Read LOS states and metrics

Each finite terrain target is checked against the configured horizontal range and elevation/azimuth limits. The resulting cell states are:

| State | Meaning |
|---|---|
| `NODATA` | The target terrain sample has no finite elevation |
| `OUT_OF_RANGE` | The target is outside the configured horizontal range |
| `OUTSIDE_FOV` | The target is outside the configured elevation or azimuth limits |
| `UNKNOWN_RAY` | A portion of the ray crosses the grid without a valid terrain triangle |
| `SHADOW` | A valid terrain triangle obstructs the geometric ray |
| `VISIBLE` | The target is within the configured limits and no traversed terrain triangle obstructs the ray |

The displayed percentages use only candidate states `VISIBLE`, `SHADOW`, and `UNKNOWN_RAY`:

- **Coverage** = `VISIBLE / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100`.
- **Completeness** = `(VISIBLE + SHADOW) / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100`.
- `NODATA`, `OUT_OF_RANGE`, and `OUTSIDE_FOV` are not included. If there are no candidate samples, both percentages are `null`/no data, not 0%.
- **Visible area** is the visible sample count multiplied by grid resolution squared. It is a planimetric grid estimate, not an exact 3D slope area.

The terrain-layer quality display is geometric and offers two modes:

- **Surface incidence (Incidencia superficial)** — for `VISIBLE` cells, the 0–1 alignment of the terrain surface normal with the LOS direction from terrain to radar. Distance is not a multiplier: the configured maximum range only gates which cells are eligible for LOS and cannot change the score of a cell that stays `VISIBLE`.
- **Movement projection (Proyección del movimiento)** — the |dot| projection of the LOS onto the terrain's maximum-slope direction. One contributor scores `|dot|`; several contributors use `sqrt(sum(dot_i²) / observer_count)` (RMS).

Neither index is SNR, received signal power, or validated signal quality.

The **Bandas de calidad** panel holds the shared classification bands: provisional defaults `media ≥ 0.3`, `alta ≥ 0.7`, editable between 0 and 1. Editing them reclassifies existing results without rerunning LOS; invalid thresholds are rejected with a visible message instead of being reordered silently. Classification runs in Float32 so the summary counts always match the painted colors (strict half-open bands: low `[0, media)`, medium `[media, alta)`, high `[alta, 1]`). These bands are not equipment-certified detection thresholds.

Unobserved states (`NODATA`, `OUT_OF_RANGE`, `OUTSIDE_FOV`, `UNKNOWN_RAY`, `SHADOW`) and cells without an available index are transparent and show the base terrain; a measured `0.0` is data and stays colored in the low band. Transparency alone does not identify its cause — for example, it does not identify shadow.

The quality summary (global panel and per-entry history cards) reports **useful coverage** over the shared target **Topografía válida completa** — every finite terrain node, independent of the radar footprint — with its nominal planar useful area, and separately the low/medium/high/no-index **distribution** over visible cells plus the medium+high share of what is visible. When the result is from an earlier run or another terrain, the summary states that the geometric index is not available and asks you to recalculate instead of showing zeros.

---

## Step 5 — Combine multiple analyses (optional)

1. Run separate analyses from different positions and/or with different configured limits.
2. In **History**, select the entries to include. Their states are combined on the same terrain grid; for finite terrain samples, a cell is `VISIBLE` if at least one selected individual analysis marks it `VISIBLE`.
3. The merged coverage overlay and metrics update from the selected per-cell results. This is a geometric union; it does not add or combine radar signals.
4. The merged quality layers combine the individual values per cell: surface incidence takes the maximum individual finite value and movement projection uses the RMS across contributing analyses. Missing values are excluded, not counted as zeros.

---

## Interference risk between radars (optional)

With analyses in the **History** of the same terrain, the app compares radar pairs and shows a **Riesgo de interferencia** (interference risk) warning per pair, with a level, the reason and the distance between the antennas. It is a geometric estimate from the frequency band, the line of sight between the two antennas, each radar's azimuth sector and elevation limits, and the terrain wall both radars see. It does **not** calculate received power, interference probability or measurement error.

The levels, as the app labels them:

| Level | Meaning |
|---|---|
| **Riesgo alto** | Same band: the antennas see each other and each radar points at the other. |
| **Riesgo medio** | Same band: the antennas see each other and only one points at the other. |
| **Riesgo bajo** | Same band: they see each other without pointing at each other, or terrain stands between the antennas and both see part of the same wall. The terrain can hide the viewer line in this case. |
| **Sin riesgo identificado** | Different bands, or same band with terrain between the antennas and no wall in common. This does not guarantee the absence of interference. |
| **Sin datos** | A band is missing, the analysis is from before this version, an antenna is outside the terrain or below it, or the line between the antennas crosses holes. Two profiles that both have the band **Otra** also give **Sin datos**: the app cannot know whether they coincide. **Otra** against **X** or **Ku** counts as a different band. |

What is compared: with one analysis selected, that analysis against every other history entry of the same terrain, selected or not — including positions published by **Sugerir ubicación** and discarded ones. With two or more selected analyses, only the pairs among the selected ones: the network that will operate together. The line in each history entry's detail is the exception: it always compares that entry against the whole history of the terrain, even when two or more are selected. In that case **Resultados**, the figures bar and the 3D panel (selected ones only) can say **Sin riesgo identificado** while an entry's detail names a **Riesgo medio** with another entry.

Where it appears: **Resultados**, the figures bar, the history detail, the 3D sensitivity panel (with two or more), a line in the viewer — solid for **alto**, dashed for **medio**, dotted for **bajo**, with a **Riesgo de interferencia** row in the legend while lines are drawn — the meeting report and the CSV. The technical PDF and the **Plan** tab do not carry it.

The bundled profiles carry a band taken from publications and datasheets (an FCC filing for SSR-FX, SANIRE 2022, JISDM 2019 and the CHCNAV PS-2000 datasheet, which states no exact frequency), not validated specifications: **X** for GroundProbe SSR-FX and Reutech MSR, **Ku** for IBIS-ArcSAR360 and CHCNAV PS-2000. Custom profiles take the **Banda** you saved. When you type the position, the elevation (Cota) should include the antenna height; a click on the terrain places the radar 2 m above the surface (Step 3). Coverage, quality and sensitivity figures do not change, and the CSV adds the interference rows only with two or more radars. In the CSV the distance has one decimal (the screen shows whole metres) and the shared wall is in hectares with four decimals, or six when a single small cell would show as 0.0000 (a 0.5 m cell is 0.000025).

---

## Step 6 — Geometric sensitivity (optional)

1. Select one or more individual analysis entries in **History**.
2. In **Sensibilidad Geométrica 3D**, choose the layer mode **Proyección del movimiento** (or **Incidencia superficial**) and click **🗺️ Calcular Mapa de Sensibilidad 3D**.
3. The calculation uses a selected analysis at a cell only when that analysis's own LOS state is `VISIBLE` there. One visible viewpoint produces `|dot|`, the absolute projection of the LOS direction onto the terrain's maximum-slope direction. Multiple visible viewpoints produce `sqrt(sum(dot_i²) / observer_count)` (RMS).
4. Cells without an eligible visible viewpoint/finite terrain gradient are no-data and transparent. A valid computed zero remains a value, not no-data.

The layer-mode labels refer to the two geometric indices and their one-/multi-viewpoint presentation on the 3D terrain. This index is dimensionless and is not an SNR value, a pseudoinverse/eigenvalue calculation, or a physical RF sensitivity model.

---

## Plan by pit periods

The **Plan** tab plans where each radar goes as the pit is excavated. It compares up to ten topographies of the same pit (periods) and, for each radar and period, shows whether its position is still usable.

This is a geometric aid for placement, **not a mine plan**. It does not schedule excavation, model benches or slope stability, and it does not calculate signal, SNR or detection probability. The topographies of future periods are assumptions made by whoever prepares them.

### The Plan tab

The sidebar has two tabs, **Análisis** and **Plan**; the app remembers the tab you last used, and a green dot on **Plan** means a plan is open. The fixed footer changes with the tab: in **Análisis** it holds the analysis exports; in **Plan** it holds **Calcular todos**, **PDF del plan** and **CSV del plan** (plus any plan alert and the calculation progress). **Guardar plan** and **Abrir plan** are the icons at the top of the tab, next to the one-line summary of the plan.

With a plan open, the tab has four sections: **Cobertura por período**, **Períodos**, **Equipos** and **Ajustes del plan** (the **Umbral de minado (m)**; collapsed by default). The **Cobertura por período** chart draws one bar per period with the network's useful coverage. The bars start at zero and the tallest one is the period with the most coverage. Each bar shows its figure with the same rounding as the period row (`red x %`), and the names of the periods go underneath when they fit. A period with a terrain that has not been calculated reads **Sin calcular** (a dashed outline and "—"), and a period without a terrain reads **Sin terreno** (no bar). Clicking a bar shows that period in the viewer, with the same confirmation as the period bar when the History has user entries.

Two jumps connect the tabs: clicking a period in the bar above the viewer takes you to **Plan**; and **Sugerir ubicación** in a radar's detail takes you to **Análisis**, where the **Sugerir ubicación** section opens.

### Start with the example plan

Open the **Plan** tab and click **Plan de ejemplo**. The app loads nine synthetic periods (**Actual**, **T1**, **T2**, **T3**, **Año 1**, **Año 2**, **Año 3**, **Año 4**, **Año 5**) and two radars, **Equipo 1** and **Equipo 2**, with the GroundProbe SSR-FX profile. **Equipo 1** starts on the suggested crest; that position is mined in **Año 1**, so earlier periods warn "Se mina en Año 1" and the radar is relocated in **Año 1**. **Equipo 2** stays operational at its position throughout the plan. If the analysis history is empty, the viewer opens on **Actual**. The periods carry dates: **Actual** is the first day of the current month and the next ones fall 3, 6, 9, 12, 24, 36, 48 and 60 months later. Click **Nuevo plan** to start with an empty plan.

If a saved plan refers to the previous example's `p1`–`p3` terrains, it is rejected without changing the current plan. The app says: «Este plan usa terrenos del ejemplo anterior, que ya no están disponibles. Para ver el ejemplo nuevo, recarga la página y elige «Plan de ejemplo».» No terrain is substituted or migrated.

### Load a terrain for each period

Each period has a name (up to 60 characters), an optional date and a terrain. Open a period row and click **Cargar STL / DXF** to load its terrain; the file rules are the same as in Step 1. All periods of a plan must share one grid resolution: the first loaded terrain sets it, and a terrain with a different resolution is rejected ("Todos los períodos deben tener la misma resolución."). The first terrain uses the **Resolución de importación**; if its grid would exceed 1,000,000 cells at that resolution, the app picks the finest coarser resolution that fits and shows a notice with the resolution used. The terrains of the other periods must fit at that resolution; otherwise the app says how many cells the terrain needs and the period does not change. Periods share one local coordinate frame; the app does not reproject them.

Click **Agregar período** (at the end of **Períodos**) to add a period. It copies the radar placements and the area of the last period. Click **Agregar equipo** (at the end of **Equipos**) to add a radar: it copies the profile, overrides and scan time selected in the **Radar** section, and it stays **Sin instalar** in every period until you place it.

### Radar states and the mining threshold

Each radar has one state per period. The **Umbral de minado (m)** (in **Ajustes del plan**; default 2 m, from 0.1 m to 50 m) compares the terrain elevation at the radar position with the elevation measured where the radar was installed:

| State | Label in the app | Meaning |
|---|---|---|
| Operational | **Operativa** | The ground is within the threshold. |
| Mined | **Minada: reubicar** | The ground at the position is lower than the installation elevation by more than the threshold. |
| Covered by fill | **Cubierta por relleno: reubicar** | The ground at the position is higher by more than the threshold. The same threshold applies upwards; this is a design choice of the feature. |
| No data | **Sin datos: reubicar** | The position has no terrain data. |
| Outside | **Fuera del terreno: reubicar** | The position is outside the terrain. |
| Not installed | **Sin instalar** | The radar is not placed in this period. |
| No terrain | **Sin terreno** | The period has no terrain loaded yet. |

The comparison is strict: a change exactly equal to the threshold is still **Operativa**. A radar's detail also warns about later periods where the same position stops working, for example "Se mina en Año 1", so you know when to relocate it.

### How to read the figures

Figures are shown for operational radars only (other radars show "—"):

- **Cobertura útil**: the share of the period's valid terrain nodes that the radar covers usefully. It uses the same useful-coverage metric as **Resultados**.
- **Visibilidad**: the share of candidate cells that are in line of sight.
- **Área útil**: useful area, in hectares.
- **Cobertura del área**: coverage of the area to monitor. It appears only when the period has an area.
- **Cambio desde la instalación**: change in percentage points since the installation period, for the same position. Each period's percentages are measured against that period's own terrain, which changes as the pit is excavated, so a change is not only radar coverage loss.

If a figure does not match the current configuration (thresholds, metric, area, radars, positions or terrain), the app shows **Sin calcular** instead of an old value. The network-level useful coverage ("Red (unión)") appears on each period's row (as "red x %") and in its detail, and in the PDF and CSV exports.

### Calculate: "Calcular todos"

Figures are computed only for operational radars. Click **Calcular todos** (in the footer of the **Plan** tab) to compute every period with a terrain whose figures are missing or outdated. Progress reads "Calculando período i de n…", and **Cancelar** stops it. Selecting a period also computes its figures if they are missing. Exports compute any missing figures first. These calculations run in the plan's own channel: they do not change the **History**, the active terrain or the viewer.

### View a period: "Ver período"

The period bar above the viewer lists the periods that have a terrain. Clicking a period (or a bar of **Cobertura por período**, or **Ver en el visor** in its detail) makes that period's terrain the active terrain. The viewer shows one terrain at a time, so this **clears the History**, the radar position, the deployed radars and the area drawn in the viewer. If the History has user entries, the app asks first: "Ver «<período>» borra el historial del terreno actual y calcula su cobertura." Click **Ver** to confirm or **Cancelar** to keep the current terrain. The plan, its states and its figures are kept.
Switching periods does not ask for confirmation while every history entry matches an operational radar of the viewed period, including during calculation.

When the period is shown, its operational radars' coverage is calculated and painted automatically. The Radar section
is left with the last team that was run (Equipo 2 in the example). The progress and Cancelar control appear in the period bar; **Analizar en el visor** remains
available to repeat the analysis.

Viewing a period is required for **Sugerir ubicación**, **Analizar en el visor** and **Usar el área dibujada**.

### Suggest a position with exclusion

With the period in view, click **Sugerir ubicación** in a radar's detail. If the period is not in view, the app asks you to view it first ("Para sugerir, primero ve este período en el visor."). The radar's parameters from the plan are loaded into the **Radar** section, the app switches to the **Análisis** tab and the **Sugerir ubicación** section opens.

When later periods have a terrain, the checkbox **No usar posiciones que se minan después** is checked by default. Candidates that would be mined, or would lose data, in those later periods are excluded before the suggestion is calculated; the panel then says "Se excluyen N posiciones que se minan en los períodos siguientes." Clear the checkbox to suggest without exclusion. When the suggestion is ready, click **Usar posición actual** in the radar's detail to adopt it for the period in view.

The suggestion is a geometric search and does not guarantee the best position. The exclusion only considers the periods already in the plan.

### Analyze the period in the viewer: "Analizar en el visor"

**Analizar en el visor** (in the detail of the period in view, when it has at least one operational radar) runs the normal analysis for each operational radar of that period, one after another. Each result enters the **History** as **R n**, and the viewer shows their union with the usual overlay and figures. Radars that are not operational are skipped and listed in the confirmation. The confirmation also says how many older History entries will be discarded when the History (10 entries) is full. Click **Analizar** to run it or **Cancelar** to keep everything as it was. Progress reads "Analizando Equipo n (i de k)…", and **Cancelar** stops it.

When the run completes, the app reports "Cobertura de «<período>» en el visor: k equipos." If the same analysis is already shown, nothing runs. In the radar detail, "En el visor: R n" shows the matching History number.

The figures match the plan's figures for the same period (same terrain, positions, radar settings and calculation engine) when the app uses its default engine. If the TypeScript engine is forced (`?engine=ts`), the two can differ.

Afterwards, the **Radar** section keeps the last radar that was run (**Equipo 2** in the example); the app does not restore your previous settings. If the run is cancelled or fails halfway, the entries already added stay in the **History**, and the viewer does not show a partial union as the period's coverage.

### Exports and saving: PDF, CSV and JSON

- **PDF del plan** creates `plan-monitoreo-AAAA-MM-DD-HHMM.pdf`: a title page, a Gantt chart with one row per location (named by its elevation, as "Cota 964 m", with its coordinates below; the bar says which radar occupies it and for how long, an arrow marks each move with its reason (a short arrow and a text saying where it goes when the long one would cross another row's marker or the destination is on another sheet), hatching marks a location that was left because it no longer served, with the snapshot in which it stopped serving (the plan does not evaluate it again afterwards), and "Libre" says that it stays empty until another radar arrives; a relocation must be done before the date of its diamond; with more than 9 locations the chart goes on to further sheets, and what does not fit is counted under the legend, which also lists every radar; to time scale when every period has a date, evenly spaced otherwise; an interior period whose label does not fit is left out and the page says so; the first and the last period always keep theirs), a timeline of installations and relocations, one map page per period with its figures, and an annex with definitions and limits. The PDF is for internal use and contains location coordinates.
- **CSV del plan** creates `plan-monitoreo-AAAA-MM-DD-HHMM.csv`: one row per period and radar, plus a "Red (unión)" row per period. Numbers use a decimal point; an empty cell means there is no value.
- **Guardar plan** (header icon) downloads `plan-monitoreo-AAAA-MM-DD-HHMM.json`: the editable plan, with a SHA-256 fingerprint for each terrain. It stores neither the terrain grids, nor file names, nor results. Saving needs a secure context (https or localhost); otherwise the button is disabled.

If the plan changes while an export is being generated, the export stops and nothing is downloaded ("El plan cambió mientras se generaba; vuelve a intentarlo.").

### Open a plan with STL or DXF terrains

**Abrir plan** (header icon) reads a saved plan. Files over 1 MiB, files that are not a valid plan and plans saved by a newer version of the app are rejected. Opening a plan replaces the current one after confirmation ("Abrir un plan reemplaza el plan actual.").

Example terrains reload by themselves. For each period with an STL or DXF terrain, the row shows **Falta el terreno: elegir archivo**, and you must choose the file again:

- A file with a different SHA-256 fingerprint is refused: "Este archivo no es el terreno guardado para «<período>»." The period stays pending.
- A file with the same fingerprint is accepted. If the grid this app rebuilds differs from the saved one, the app shows "El terreno se reconstruyó distinto que al guardar; las cifras se recalculan." and recalculates the figures.

While a period is pending, its states show **Sin terreno** and its figures are not used.

### Limits

- Up to **10** periods and **8** radars per plan. Thresholds range from 0.1 m to 50 m.
- All periods share one grid resolution and one coordinate frame. The app does not reproject terrains.
- Each period has at most one area to monitor.
- The grid limits in *Limits and troubleshooting* apply to every period's terrain.
- Figures are calculated one period at a time. A plan with many radars and a full 360° sweep can take a long time; use **Cancelar** to stop it.
- The plan is not saved automatically in the browser; use **Guardar plan**. Results are not stored in the JSON and are recalculated when a plan is opened.
- The suggestion looks only at the periods already in the plan; it does not optimise positions across periods.
- Not included: several areas or priorities per period, scan time per period, costs, access, power, slope stability, or any signal or detection model.

---

## Exports

| Button | Output |
|---|---|
| **PDF técnico** (`informe-tecnico-YYYY-MM-DD-HHMM.pdf`) | Spanish-language document: terrain mesh size, radar profile name, position and settings, summary metrics and shadow-zone information for the active compatible analysis; for current geometric-v2 results it adds a useful-coverage/quality table with the classification policy and provenance |
| **CSV** (`datos-cobertura-YYYY-MM-DD-HHMM.csv`) | Per-cell `row,col,state,incidence,projection,shadowed` values (geometric-v2; legacy results keep `row,col,state,quality,shadowed`) plus analysis metadata and the quality-report header |
| **PNG** (`vista-terreno-YYYY-MM-DD-HHMM.png`) | Screenshot of the current 3D canvas |

File names carry the local date and time of the export. Neither the PDF nor the CSV prints a terrain id, analysis ids or internal radar ids. The PDF shows the radar profile by the name the interface shows; the CSV keeps its `# Radar n Model` line (the radar profile id, from the catalog or the custom profile), the terrain epoch and the analysis generation, and the column headers and per-cell values are unchanged.

The export controls (in the footer of the **Análisis** tab) are enabled when a compatible active analysis is available. A CSV quality value is a geometric display score, not a signal measurement.

For geometric-v2 results the export click captures a quality-report context (metric identity, band thresholds, shared target and summary) that the export engine verifies again against the exact snapshot and result before writing; every reported number is re-derived from the exported result, and a context that does not match is rejected instead of being reported. Without a verified context (legacy results) the report is generated without the quality section rather than inventing one. The quality header states the thresholds as provisional (no certified accuracy), the Float32 classification precision, and the provenance (the quality model; the CSV also states the terrain epoch and the analysis generation). CSV per-cell `incidence`/`projection` values are Float32 round-trip tokens written only for `VISIBLE` cells with a measured index (a measured zero prints `0`; blank means not visible or no index), so per-cell rows reproduce the summary band counts exactly.

---

## History and navigation

- Toggle a history entry to include or exclude it from the merged geometric overlay and sensitivity selection.
- Use the **X** on an entry to remove it, or **Clear All** to clear the history.
- Each analysis keeps the number and colour it received when it entered the history: **R 3** in the history is **Radar 3** in **Resultados**, the figures bar, the meeting report and the CSV, even when you add, remove, select or deselect other entries. Analyses at the same position share a viewer marker. Numbering restarts at 1 when the history is empty, and the up to 10 entries always have 10 different colours. In a union, radars are listed in history order (newest first).
- Radar markers are simple core-and-post icons (a white sphere for the placed viewpoint, colored spheres with a post for analyses) rendered without halo rings or billboards.
- Rotate the terrain with left-click and drag, zoom with the scroll wheel, and pan with right-click and drag.
- Use the compass gizmo to reset the view.
- The gizmo names each scene axis by its terrain direction: **E** (east), **Z** (elevation) and **S** (south; north is the opposite, unlabelled head). **Vista en planta** shows north up and east right, like the report maps.

---

## Limits and troubleshooting

- The terrain grid is limited to **16,384 nodes per axis** and **1,000,000 row × column entries total**.
- Each LOS compute runs under a monotonic runtime deadline of **120 seconds** (a 125-second watchdog cancels the worker). A small-looking grid can still exceed this deadline depending on configured range and geometry.
- Browser memory and WebGL/GPU capabilities vary by device.
- If a target is all no-data, check the input elevations and grid coverage. `NODATA` is not the same as terrain shadow.
- If coverage is `0%`, candidate cells exist but none are classified `VISIBLE`. If coverage displays no data, there were no `VISIBLE`, `SHADOW`, or `UNKNOWN_RAY` candidate samples (for example, all cells may be out of range/FOV or have no terrain data).
- A missing terrain segment along a ray becomes `UNKNOWN_RAY`, not a confirmed shadow or visibility result.
- If azimuth appears unexpected, check both azimuth center and aperture and remember that the app's local defaults are not manufacturer-validated settings.
- If the PDF técnico/CSV/PNG buttons are disabled, run a valid analysis on the currently loaded terrain first.

---

## Example workflow: compare two positions

1. Generate the synthetic terrain for an interface check, or upload a terrain grid appropriate to your scenario.
2. Select a bundled profile label, then set range and angular limits to the geometric scenario you want to inspect.
3. Place the first viewpoint and note its candidate-cell coverage and completeness.
4. Place a second viewpoint and select both compatible entries in **History**.
5. Inspect the merged geometric overlay and, if useful, calculate the sensitivity projection.
6. Export the analysis. Do not report the outputs as measured SNR or validated radar performance.

---

*GeotRadarSim is free and open source — [GitHub](https://github.com/nibaldox/GeotRadarSim).*

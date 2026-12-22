# GeotRadarSim — technical reference

> [Leer en español](tecnico.md) · [Back to the README](../README.md)

This page keeps the detailed semantics of the geometric model, the metrics and the exports. The interface is in
Spanish; labels are quoted exactly as they appear, with an English translation in parentheses.

GeotRadarSim is a geometric terrain-analysis aid, not a validated radar or radio-frequency (RF) simulator. It does
**not** calculate or measure SNR, received signal power, detection probability or field performance.

## Contents

- [Workflows](#workflows)
- [Cell states](#cell-states)
- [LOS metrics](#los-metrics)
- [Geometric quality layers (geometric-v2)](#geometric-quality-layers-geometric-v2)
- [Area to monitor and placement suggestion](#area-to-monitor-and-placement-suggestion)
- [Interference risk between radars](#interference-risk-between-radars)
- [Radar plan by pit periods](#radar-plan-by-pit-periods)
- [Exports](#exports)
- [Bundled radar profiles](#bundled-radar-profiles)
- [Terrain input and gridding](#terrain-input-and-gridding)
- [Architecture](#architecture)
- [Limits](#limits)

## Workflows

### One radar position

**Parámetros** accepts a scan time for the factory sweep. The figures bar and **Resultados** show the wall scan time, proportional to the visible azimuth arc; parallel radar networks use the slowest radar. Values are app defaults or user inputs, except that PS-2000's 360° in 120 s matches its datasheet.

1. In **Terreno** (Terrain), load a DXF or STL file with **Cargar STL / DXF** (Load STL / DXF), or load the example
   pit with **Terreno sintético** (Synthetic terrain).
2. In **Radar**, choose a **Modelo de radar** (radar model). **Parámetros** (Parameters) lets you override range,
   elevation, azimuth and aperture.
3. Place the radar: use the viewer tool **Agregar radar** (Add radar) and click the terrain, or type **E / N / Cota**
   (Easting / Northing / Elevation) and press **Aplicar** (Apply). A click places the radar 2 m above the sampled
   surface; typed coordinates are used as given. The LOS analysis then runs automatically.
4. Read the result in the figures bar above the viewer and in **Resultados** (Results).

### Several positions (geometric union)

1. Create separate analyses by changing the position and/or the configured limits. Each one becomes a line in
   **Historial** (History).
2. Tick the entries to include. Their cell-level LOS states are combined on the same terrain grid: for finite
   terrain samples, the merged cell is `VISIBLE` when at least one selected individual analysis reports `VISIBLE`.
3. The merged metrics are recomputed from the merged states. This is a geometric union, not a combination of radar
   signals.

Each analysis keeps the number and colour it received when it entered **Historial**: **R 3** is **Radar 3** in
**Resultados**, the figures bar, the meeting report and the CSV, even when other entries are added,
removed, selected or deselected. Analyses at the same position share a viewer marker. Numbering restarts at 1 when the history is empty, and the up to 10 entries have 10
different colours. In a union, radars follow history order (newest first).

### 3D sensitivity layer

1. Select one or more compatible individual analyses in **Historial**.
2. In **Sensibilidad 3D** (3D sensitivity), choose the **Modo de capa del terreno** (terrain layer mode) —
   **Incidencia superficial** (surface incidence) or **Proyección del movimiento** (movement projection) — and press
   **Calcular mapa de sensibilidad** (compute sensitivity map).
3. At each finite terrain cell where both gradient axes can be computed from central or available one-sided
   neighbours, only selected analyses whose **individual** LOS state is `VISIBLE` contribute. `observer_count` is the
   per-cell contributor count; one contributor scores `|dot|`, several contributors use
   `sqrt(sum(dot_i²) / observer_count)` (RMS). The result is a dimensionless geometric projection, not SNR, RF
   sensitivity or a physical 3D radar model.
4. A `VISIBLE` LOS state alone is not enough: if either terrain-gradient axis is unavailable, that observation does
   not contribute. Cells with `observer_count = 0` are no data and transparent (`NaN`); a finite zero with
   `observer_count > 0` is a measured result.

The layer modes describe two geometric indices and how several positions are aggregated on the 3D terrain. They are
not separate physical radar modes.

## Cell states

LOS is evaluated on the regular terrain grid. The ray traversal visits grid-line and grid-diagonal crossings and
checks the triangles that form the sampled surface; it does not trace the original STL facets. Horizontal range is
measured in the map plane; elevation and azimuth limits are geometric constraints.

| Cell state | Meaning |
|---|---|
| `NODATA` | The target grid sample has no finite elevation |
| `OUT_OF_RANGE` | The target is outside the configured horizontal minimum/maximum range |
| `OUTSIDE_FOV` | The target is outside the configured elevation or azimuth limits |
| `UNKNOWN_RAY` | The ray crosses part of the grid where a valid terrain triangle is unavailable |
| `SHADOW` | A valid terrain triangle obstructs the straight geometric ray |
| `VISIBLE` | The target is within the configured limits and no traversed terrain triangle obstructs the ray |

These are geometric classifications of the gridded surface. They do not represent measured radar detection or signal
quality.

## LOS metrics

The LOS metrics use candidate samples in the states `VISIBLE`, `SHADOW` or `UNKNOWN_RAY`:

- **Coverage (%)** = `VISIBLE / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100`. The app shows it as **Visibilidad
  (candidatos)** (visibility, candidates) and **Visibilidad** in the figures bar.
- **Completeness (%)** = `(VISIBLE + SHADOW) / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100` (**Completitud**).
- `NODATA`, `OUT_OF_RANGE` and `OUTSIDE_FOV` samples are excluded from both denominators. With no candidate samples,
  coverage and completeness are `null` (shown as no data), not 0 %.
- **Visible area** = `VISIBLE` sample count × grid resolution². It is a planimetric grid estimate, not a measured 3D
  slope area.
- **Shadow zones** are connected components of `SHADOW` samples with four-neighbour connectivity.

## Geometric quality layers (geometric-v2)

The quality layers are geometric indices painted only on `VISIBLE` cells. They are not SNR, received power, a
propagation model or validated radar quality.

- **Incidencia superficial** (surface incidence) — for `VISIBLE` cells, the 0–1 alignment of the terrain surface
  normal with the LOS direction from terrain to radar. Distance is **not** a multiplier: the configured maximum range
  only decides which cells are eligible and cannot change the score of a cell that stays `VISIBLE`.
- **Proyección del movimiento** (movement projection) — the projection of the LOS on the terrain's maximum-slope
  direction (the normalised downhill tangent, with a downward-vertical fallback on flat terrain): one contributor
  scores `|dot|`, several use the RMS above. A measured zero has at least one contributor; no contributor means no
  data, not zero. It is a scalar projection under an assumed maximum-slope motion, not a volumetric reconstruction or
  a 3-axis displacement inversion.
- **Useful coverage vs. visible distribution** — useful cells are `VISIBLE` cells whose selected index is measured
  (finite, 0–1) and classified medium or high. **Cobertura útil** (useful coverage) is that count over the common
  target **Topografía válida completa** (full valid topography: every finite terrain-grid node, independent of the
  radar footprint). The target area is nominal planar area (`cells × resolution²`), not inclined 3D area. The
  low / medium / high / no-index distribution and the medium + high share are computed over `VISIBLE` cells only.
  **Área útil** (useful area) is the useful cell count × resolution². The summary is computed per metric and bound to
  the result's terrain epoch and analysis provenance; when the result is legacy/unversioned or comes from another
  terrain or epoch, the index is reported as not available and a rerun is requested. Missing data is never reported
  as zero.
- **Provisional configurable bands** — the band policy defaults to `media ≥ 0.3`, `alta ≥ 0.7` and is edited in
  **Ajustes → Bandas de calidad** (Settings → Quality bands). Editing the thresholds reclassifies existing scores
  without rerunning LOS. Invalid thresholds (`0 ≤ media mínima < alta mínima ≤ 1`, distinct at Float32 precision) are
  rejected visibly instead of being reordered. Classification runs in Float32 — values and thresholds are compared
  after rounding to Float32, so the counts always agree with the colours painted by the GPU — with half-open
  intervals: low `[0, media)`, medium `[media, alta)`, high `[alta, 1]`. These are geometric-index ranges, not
  equipment-certified detection thresholds.
- **Transparency and measured zero** — `NODATA`, `OUT_OF_RANGE`, `OUTSIDE_FOV`, `UNKNOWN_RAY` and `SHADOW` are
  unobserved and not painted: the base terrain shows through. A missing index (for example a `VISIBLE` cell without
  a computable gradient) is transparent too. A measured `0.0` is data and stays coloured in the low band.
  Transparency alone does not identify its cause; it does not mean shadow.
- **Colours** — incidence uses a continuous gradient anchored to the band cut-offs (low red, medium orange, high
  green); movement projection uses a fixed continuous violet–blue–cyan–green gradient. Both are painted on observed
  cells only. Radar markers in the 3D view are plain core-and-post icons.
- **Merged analyses** — with several analyses selected, merged incidence takes the maximum individual finite
  incidence at each merged `VISIBLE` cell and merged movement projection is the RMS across contributing analyses;
  missing values are excluded instead of counted as zeros.

## Area to monitor and placement suggestion

- **Área a monitorear** (area to monitor) — a viewer tool. Click the terrain to add vertices and close the polygon by
  clicking the first vertex or double-clicking; drag vertices to edit it, and remove it with **Borrar área** (clear
  area). **Resultados → Cobertura del área** (area coverage) and the figures bar then report how much of the area is
  visible and usefully covered.
- **Sugerir ubicación** (suggest location) — a deterministic calculation: the same inputs give the same result. It
  generates candidates on berms, the crest and the perimeter; when an area is defined it also considers open ground
  outside the area and within range. Candidates are evaluated with a coarse line-of-sight pass, radars are chosen
  greedily and every proposal is checked with the full calculation; verified results stay in **Historial**.
  - Options: **Radares** (1–4), **Objetivo** (objective: **Cobertura útil (incidencia)**, **Área visible** or
    **Cobertura útil (proyección del movimiento)**), **Usar el área a monitorear** (use the area to monitor),
    **Conservar los radares seleccionados en el historial** (keep the selected radars) and **Separación mínima (m)**
    (minimum separation).
  - For the visibility and incidence objectives, the greedy selection guarantees at least 63 % of the optimum
    (`1 − 1/e`); there is no such guarantee for projection. The default time budget is 90 seconds and the calculation
    can be stopped with **Detener**. A result is discarded if the terrain, the band policy or the area changes.

## Interference risk between radars

With history entries on the same terrain, the app evaluates every relevant radar pair and shows a per-pair
**Riesgo de interferencia** (interference risk) warning with a level, the reason and the 3D distance between antennas
(whole metres in the interface). It is a geometric estimate: the frequency band, the straight line of sight between the
two antennas (traced with the same ray traversal as the LOS), each radar's effective azimuth sector and elevation
limits, and the terrain wall both radars see (the `VISIBLE` cells common to their individual LOS results, converted to
hectares). It does **not** calculate received power, interference probability or measurement error, and no distance
threshold turns a pair into a level.

Levels, as labelled in the interface:

| Level (label) | Condition |
|---|---|
| **Riesgo alto** | Same band, antennas in line of sight, each radar pointing at the other. |
| **Riesgo medio** | Same band, antennas in line of sight, only one pointing at the other. |
| **Riesgo bajo** | Same band: antennas in line of sight without pointing at each other, or terrain between the antennas and at least one shared visible cell (the reason states the shared hectares). |
| **Sin riesgo identificado** | Different bands, or same band with terrain between the antennas and no shared visible cell. It does not guarantee the absence of interference. |
| **Sin datos** | A band is missing, the analysis predates this version, an antenna is outside the terrain or below it, or the line between the antennas crosses grid holes. Two profiles that both have the band **Otra** also give **Sin datos** (it is unknown whether they coincide); **Otra** against **X** or **Ku** is a different band. |

Two radars at the same exact horizontal position (X/Y, regardless of elevation) are not compared; they are counted as
«k en la misma posición, sin comparar» in the scope line.

Comparison scope:

- With a single selected analysis, that analysis against every other history entry of the same terrain, selected or not —
  including positions published by **Sugerir ubicación** and discarded ones. The scope line reads «Frente a las otras N
  entradas del historial, seleccionadas o no».
- With two or more selected analyses, only the pairs among the selected ones («Entre los N radares seleccionados (P
  pares)»): the network that will operate together.
- Pairs are ordered worst first: **alto**, **medio**, **bajo**, **Sin datos**, **Sin riesgo identificado**; within
  **alto** and **medio** by ascending distance, within **bajo** by descending shared area.

Surfaces:

- **Resultados** shows the worst pair with the scope line and its reason; a button expands the remaining pairs.
- The figures bar adds an **Interferencia** item with the worst level.
- Each history entry's detail shows its worst pair against the rest of the history. This line always compares against the
  whole history of the terrain, even with two or more selected analyses, whereas **Resultados**, the figures bar and the
  3D sensitivity panel then use only the selected ones; the figures bar can read **Sin riesgo identificado** while an
  entry's detail names a **Riesgo medio** with another entry.
- With two or more selected analyses, the 3D sensitivity panel names the worst pair under **Calcular mapa de
  sensibilidad**.
- The viewer draws one line per pair with risk: solid for **alto**, dashed for **medio**, dotted for **bajo**, with a
  **Riesgo de interferencia** row in the legend while lines are drawn. The line respects depth, so in **Riesgo bajo** the
  terrain can hide it entirely.
- The meeting report adds a **Riesgo de interferencia** block to the «Cobertura consolidada» page (one line per pair;
  what does not fit is counted in a summary line, never dropped silently) and a limitation paragraph in the annex. The
  technical PDF and the **Plan** tab do not carry it.
- The CSV adds the interference rows described in [Exports](#exports).

Bands of the bundled profiles — taken from publications and datasheets (an FCC filing for SSR-FX, SANIRE 2022, JISDM
2019 and the CHCNAV PS-2000 datasheet, which states no exact frequency), not validated specifications:

| Profile | Band |
|---|---|
| GroundProbe SSR-FX | X |
| Reutech MSR | X |
| IBIS-ArcSAR360 | Ku |
| CHCNAV PS-2000 | Ku |

Custom profiles accept an optional **Banda** (**Sin especificar**, **X**, **Ku**, **Otra**). The band is frozen with
each analysis; profiles saved before this field existed have none, and because profiles cannot be edited, giving one a
band means creating it again. A typed elevation (Cota) should include the antenna height; a click places the radar 2 m
above the sampled surface. The coverage, quality and sensitivity figures do not change.

## Radar plan by pit periods

The **Plan** tab of the console plans where each radar goes as the pit is excavated. A **period**
is one topography of the same pit, with a name (up to 60 characters), an optional date and one terrain; a plan holds up
to 10 periods and 8 radars (**Equipo n**, a stable identity across periods). All periods share one grid resolution and
one local coordinate frame; the app does not reproject terrains. It is a geometric aid for placement, not a mine plan:
it does not schedule excavation, model benches or slope stability, and it does not calculate signal, SNR or detection
probability. The topographies of future periods are assumptions made by whoever prepares them.

### The Plan tab

The sidebar has two tabs, **Análisis** and **Plan**; the tab is remembered and a green dot on **Plan** marks an open
plan. The fixed footer follows the tab: the analysis exports in **Análisis**; **Calcular todos**, **PDF del plan** and
**CSV del plan** in **Plan** (with the plan's alert and calculation progress). **Guardar plan** and **Abrir plan** are
the icons at the top of the tab. With a plan open the tab has four sections: **Cobertura por período**, **Períodos**,
**Equipos** and **Ajustes del plan** (the **Umbral de minado (m)**, collapsed by default).

The **Cobertura por período** chart has one bar per period with the network's useful coverage. The bars start at zero
(the tallest is the period with the most coverage) and each figure uses the same rounding as the period row. A period
with a terrain that is not calculated reads **Sin calcular**; one without a terrain reads **Sin terreno**. A click on a
bar shows that period in the viewer, with the same confirmation as the period bar when the history has entries. Two
jumps link the tabs: a period of the bar above the viewer leads to **Plan**, and **Sugerir ubicación** leads to
**Análisis**.

### Example plan

**Plan de ejemplo** (example plan) loads nine synthetic periods, «Actual», «T1», «T2», «T3», «Año 1» to «Año 5», and
two radars on synthetic topographies with benches and ramps. «Actual» is the first day of the current month and the
others fall 3, 6, 9, 12, 24, 36, 48 and 60 months later. «Equipo 1» starts on the suggested crest, which is mined in
«Año 1»: earlier periods warn «Se mina en Año 1» and the radar is relocated in «Año 1». «Equipo 2» stays operational
at its position throughout. **Nuevo plan** (new plan) starts empty.

### State of a radar in a period

Each installed radar is compared with the terrain of each period using the **Umbral de minado (m)** (mining threshold,
2 m by default, from 0.1 m to 50 m). The comparison is strict: a change equal to the threshold is still **Operativa**.
The other states are **Minada: reubicar** (ground lower than the installation elevation by more than the threshold),
**Cubierta por relleno: reubicar** (higher by more than the threshold), **Sin datos: reubicar**, **Fuera del terreno:
reubicar**, **Sin instalar** and **Sin terreno**. Figures are shown for operational radars only. **Cobertura útil**
uses the same useful-coverage metric as **Resultados**; the network's value («Red (unión)») appears on each period row
as `red x %`. A figure that does not match the current configuration reads **Sin calcular**.

### What it produces

- **Calcular todos** (compute all; footer of the **Plan** tab) calculates every period with a terrain whose figures are
  missing or outdated, on a channel of its own: it does not change the history, the active terrain or the viewer.
- Clicking a period (or a bar of the chart) shows it in the viewer. That makes its terrain the active terrain, so it
  clears the history, the radar position, the deployed radars and the area drawn in the viewer (the app asks first when
  the history has entries that do not match the period). The operational radars' coverage is then calculated and
  painted. **Analizar en el visor** (analyse in the viewer) runs the normal analysis of each operational radar of that
  period; each result enters the history as **R n**.
- **PDF del plan** creates `plan-monitoreo-AAAA-MM-DD-HHMM.pdf`: a title page, the Gantt chart, a timeline of
  installations and relocations, one map page per period with its figures, and an annex with definitions and limits.
  It is for internal use and contains location coordinates.
- **CSV del plan** creates one row per period and radar, plus a «Red (unión)» row per period.
- **Guardar plan** (save plan) downloads the editable plan as JSON, with a SHA-256 fingerprint for each terrain. It
  stores neither the terrain grids nor results. **Abrir plan** (open plan) reads it back after confirmation; terrains
  loaded from a file must be chosen again.

### Reading the Gantt chart

The page «Carta Gantt de los equipos» comes right after the title page. Each period is a snapshot of the pit at its
date; the time axis is to scale when every period has a date and evenly spaced otherwise.

- **Row.** One row per location, not per radar. It is named by the installation elevation («Cota 964 m») with the
  coordinates below. The same coordinates at another elevation, as happens after mining, are another row.
- **Bar.** It shows which radar occupies the location and for how long («Equipo 1 · 12 meses»). A bar that starts where
  the radar is not operational is drawn faded.
- **Arrow and reason.** An arrow marks each move to another location with its reason («Se mina», «Cubierta por
  relleno», «Sin datos del terreno», «Fuera del terreno» or «Cambio planificado»). When the long arrow would cross
  another row's marker, or the destination is on another sheet, it is a short arrow with a text: «pasa a …».
- **Hatching.** A location that was left because it no longer served is hatched from the move, with the snapshot where
  it stopped serving («Minada en Año 1»). The plan does not evaluate that position again afterwards.
- **«Libre».** A dashed box says that a location stays empty until another radar arrives.
- **Continuation sheets.** With more than 9 locations the chart goes on to further sheets with the same axis and title
  «Carta Gantt de los equipos (continuación)». A move to another sheet says «pasa a …, pág. N» and the arrival says
  «Viene de la pág. N». What does not fit is counted under the legend, which also lists every radar.

### Limits of the plan

- Figures are calculated one period at a time; a plan with many radars and a full 360° sweep can take a long time
  (**Cancelar** stops it).
- Each period has at most one area to monitor. Scan time per period, costs, access and power are not included.
- The suggestion looks only at the periods already in the plan; it does not optimise positions across periods.
- The plan is not saved automatically in the browser; use **Guardar plan**.

## Exports

The meeting report includes scan time per radar and for the network and states whether the arc covers the monitoring area or everything visible, according to the effective calculation scope; CSV metadata rows include the frozen time, origin, factory sweep, wall arc, wall seconds and scope, plus network seconds for multiple radars. An analysis with no frozen scan time adds no scan rows. The technical PDF is unchanged.

With two or more selected radars, the CSV gains an interference block after the scan rows and before the visibility
percentage line: a `# Riesgo de interferencia` comment (an estimate without power or probability), the evaluated pair
count, the pairs omitted by same position, the worst level and one row per pair with the columns `n`, `radar A`,
`radar B`, `nivel`, `distancia m`, `banda A`, `banda B`, `línea de vista`, `A apunta a B`, `B apunta a A`,
`pared compartida ha` and `motivo` (the distance with one decimal, whole metres in the interface; the hectares with
four decimals, or six when a positive area would print as `0.0000`, as with a single 0.5 m cell: `0.000025`). The
meeting report adds the interference block to its «Cobertura consolidada» page. With a single radar, or without a
verified interference context, both exports keep their previous bytes.

The footer of the **Análisis** tab holds the exports (the **Plan** tab has its own footer, described above). All of
them use the active compatible analysis.

- **Informe para reunión** (meeting report) — a PDF with a 3D cover, a radar table with coordinates, a map for each
  radar and a consolidated map that separates areas seen by only one radar from areas seen by two or more. With two
  or more radars it adds a consolidated quality map (red, yellow and green bands for incidence, the same colours as
  the per-radar maps): each area takes the best incidence among the radars that see it, or the root mean square of
  their projections, exactly as the app combines them, so its useful area equals the union's. An
  optional **Título del informe** (report title) is printed on the cover. Its figures match the interface.
- **PDF técnico** (technical PDF, `informe-tecnico-YYYY-MM-DD-HHMM.pdf`) and **CSV**
  (`datos-cobertura-YYYY-MM-DD-HHMM.csv`) — carry the same classification policy and provenance as the on-screen
  summary: thresholds marked provisional (no certified accuracy), the Float32 classification precision, the metric and
  the quality model `geometric-v2`. File names carry the local date and time of the export.
  - Neither prints a terrain id, analysis ids or internal radar ids. The PDF is in Spanish: it states
    the terrain mesh size ("Terreno: malla N × M celdas"; the resolution appears once, in the "Resolución" row of
    "Resumen") and, per radar, the profile name as the interface shows it, the position and the settings. Its tables
    are "Concepto" / "Valor" ("Cobertura útil y calidad", for geometric-v2 results), "Indicador" / "Valor" ("Resumen")
    and "Zona" / "Celdas". All variable text goes through `winAnsiText` (`report/winAnsi.ts`): a character outside
    WinAnsi prints as its ASCII equivalent ("≥" → ">=") or as "?"; the meeting report and the plan PDF follow the
    same rule. The CSV keeps its other `#` lines (including the terrain epoch, the analysis generation and
    `# Radar n Model`, which carries the radar profile id, catalog or custom), and its column
    headers and per-cell values do not change.
  - For geometric-v2 results the CSV per-cell columns are `row,col,state,incidence,projection,shadowed` (legacy
    results keep `row,col,state,quality,shadowed`). `incidence` / `projection` are written only for `VISIBLE` cells
    with a measured index, as Float32 round-trip tokens (the shortest decimal that parses back to the same Float32; a
    measured zero is `0`, and the field is blank for not-visible or no-index cells) instead of a 4-decimal rounding
    that could move a value across a threshold.
  - The quality report is added only from a context captured at the export click that still matches the exported
    snapshot and result; every number is re-derived from the exported result, and a context that does not match is
    rejected. Legacy or unversioned results export without a quality report rather than inventing one.
- **PNG** (`vista-terreno-YYYY-MM-DD-HHMM.png`) — a capture of the current 3D view.

## Bundled radar profiles

The app contains hard-coded **local software profiles**. The model names are labels; the values are application
defaults, **not manufacturer specifications or validated operating limits**. Override them in **Parámetros** to match
a separately verified scenario.

| Local profile label | Default range | Elevation interval | Default azimuth sector |
|---|---:|---:|---:|
| GroundProbe SSR-FX | 50–2500 m | −60° to +60° | −75° to +75° (150° total) |
| IBIS-ArcSAR360 | 50–2500 m | −60° to +60° | 360° |
| Reutech MSR | 50–2500 m | −60° to +60° | −75° to +75° (150° total) |

The tool does not fetch or validate manufacturer specifications. A configured maximum range is only a geometric
cut-off, not a claim that an instrument can detect a target at that distance.

## Terrain input and gridding

| Format | Extension | Input handling |
|---|---|---|
| DXF | `.dxf` | Reads point, line, 3D face, polyline and lightweight-polyline vertices |
| STL | `.stl` | Reads ASCII and binary triangular facets |

- **STL** is gridded by rasterizing its triangles. Every node takes the z of the triangle that contains it, by
  barycentric interpolation in plan view. Where triangles overlap, the highest z wins. A node that no triangle covers
  has no data (no extrapolation beyond the footprint), and vertical or degenerate triangles in plan view are skipped.
  All facets are used, with no sampling. If no node ends up covered, the import fails with an error.
- **DXF** points become the grid by local inverse-distance weighting (IDW within 3 × resolution, with the nearest
  point in the 3 × 3 neighbouring bins as fallback, and no data when no point is near).
- LOS then checks triangles of the resulting grid; it is not a ray test against the original STL facets.
- **Holes notice.** Nodes without data inside the terrain contour (not reachable from the grid edge across no-data
  nodes) are counted in the interface; if there is at least one, the **Terreno** section shows "Terreno con huecos:
  N nodos sin dato dentro del contorno". Those nodes render dark and stay out of the analysis. No-data nodes outside
  the contour (an irregular outline) are normal and do not trigger the notice.
- The import resolution is set with **Resolución de importación** (import resolution), 0.5–5 m.
- Grid nodes are spaced from each X/Y minimum by the resolution. If the span divided by the resolution is an integer
  within floating-point tolerance, the endpoint is included; otherwise the grid stops at
  `min + floor(span / resolution) × resolution` without a partial interval. Metadata `max_x` / `max_y` report the
  last sampled node (for example, a 200 m span at 3 m resolution ends at 198 m). A 200 m span therefore produces 101
  nodes at 2 m, 401 at 0.5 m and 67 at 3 m. Each axis needs at least two nodes; spans shorter than one resolution are
  rejected. The grid-size caps (see [Limits](#limits)) are checked before the grid is allocated.
- DXF elevation: `POINT` uses its parsed position; for `LWPOLYLINE`, a finite vertex Z takes precedence and a missing
  vertex Z falls back to the entity's finite elevation. Missing or non-finite required coordinates are rejected, not
  coerced to zero.
- Missing or invalid grid areas lead to `UNKNOWN_RAY` or `NODATA`, never to visible terrain.

### Example terrain

**Terreno sintético** loads a synthetic open pit of about 1.4 × 1.1 km (680 × 536 nodes at 2 m) with benches,
berms, a ramp, phases, a waste dump and about 301 m of relief. It was generated from scratch with a fixed seed and
contains no real survey data. Its grid was built with the previous importer (IDW, sampled facets); importing its source
STL today gives an equivalent grid (mean difference 0.2 m) but not an identical one. It loads at 2 m, or is rebuilt
at the chosen import resolution when that is coarser. Provenance and the build script (not to be re-run to replace the asset) are in
[`frontend/public/samples/README.md`](../frontend/public/samples/README.md).

## Architecture

```text
Browser (static site, no analysis backend)
├── React + Three.js viewer and compact sidebar
├── Terrain Worker      DXF (IDW) / STL (triangle rasterization) → regular elevation grid
├── LOS Worker          ray traversal over grid triangles + quality indices
├── Sensitivity Worker  movement projection from selected visible analyses
├── Optimizer Worker    «Sugerir ubicación»: candidates, coarse LOS, greedy selection
└── Local state and client-side PDF / CSV / PNG exports
```

- The LOS, sensitivity and optimizer calculations use the Rust core (`rust/radar-core`) compiled to WebAssembly
  (`rust/radar-wasm`). A TypeScript implementation of LOS and sensitivity remains available and can be selected with
  the URL parameter `?engine=ts`.
- Workers start from a `blob:` bootstrap so they inherit the page's Content Security Policy. The production build sets
  `default-src 'self'` and `connect-src 'self'`: the app cannot connect to external origins, and terrain and results
  stay on the user's device.

## Limits

- Grid size: at most **16,384 nodes per axis** and **1,000,000 cells in total**; both apply.
- Each LOS calculation has a **120-second** deadline (plus a 125-second worker watchdog); an analysis can be rejected
  for time even when the grid is under the size cap.
- The grid resolution, DXF IDW gridding and the resampling of the bundled example affect the surface and the LOS
  classification. An STL imported with an irregular outline leaves no-data nodes outside its footprint.
- LOS is a straight geometric ray over the sampled grid. It does not model RF propagation, attenuation, SNR,
  detection probability, radar resolution or field performance.
- Coordinates use the terrain's own frame; the app does not store a datum or zone.
- Browser memory and WebGL limits depend on the device. No runtime benchmark is claimed.
- DXF entities with missing or zero elevation can produce a flat or unsuitable surface.

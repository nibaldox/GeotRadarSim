# 📡 GeotRadarSim — Getting Started Guide

This guide explains the browser app's terrain, geometric LOS, and sensitivity workflows. The outputs are geometric estimates on a gridded terrain surface, not measured radar performance.

---

## What this tool does

GeotRadarSim evaluates whether terrain-grid samples are geometrically within configured range/elevation/azimuth limits and unobstructed by the triangulated grid surface. It does **not** calculate SNR, received power, detection probability, RF propagation, or field performance. Do not interpret a color or percentage as a validated radar measurement.

---

## Step 1 — Load terrain

Choose one of the following:

### Load the synthetic example

Click **Terreno sintético**. The app loads a bundled synthetic open pit of about 1.4 × 1.1 km (benches, berms, ramp, phases and a waste dump; 301 m of relief). It was generated from scratch with fixed parameters and seed, contains no real survey data, and is meant for trying the app. The grid is exactly what importing its source STL at 2 m gives (680 × 536 nodes), stored in `frontend/public/samples/` with 1 cm height precision. It loads at the import resolution or 2 m, whichever is coarser; coarser grids are rebuilt from the 2 m base with the importer's own method.

### Upload DXF or STL

1. Click **Upload DXF / STL**.
2. Select a `.dxf` or `.stl` file.
3. The browser worker converts its coordinates to a regular elevation grid.

DXF point, line, 3D-face, polyline, and lightweight-polyline coordinates are read as terrain samples. STL input may be ASCII or binary; STL facet vertices are used to generate the grid, not ray-traced as the original mesh. The gridding method is local inverse-distance weighting (IDW), not Delaunay triangulation. STL files over 500,000 facets are sampled before gridding.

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

Click **Radar personalizado** below the model selector to define your own profile: a name (unique, up to 40 characters), an optional manufacturer, minimum/maximum range in metres (up to 100 000 m), minimum/maximum elevation in degrees (−90° to +90°), and the coverage, either **360°** or **Sector** centred on 0° with an aperture of 1°–359°. **Guardar** validates the values, adds the profile at the end of the selector under **Personalizados** and selects it; **Cancelar** discards the form. Custom profiles work like the bundled ones in LOS, the radar network and the exports, and their values are yours, not manufacturer data.

Profiles are stored only in this browser's local storage (up to 20); nothing is uploaded, and they do not follow you to another browser or device. Clearing the site data removes them. To delete one, select it and click **Eliminar perfil**; a profile used by a placed radar cannot be deleted until that radar is removed. Earlier history entries are kept; the analysis freezes the scan time and factory sweep as well as the profile id, so the scan figure remains available even if the profile is deleted. When you reactivate one whose profile was deleted, **Resultados** notes that the profile no longer exists; model-dependent figures other than the frozen scan data can show no data, and re-running it reports that the radar model was not found. A profile deleted in another tab disappears from the selector here too. To edit a profile, delete it and create it again.

Custom profiles also accept a scan time in minutes; profiles saved before this field existed load with 4 min.

Names and manufacturers must contain at least one letter or digit and cannot include control, invisible-formatting or line-separator characters. The PDF report uses a Latin-1 font, so characters outside that range (for example, many non-Latin scripts or symbols) may not print in the PDF even though they display in the app.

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

## Step 6 — Geometric sensitivity (optional)

1. Select one or more individual analysis entries in **History**.
2. In **Sensibilidad Geométrica 3D**, choose the layer mode **Proyección del movimiento** (or **Incidencia superficial**) and click **🗺️ Calcular Mapa de Sensibilidad 3D**.
3. The calculation uses a selected analysis at a cell only when that analysis's own LOS state is `VISIBLE` there. One visible viewpoint produces `|dot|`, the absolute projection of the LOS direction onto the terrain's maximum-slope direction. Multiple visible viewpoints produce `sqrt(sum(dot_i²) / observer_count)` (RMS).
4. Cells without an eligible visible viewpoint/finite terrain gradient are no-data and transparent. A valid computed zero remains a value, not no-data.

The layer-mode labels refer to the two geometric indices and their one-/multi-viewpoint presentation on the 3D terrain. This index is dimensionless and is not an SNR value, a pseudoinverse/eigenvalue calculation, or a physical RF sensitivity model.

---

## Exports

| Button | Output |
|---|---|
| **PDF Report** | Summary metrics and shadow-zone information for the active compatible analysis; for current geometric-v2 results it adds a useful-coverage/quality table with the classification policy and provenance |
| **CSV Data** | Per-cell `row,col,state,incidence,projection,shadowed` values (geometric-v2; legacy results keep `row,col,state,quality,shadowed`) plus analysis metadata and the quality-report header |
| **Image (PNG)** | Screenshot of the current 3D canvas |

The export controls are enabled when a compatible active analysis is available. A CSV quality value is a geometric display score, not a signal measurement.

For geometric-v2 results the export click captures a quality-report context (metric identity, band thresholds, shared target and summary) that the export engine verifies again against the exact snapshot and result before writing; every reported number is re-derived from the exported result, and a context that does not match is rejected instead of being reported. Without a verified context (legacy results) the report is generated without the quality section rather than inventing one. The quality header states the thresholds as provisional (no certified accuracy), the Float32 classification precision, and the provenance (terrain id/epoch, analysis ids, quality model). CSV per-cell `incidence`/`projection` values are Float32 round-trip tokens written only for `VISIBLE` cells with a measured index (a measured zero prints `0`; blank means not visible or no index), so per-cell rows reproduce the summary band counts exactly.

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
- If PDF/CSV buttons are disabled, run a valid analysis on the currently loaded terrain first.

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

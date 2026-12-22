# Changelog

[Leer en español](CHANGELOG.es.md) · [README](README.md)

All notable changes to GeotRadarSim are recorded here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Already live in the web app ([nibaldox.github.io/GeotRadarSim](https://nibaldox.github.io/GeotRadarSim/)); it does not
have a version tag yet.

### Added

- **Custom radar profiles.** The **Radar** section has a «Radar personalizado» (custom radar) button to create a profile
  with its range, elevation limits, coverage (360° or sector with its aperture) and scan time. Profiles are saved in your
  browser, up to 20, and appear under «Personalizados»; «Eliminar perfil» removes one.
- **Wall scan time per profile.** Each profile carries a scan time that you can adjust for an analysis. The app estimates
  the time to scan the wall from the visible azimuth arc; with several radars scanning at once, the slowest one sets the
  network's time. It shows in the figures bar above the viewer, in the history, in **Resultados** (results), in the
  meeting report and in the CSV.
- **Interference risk between radars.** With analyses of the same terrain, the app compares radar pairs and shows a
  «Riesgo de interferencia» (interference risk) warning per pair, with a level, the reason and the distance between
  antennas. It is a geometric estimate — frequency band, line of sight between antennas, azimuth sector and the terrain
  wall both radars see — not a power or probability calculation:
  - **Riesgo alto**: same band, the antennas see each other and each radar points at the other; **Riesgo medio**: only one
    points; **Riesgo bajo**: they see each other without pointing at each other, or terrain stands between the antennas
    and both see part of the same wall; **Sin riesgo identificado** (different bands, or a blocked view with no shared
    wall) does not guarantee the absence of interference; **Sin datos** reports a missing band, an analysis from before
    this version, an antenna outside or below the terrain, or a line that crosses holes.
  - With one selected analysis, it is compared against every other history entry of the same terrain, selected or not
    (including positions published by «Sugerir ubicación»); with two or more selected, only the pairs among the selected
    ones.
  - It appears in **Resultados**, the figures bar, the history detail, the 3D sensitivity panel and the viewer (one line
    per pair, with a row in the legend while lines are drawn), and in the meeting report and the CSV. The technical PDF
    and the **Plan** tab do not carry it.
  - The four bundled profiles carry a band (X or Ku) taken from publications and datasheets, not validated
    specifications; custom profiles accept an optional «Banda», and profiles saved before this field existed stay without
    one.
  - The CSV adds the interference rows only with two or more radars; the coverage, quality and sensitivity figures do not
    change.
- **Stable identity for each analysis.** An analysis keeps its name and colour (**R 3**, for example) in the history, the
  viewer, **Resultados**, the report and the CSV.
- **Radar plan by pit periods.** In the **Plan** tab, compare up to 10 topographies of the same pit:
  - for each radar and period, the plan says whether the position is still usable and flags positions that get mined,
    covered by fill or left without data;
  - an example plan («Plan de ejemplo») with 9 periods, from «Actual» to «Año 5», on synthetic topographies with benches
    and ramps;
  - the network's useful coverage for each period, and the coverage of a period painted in the viewer when you view it;
  - **Analizar en el visor** (analyse in the viewer) runs the normal analysis for the radars of the period you are viewing;
  - the «Plan de monitoreo» (monitoring plan) PDF with a Gantt chart by location, a CSV of the plan and an editable JSON
    plan you can save.
- **Coverage by period chart.** The **Plan** tab includes **Cobertura por período** (coverage by period): one bar per
  period with the network's useful coverage. Click a bar to show that period in the viewer.
- **A fourth bundled radar profile.** Like the others, its values are editable defaults, not validated specifications.
- **«Terreno con huecos» notice.** If the terrain has nodes without data inside its contour, the **Terreno** section
  says how many (and what percentage). They show dark in the viewer and stay out of the analysis. Nodes without data
  outside the contour (the edge of an irregular outline) are normal and do not trigger it.
- **Plan: the first terrain picks its resolution.** If the first terrain does not fit at the chosen «Resolución de
  importación» (import resolution), the plan imports it at the finest resolution that fits and tells you. All periods
  then use that resolution.

### Changed

- **The plan has its own tab.** The plan moved from a collapsible section at the end of the console to a **Plan** tab
  next to **Análisis**. The footer follows the tab, so **Calcular todos**, **PDF del plan** and **CSV del plan** are
  always in view. Keyboard focus no longer ends up hidden under the fixed bars, Escape no longer cancels a confirmation
  you cannot see, and the contrast of the inactive tab and of the plan's alerts improved.
- **A period's figure is kept when you view it.** In the **Plan** tab, viewing a period calculates its useful coverage
  and keeps the figure. Viewing or selecting a period while «Calcular todos» is running no longer cancels the run, and
  the footer names the period being calculated.
- **Technical PDF in Spanish, without internal codes, and exports named with the date.** The «PDF técnico» no longer
  prints terrain, analysis or radar ids, nor the epoch or generation, and shows each radar's model by the profile name
  you see in the app. The three exports of the **Análisis** footer are named with the local date and time:
  `informe-tecnico-…`, `datos-cobertura-…` and `vista-terreno-…`. The CSV no longer carries the lines with ids; its
  columns are the same. Your figures do not change.
- **Terrain files up to 400 MB** (before, 256 MB).
- **New STL importer.** An STL is now turned into the grid by rasterizing its triangles: every facet is used (before, files
  with more than 500,000 facets were sampled) and no elevations are extrapolated outside the file's footprint. The upload
  dialog shows **Triángulos** (triangles) for an STL. The bundled example terrain does not change.
- **Faster STL import.** In the project's measurements with synthetic 400 MB files on a desktop computer, a text (ASCII)
  STL imports in about 3 s instead of about 10 s, and a binary one in about 0.3 s instead of 1.3 s.
- **Your figures may change** when you repeat an analysis with your own STL: coverage and useful area go up where the old
  importer left holes, and the outer edge of the terrain is more irregular, because it now follows the footprint of the
  triangles.

### Fixed

- Dark patches (nodes without elevation) in STL files from mine-planning software with large triangles. They also took
  away coverage and useful area; they never produced a false «visible».
- In a plan, a period could reject a valid STL with «el archivo no es un STL o DXF válido» when the terrain did not fit at
  the import resolution. The message now says how many cells the terrain needs and what the maximum is.
- Keyboard focus no longer drops to the page after confirming «Descartar huella» (discard footprint), «Analizar»,
  «Abrir» or «Continuar» (in «Sugerir ubicación»), nor after hiding or showing the console. The «Mostrar panel» button
  now shows a focus ring.
- In the detail of a team in the plan, «Cambio desde la instalación» (change since installation) now reads in «pp»
  (percentage points), as in the plan PDF, instead of «pts».
- Names with non-Latin characters (for example Chinese, or emoji) no longer print as garbage in the technical PDF and in
  the meeting report. Characters the PDF font cannot draw show as «?».
- Long texts stay inside the margin of the meeting report: a long profile name or report title shrinks and, if it still
  does not fit, ends in «…».
- Tables in the technical PDF no longer leave their title alone at the foot of a page: «Zonas de sombra» and «Resumen»
  move to the next page together with their header and first rows.

### Security

- Updated an indirect dependency (`cross-spawn`, advisory GHSA-ghv9-86vm-4v8m). Only the dependency lock file changed; the
  production build is byte-for-byte identical.

## [0.2.1] - 2026-11-23

### Added

- **«Calidad consolidada» page in the meeting report.** With two or more radars selected, the «Informe para reunión» PDF
  has a page right after «Cobertura consolidada» with the combined quality of the selected radars, in the same band
  colours as the viewer. Each cell takes the best quality among the radars that see it (for the projection metric, the
  app's own combination, RMS). Beside the map: useful coverage and useful area of the set, coverage of the area to monitor
  if one is drawn, and how visible cells split into low, medium and high quality. The figures match «Cobertura
  consolidada» and the app. With a single radar the report keeps its previous page count.
- A one-minute video tour of the app, in the README and the release (80 s, captions in English or Spanish).

## [0.2.0] - 2026-11-23

First tagged release; earlier development was not versioned. GeotRadarSim is a geometric line-of-sight aid for placing slope-monitoring radars; it does not calculate
signal strength, SNR or probability of detection.

### Added

- **Area to monitor.** Draw and edit a polygon on the terrain; the results show how much of it is visible and usefully
  covered.
- **«Sugerir ubicación» (suggest location).** A deterministic calculation: candidates on berms, the crest and the
  perimeter (and open ground within range when an area is defined), a coarse line-of-sight pass, a greedy selection and a
  check of each proposal with the full calculation. For visibility and incidence the selection guarantees at least 63 % of
  the optimum; for projection there is no such guarantee. The calculation has a 90-second budget and can be stopped.
  Verified results stay in the history; a result is discarded if the terrain, policy or area changes.
- **«Informe para reunión» (meeting report).** A PDF with a 3D cover, a radar table with coordinates, a map for each radar
  and a consolidated map that separates areas visible by only one radar from those visible by two or more. Its figures
  match the interface.
- **Compact interface.** Collapsible sidebar sections with a summary in each header, a figures bar above the viewer, one
  history line per radar, a compact legend with an information control, a resizable sidebar and a theme button with an
  icon. The interface is in Spanish.
- **«Terreno sintético» (synthetic terrain).** A synthetic open pit of about 1.4 × 1.1 km, with benches, berms, a ramp,
  phases, a waste dump and 301 m of relief, to try the app without your own topography. It was generated from scratch with
  a fixed seed and does not come from any real survey.

### Fixed

- The plan view now shows North up and East right; it used to be rotated 180°. Camera presets also cancel any leftover
  orbit motion.
- The radar panel shows the factory azimuth sector instead of a fixed 120°. Line of sight always used the factory sector.

### Security

- The content security policy permits no external connection origins (`connect-src 'self'`). Terrain and results stay on
  your device.

[Unreleased]: https://github.com/nibaldox/GeotRadarSim/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/nibaldox/GeotRadarSim/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/nibaldox/GeotRadarSim/releases/tag/v0.2.0

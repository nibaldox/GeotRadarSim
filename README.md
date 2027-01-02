<p align="center">
  <img src="./docs/readme/hero.svg" width="100%" alt="GeotRadarSim: geometric line-of-sight aid for placing slope-monitoring radars. A radar on the pit crest casts rays to the opposite wall; bench faces show high incidence, berms low or medium, and the floor behind a ridge stays in shadow.">
</p>

<p align="center">
  <a href="https://nibaldox.github.io/GeotRadarSim/"><b>Open the app</b></a> ·
  <a href="README.es.md">Leer en español</a> ·
  <a href="docs/technical.md">Technical reference</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

GeotRadarSim helps geotechnical and slope-monitoring engineers decide where to place a slope-monitoring radar. Load
the pit topography, place a radar, and see which slopes it can see in a straight line, which stay in shadow, and how
well each visible slope faces the radar.

> [!IMPORTANT]
> It is a geometric aid, not a radar simulator. It does **not** calculate signal strength, SNR or detection
> probability. A placement decision still needs manufacturer data and validation in the field.

## See it working

https://github.com/user-attachments/assets/10edac28-2e79-44cb-8682-89845da2f480

<p align="center"><sub>80-second tour, no voice. Captions in English; the app itself is in Spanish. Sped-up computations are labelled on screen.</sub></p>

<p align="center">
  <img src="./docs/readme/v020-los-incidence.png" width="100%" alt="GeotRadarSim v0.2.0 with the example synthetic pit in 3D. After a line-of-sight analysis the pit is painted by surface incidence: red low, orange medium, green high, uncoloured where the radar does not see. The figures bar shows useful coverage, visibility and useful area; the compact sidebar shows history and results.">
</p>

<p align="center">
  <img src="./docs/readme/v020-area-suggest.png" width="49%" alt="An area to monitor drawn on a wall of the example pit and the result of «Sugerir ubicación»: a suggested radar position with the coverage of the area in the sidebar and the figures bar.">
  <img src="./docs/readme/v020-report-consolidated.png" width="49%" alt="Consolidated map page of the «Informe para reunión» PDF for two radars on the example pit, separating areas seen by one radar from areas seen by two or more.">
</p>

<p align="center"><sub>All images use the bundled synthetic pit («Terreno sintético»), not a real mine.</sub></p>

## What it does

- **Line of sight per cell.** Each terrain cell is classified as visible, in shadow, out of range, outside the field
  of view or without data, for the radar position and limits you set.
- **Quality layers.** Visible cells are painted by surface incidence or by the projection of an assumed
  maximum-slope movement, with quality bands you can adjust.
- **Your own topography.** Load a DXF or STL file of up to 400 MB; it is read only in your browser. An STL becomes a grid
  using all of its triangles, and the **Terreno** (terrain) section warns «Terreno con huecos» (terrain with holes) if nodes
  inside the contour are left without data. The upload dialog suggests a resolution that fits the limit of 1,000,000
  cells.
- **Custom radar profiles.** «Radar personalizado» (custom radar) saves your own range, elevation limits, coverage and scan
  time as a profile in the browser, next to the bundled ones.
- **Wall scan time.** Estimated from the visible azimuth arc and a configurable scan time; a parallel network counts the
  slowest radar.
- **Area to monitor.** Draw a polygon on the terrain and get how much of it is visible and usefully covered.
- **Placement suggestion.** «Sugerir ubicación» (suggest location) proposes 1–4 radar positions and checks each one
  with the full line-of-sight calculation.
- **Several radars.** Combine analyses from the history to see the joint coverage.
- **Radar plan by pit periods.** Compares up to ten topographies of the pit and shows, for each radar and period, whether
  its position is still usable: it flags positions that get mined, covered by fill or left without data, and suggests
  relocations. It adds the network's useful coverage per period and produces a «Plan de monitoreo» (monitoring plan) PDF
  with a Gantt chart by location, a CSV and an editable JSON plan.
  [How it works](#plan-radars-across-pit-periods).
- **Stable analysis identity.** An analysis keeps its name and colour (**R 3**) in the history, the viewer, **Resultados**,
  the report and the CSV.
- **Meeting report and exports.** «Informe para reunión» (meeting report) builds a PDF with a 3D cover, a radar table
  and maps; a technical PDF, CSV and PNG are also available.

## Try it in one minute

1. Open [the app](https://nibaldox.github.io/GeotRadarSim/) and press **Terreno sintético** (synthetic terrain) to
   load the example pit.
2. In **Radar**, choose a model. Pick the **Agregar radar** (add radar) tool in the viewer and click a crest.
3. Read the coverage: the colours on the terrain, the figures bar above the viewer and **Resultados** (results).
4. Pick the **Área a monitorear** (area to monitor) tool, click around a wall and double-click to close the area.
5. Open **Sugerir ubicación** and press **Calcular sugerencia** (compute suggestion).
6. Press **Informe para reunión** at the bottom of the **Análisis** tab of the sidebar to download the PDF.

To use your own topography, load a DXF or STL file with **Cargar STL / DXF** (load STL / DXF). The limit is 400 MB, the
dialog suggests a resolution that fits, and a binary STL is read faster than an ASCII one.

### Build a radar network on the active terrain

1. Under **Análisis → Red de radares** (Analysis → Radar network), clear **Calcular al ubicar** (Compute on placement)
   to prepare each position without running a separate analysis.
2. Choose a model and its settings in **Radar**. Place it using **Agregar radar** in the viewer or enter its
   coordinates in **Radar** and press **Aplicar** (Apply). Press **Agregar a la red** (Add to network) to keep the
   configuration, then repeat for each position.
3. Press **Calcular red** (Compute network). The panel shows figures for each radar and for **Red (unión)** (Network
   union), which counts each cell once. **Visibilidad (candidatos)** measures line of sight over candidate cells.
   **Cobertura útil (incidencia)** measures visible cells in the medium and high bands over the entire valid terrain.

Use **Quitar** (Remove) or **Vaciar red** (Clear network) to edit the list. Press **Calcular red** to refresh the figures
after editing. **Cancelar cálculo de red** (Cancel network calculation) stops the run and keeps the added positions.

### LOS calculation performance

Go to **Análisis → Ajustes → Rendimiento LOS** (Analysis → Settings → LOS performance) to adjust parallelism for
line-of-sight calculations in WebAssembly. Your browser saves the choice for analyses and plan calculations. When a
viewer calculation can split a radar's work across multiple workers, its batch processes the radars in order. Other
viewer workloads can analyze several radars at once, using one worker per radar.

The plan can split a radar's calculation when you click **Calcular** (compute), select or view a period, click
**Calcular todos** (compute all) or load **Plan de ejemplo** (example plan). The plan processes one period and one
radar at a time. PDF and CSV exports use **Calcular todos** to calculate pending figures.

- **Automático** (Automatic, default) adjusts the worker count to the device and the size of the calculation.
- **Ahorro de recursos** (Resource saving) uses up to 2 calculation workers to reduce CPU and memory use.
- **Máximo rendimiento** (Maximum performance) prioritizes speed and can use up to 12 workers when the device and
  workload allow it.

## Plan radars across pit periods

The plan compares up to ten topographies of the same pit (periods) and shows when a radar position stops being usable.
It is a placement aid, not a mine plan: it does not schedule excavation or calculate signal.

1. Open the app, open the **Plan** tab of the sidebar (next to **Análisis**) and press **Plan de ejemplo** (example
   plan). It loads nine synthetic periods, from «Actual» (the first day of the current month) to «Año 5» (five years
   later), and two radars, «Equipo 1» and «Equipo 2».
2. Press **Calcular todos** (compute all) in the footer of the tab. Each period row shows its operational radars and
   the network's useful coverage (`red x %`), and the **Cobertura por período** (coverage by period) chart draws one
   bar per period with that coverage.
3. Click a period, a bar of the chart, or a button of the bar at the bottom of the viewer, to view it: the viewer paints
   the coverage of its operational radars. In the earlier periods, the detail of «Equipo 1» warns «Se mina en Año 1»
   (mined in Año 1).
4. In the detail of the period in view, press **Analizar en el visor** (analyse in the viewer). Each operational radar
   enters the history as **R n**.
5. Press **PDF del plan** (plan PDF) to download the «Plan de monitoreo». **CSV del plan** is next to it in the footer;
   **Guardar plan** (save plan, an editable JSON) and **Abrir plan** (open plan) are the icons at the top of the tab.

<p align="center">
  <img src="./docs/readme/plan-periods.png" width="100%" alt="The «Plan» tab of the console with the example plan calculated (9 of 9): the «Cobertura por período» chart with one bar per period from «Actual» to «Año 5», each with the network's useful coverage and «Año 1» highlighted; the «Períodos» list with its nine rows, «Equipos» and «Ajustes del plan» collapsed, and the footer with «Calcular todos», «PDF del plan» and «CSV del plan». The 3D viewer shows the synthetic pit in «Año 1» painted by incidence with two radar markers (colored spheres with a post, not plan pins), the figures bar on top and the period bar along its bottom edge.">
</p>

<p align="center">
  <img src="./docs/readme/plan-gantt.png" width="100%" alt="Page «Carta Gantt de los equipos» of the «Plan de monitoreo» PDF for the example plan, with three rows named by elevation. In «Cota 964 m», «Equipo 1 · 12 meses», then a hatched stretch «Minada en Año 1»; an arrow marked «Se mina» leads to «Cota 989 m», where «Equipo 1 · 48 meses» goes on. In «Cota 954 m», «Equipo 2 · 60 meses».">
</p>

<p align="center"><sub>Both images use the bundled synthetic pit. The PDF page is the «Carta Gantt de los equipos»; its labels are in Spanish, as in the app.</sub></p>

How to read the Gantt chart:

- **One row per location, not per radar.** Each row is named by its elevation («Cota 964 m») with its coordinates below, so a
  radar that moves is not read as one that stays. Each period is a snapshot of the pit at its date.
- **The bar says which radar and for how long** («Equipo 1 · 12 meses»). An **arrow** marks each move to another location and
  names its reason («Se mina»).
- **The hatched stretch** marks a location that was left because it no longer served, with the snapshot where it stopped
  («Minada en Año 1»). **«Libre»** (free) says that a location stays empty until another radar arrives.
- If the chart does not fit on one sheet, it continues on further sheets with the same axis; a move across sheets reads
  «pasa a …, pág. N» and the arrival «Viene de la pág. N».

The first terrain sets the resolution of the plan. If it does not fit at the **Resolución de importación** (import
resolution), the plan uses the finest one that fits and says so. The other periods must fit at that resolution.

More detail in the [technical reference](docs/technical.md#radar-plan-by-pit-periods).

## How it works

```text
DXF / STL file, or the example pit
  ↓  Terrain Worker: regular elevation grid (STL: triangle rasterization; DXF: IDW)
  ↓  LOS Worker, Rust → WebAssembly: one straight ray per cell
  ↓  quality layers: surface incidence, movement projection
  ↓  figures, area coverage, placement suggestion
  →  meeting report, technical PDF, CSV, PNG
```

The line of sight is a straight ray over the triangles of the terrain grid. Cell states, metric formulas, quality
bands, CSV columns and grid limits are described in the [technical reference](docs/technical.md).

## What it is not

- Not an RF model: no propagation, attenuation, SNR, detection probability or radar resolution.
- The bundled radar profiles are editable software defaults, not manufacturer specifications.
- Results depend on the input topography and the grid resolution.
- Coordinates use the terrain's own frame; the app does not store a datum or zone.
- Placement suggestions are not guaranteed to be optimal for the movement-projection objective.

## Privacy

Everything runs in your browser; there is no analysis server. The production build sets a Content Security Policy
with `connect-src 'self'`, so the app cannot send your terrain or results to external origins.

## Run locally

Requirements: Node.js 24, the Rust toolchain pinned in `rust/rust-toolchain.toml` (with the
`wasm32-unknown-unknown` target) and `wasm-bindgen-cli` at the version in `rust/Cargo.lock`.

```bash
git clone https://github.com/nibaldox/GeotRadarSim.git
cd GeotRadarSim/frontend
npm ci
npm run dev        # builds the WebAssembly core, then starts Vite
```

Open <http://localhost:5173/GeotRadarSim/>.

Tests:

```bash
cd frontend && npm test && npm run build
cd ../rust
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

## Roadmap

- [ ] Contour labels in the viewer
- [ ] Radar beam-cone visualization
- [ ] Import/export of a radar network configuration (JSON)
- [ ] Mobile layout

## Contributing

Issues and pull requests are welcome at [GitHub Issues](https://github.com/nibaldox/GeotRadarSim/issues). Accuracy of
the geometric contract, explicit no-data handling and reproducible behaviour matter more than physical or performance
claims without evidence.

## License

MIT — see [LICENSE](LICENSE).

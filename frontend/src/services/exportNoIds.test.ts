import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateCSVBlob, generatePDFBlob } from "./exportEngine";
import * as api from "./api";
import { jsPDF } from "jspdf";
import { analysisExportFilename, cloneAnalysisSnapshot, prepareExport } from "./exportActions";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { buildQualityExportContext } from "../utils/qualityReport";
import type { AnalysisSnapshot, LOSResponse, RadarConfig } from "../types/api";

// Datos sintéticos: ids con la forma de los internos de la app.
const TERRAIN_ID = "sample-pit-2-import-0";
const JOBS = ["los-job-1a2b3c", "los-job-9z8y7x"];
const RADAR_IDS = ["radar-interno-aaa111", "radar-interno-bbb222"];
const MODEL_IDS = ["perfil-interno-xt", "custom-perfil-zz"];
const PROFILE_NAMES = ["Perfil de ejemplo A", "Perfil de ejemplo B"];
const V2_HEADER = "row,col,state,incidence,projection,shadowed";
const NO_OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

const radarAt = (index: number, number: number) => ({
  radarId: RADAR_IDS[index]!, radarModelId: MODEL_IDS[index]!, position: { x: index + 1, y: index + 2, z: index + 3 },
  overrides: index === 0 ? { ...NO_OVERRIDES, rangeMin: 25, azCenter: 90, azWidth: 45 } : { ...NO_OVERRIDES },
  identity: { number, color: number === 3 ? "#44ff88" : "#ff4444" },
});
const twoRadars: AnalysisSnapshot = {
  terrainKey: { terrain_id: TERRAIN_ID, epoch: 4 }, analysisId: null, sourceAnalysisIds: JOBS, generation: 12,
  radars: [radarAt(0, 3), radarAt(1, 1)],
};
const { identity: _unnumbered, ...radarWithoutNumber } = radarAt(0, 3);
const oneRadar: AnalysisSnapshot = {
  terrainKey: { terrain_id: TERRAIN_ID, epoch: 4 }, analysisId: JOBS[0]!, sourceAnalysisIds: [JOBS[0]!], generation: 12,
  radars: [radarWithoutNumber],
};
const result = (): LOSResponse => ({
  shadow_grid: [[false, false, false], [true, false, false]],
  cell_states: new Uint8Array([5, 5, 5, 4, 0, 1]),
  grid_rows: 2, grid_cols: 3, resolution: 2, coverage_polygon: [], coverage_pct: 80, completeness_pct: 82.5,
  visible_area_m2: 12, shadow_zones: [{ zone_id: 1, cell_count: 1 }, { zone_id: 2, cell_count: 4 }],
  quality_grid: [[0, 0.5, 0], [0, 0, 0]], flat_quality_grid: new Float32Array([0, 0.5, NaN, -1, -1, -1]),
  flat_projection_grid: new Float32Array([NaN, 0.8, 0.25, NaN, NaN, NaN]), quality_model: "geometric-v2",
});
const legacyResult = (): LOSResponse => {
  const { quality_model: _model, flat_projection_grid: _projection, ...rest } = result();
  return rest as LOSResponse;
};

/** Texto de un PDF de jsPDF: octales decodificados como Latin-1 y paréntesis sin escapar. */
async function pdfLiteralText(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return raw
    .replace(/\\([0-7]{1,3})/g, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)))
    .replace(/\\([()\\])/g, "$1");
}

function qualityContext(snapshot: AnalysisSnapshot, losResult: LOSResponse) {
  const context = buildQualityExportContext({
    snapshot, losResult, metric: "INCIDENCE", policy: { mediumMin: 0.3, highMin: 0.7 },
    terrainGrid: [[0, 0, 0], [0, NaN, 0]],
    terrainMetadata: { terrain_id: TERRAIN_ID, resolution: 2, grid_rows: 2, grid_cols: 3 },
    terrainKey: snapshot.terrainKey,
  });
  expect(context).not.toBeNull();
  return context!;
}

const profileConfig = (id: string, name: string): RadarConfig => ({
  model_id: id, display_name: name, manufacturer: "Sintético", min_range_m: 10, max_range_m: 500,
  h_beam_width_deg: 30, v_beam_width_deg: 30, elevation_min_deg: -30, elevation_max_deg: 30,
  scan_pattern: "RAR", azimuth_range_deg: null,
});

const FORBIDDEN_IN_PDF = [
  TERRAIN_ID, "import-0", "Terrain", "Analysis", "job-", "los-job", ...RADAR_IDS, ...MODEL_IDS, "Epoch", "Generation",
  "Coverage Analysis", "Generated", "Quality Model", "Summary", "Metric", "Visible Area", "Resolution", "Shadow Zones",
  "Zone ID", "Cell Count", "Position", "Overrides", " Model:", " ID:",
];

describe("PDF técnico sin ids internos y en español", () => {
  it.each([
    ["con calidad v2 y dos radares", () => twoRadars, result, true],
    ["con calidad v2 y un radar", () => oneRadar, result, true],
    ["sin contexto de calidad", () => twoRadars, result, false],
    ["de un resultado heredado", () => oneRadar, legacyResult, false],
  ])("no imprime ids ni etiquetas en inglés %s", async (_name, pick, makeResult, withContext) => {
    const snapshot = pick();
    const losResult = makeResult();
    const context = withContext ? qualityContext(snapshot, losResult) : undefined;
    const text = await pdfLiteralText(generatePDFBlob(snapshot, losResult, context, PROFILE_NAMES));
    for (const forbidden of FORBIDDEN_IN_PDF) expect(text, forbidden).not.toContain(forbidden);
  });

  it("imprime las etiquetas en español y la malla del terreno", async () => {
    const snapshot = twoRadars;
    const losResult = result();
    const context = qualityContext(snapshot, losResult);
    const text = await pdfLiteralText(generatePDFBlob(snapshot, losResult, context, PROFILE_NAMES));
    expect(text).toContain("Informe técnico de cobertura) Tj");
    expect(text).toMatch(/\(GeotRadarSim .{1,3} Informe técnico de cobertura\) Tj/);
    expect(text).toContain("(Generado: ");
    expect(text).toContain("(Terreno: malla 3 \xD7 2 celdas de 2,0 m) Tj");
    expect(text).toContain("(Modelo de calidad: geometric-v2) Tj");
    expect(text).toContain("(Radar 3 \xB7 Modelo: Perfil de ejemplo A) Tj");
    expect(text).toContain("(Radar 3 \xB7 Posición: X=1.0  Y=2.0  Z=3.0) Tj");
    expect(text).toContain("(Radar 3 \xB7 Ajustes: Rango m\xEDn 25 m; Azimut 90\xB0; Apertura 45\xB0) Tj");
    expect(text).toContain("(Radar 1 \xB7 Modelo: Perfil de ejemplo B) Tj");
    expect(text).toContain("(Radar 1 \xB7 Posición: X=2.0  Y=3.0  Z=4.0) Tj");
    expect(text).not.toContain("Radar 1 \xB7 Ajustes");
    const labels = ["Resumen", "Indicador", "Valor", "Área visible", "Resolución", "Zonas de sombra", "Zona", "Celdas"];
    for (const label of labels) {
      expect(text, label).toContain(`(${label}) Tj`);
    }
    expect(text).toContain("(12.00 m\xB2) Tj");
    expect(text).toContain("(2 m) Tj");
    expect(text).toContain("(Cobertura útil y calidad) Tj");
  });

  it("un perfil que ya no está en el catálogo se imprime como «Sin datos», nunca como su id", async () => {
    const snapshot: AnalysisSnapshot = { ...oneRadar, radars: [...oneRadar.radars] };
    const text = await pdfLiteralText(generatePDFBlob(snapshot, result()));
    expect(text).toContain("(Radar \xB7 Modelo: Sin datos) Tj");
    expect(text).not.toContain(MODEL_IDS[0]!);
  });

  it("limita el nombre del perfil a una línea presentable", async () => {
    const snapshot: AnalysisSnapshot = { ...oneRadar, radars: [...oneRadar.radars] };
    const names = ["a".repeat(200) + "\nsegunda"];
    const text = await pdfLiteralText(generatePDFBlob(snapshot, result(), undefined, names));
    expect(text).not.toContain("a".repeat(200));
    expect(text).not.toContain("segunda");
  });
});

describe("«Ajustes» del PDF en español, con las etiquetas de la interfaz", () => {
  const withOverrides = (overrides: Record<string, number | null>): AnalysisSnapshot => ({
    ...oneRadar,
    radars: [{ ...oneRadar.radars[0]!, overrides: { ...NO_OVERRIDES, ...overrides } }],
  });
  const adjustments = async (snapshot: AnalysisSnapshot): Promise<string[]> => {
    const text = await pdfLiteralText(generatePDFBlob(snapshot, result(), undefined, PROFILE_NAMES));
    return [...text.matchAll(/\(Radar [^)]*Ajustes: ([^)]*)\) Tj/g)].map((match) => match[1]!);
  };

  it("usa «Rango mín/máx», «Elev. mín/máx», «Azimut» y «Apertura» con su unidad, en el orden de siempre", async () => {
    const all = withOverrides({ rangeMin: 25, rangeMax: 500, elMin: -10, elMax: 30, azCenter: 90, azWidth: 120 });
    const text = await pdfLiteralText(generatePDFBlob(all, result(), undefined, PROFILE_NAMES));
    // La línea puede partirse en el ancho útil: se unen los fragmentos consecutivos con un espacio.
    const joined = text.replace(/\) Tj\s+(?:[^(]*?)\(/g, " ");
    const full = "Ajustes: Rango m\xEDn 25 m; Rango m\xE1x 500 m; Elev. m\xEDn -10\xB0; Elev. m\xE1x 30\xB0; ";
    expect(joined).toContain(full + "Azimut 90\xB0; Apertura 120\xB0");
  });

  it("parte la línea de ajustes en el ancho útil de la página en lugar de salirse", async () => {
    const all = withOverrides({
      rangeMin: 1234.5678, rangeMax: 98765.4321, elMin: -12.3456, elMax: 45.6789, azCenter: 359.9999, azWidth: 123.4567,
    });
    const text = await pdfLiteralText(generatePDFBlob(all, result(), undefined, PROFILE_NAMES));
    const ruler = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    ruler.setFontSize(10);
    const widths = [...text.matchAll(/\(([^)]*)\) Tj/g)].map((match) => ruler.getTextWidth(match[1]!));
    expect(Math.max(...widths)).toBeLessThanOrEqual(182);
    expect(text.match(/Ajustes:/g)).toHaveLength(1);
    expect(text.replace(/\) Tj\s+(?:[^(]*?)\(/g, " ")).toContain("Apertura 123.4567\xB0");
  });

  it("omite los ajustes sin valor y no imprime la fila si no hay ninguno", async () => {
    const some = await adjustments(withOverrides({ azWidth: 45, rangeMax: 800 }));
    expect(some).toEqual(["Rango m\xE1x 800 m; Apertura 45\xB0"]);
    expect(await adjustments(withOverrides({}))).toEqual([]);
  });

  it("un valor no finito se imprime como «Sin datos» con su etiqueta", async () => {
    expect(await adjustments(withOverrides({ azCenter: Number.NaN }))).toEqual(["Azimut Sin datos"]);
  });

  it("el PDF no imprime los nombres de clave en inglés", async () => {
    const all = withOverrides({ rangeMin: 25, rangeMax: 500, elMin: -10, elMax: 30, azCenter: 90, azWidth: 120 });
    const text = await pdfLiteralText(generatePDFBlob(all, result(), undefined, PROFILE_NAMES));
    for (const key of ["rangeMin", "rangeMax", "elMin", "elMax", "azCenter", "azWidth"]) {
      expect(text, key).not.toContain(key);
    }
  });

  it("el CSV conserva «# Radar n Overrides» con las claves originales", async () => {
    const all = withOverrides({ rangeMin: 25, rangeMax: 500, elMin: -10, elMax: 30, azCenter: 90, azWidth: 120 });
    const csv = await generateCSVBlob(all, result()).text();
    expect(csv).toContain("# Radar Overrides,rangeMin=25; rangeMax=500; elMin=-10; elMax=30; azCenter=90; azWidth=120");
  });
});

describe("nombres de perfil por parámetro explícito", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("sin el cuarto parámetro, la línea de modelo dice «Sin datos» y nunca el id", async () => {
    const text = await pdfLiteralText(generatePDFBlob(twoRadars, result()));
    expect(text).toContain("(Radar 3 \xB7 Modelo: Sin datos) Tj");
    expect(text).toContain("(Radar 1 \xB7 Modelo: Sin datos) Tj");
    for (const id of MODEL_IDS) expect(text).not.toContain(id);
  });

  it("un nombre nulo (perfil que ya no existe) se imprime como «Sin datos»", async () => {
    const text = await pdfLiteralText(generatePDFBlob(twoRadars, result(), undefined, ["Perfil de ejemplo A", null]));
    expect(text).toContain("(Radar 3 \xB7 Modelo: Perfil de ejemplo A) Tj");
    expect(text).toContain("(Radar 1 \xB7 Modelo: Sin datos) Tj");
  });

  it("clonar el análisis después de elegir los nombres no los pierde", async () => {
    const copy: AnalysisSnapshot = { ...twoRadars, radars: twoRadars.radars.map((radar) => ({ ...radar })) };
    const text = await pdfLiteralText(generatePDFBlob(copy, result(), undefined, PROFILE_NAMES));
    expect(text).toContain("(Radar 3 \xB7 Modelo: Perfil de ejemplo A) Tj");
  });

  it("api.exportPDF reenvía los nombres de perfil al motor", async () => {
    const blob = await api.exportPDF(oneRadar, result(), undefined, ["Perfil reenviado"]);
    const text = await pdfLiteralText(blob);
    expect(text).toContain("(Radar \xB7 Modelo: Perfil reenviado) Tj");
  });

  it("api.exportPDF sin nombres imprime «Sin datos»", async () => {
    const text = await pdfLiteralText(await api.exportPDF(oneRadar, result()));
    expect(text).toContain("(Radar \xB7 Modelo: Sin datos) Tj");
  });

  it("prepareExport entrega a exportPDF los nombres del catálogo en el orden del análisis", async () => {
    useAnalysisStore.setState({
      losResult: result(), activeSnapshot: twoRadars, terrainKey: twoRadars.terrainKey, terrainTransitioning: false,
      radars: [
        profileConfig(MODEL_IDS[1]!, "Perfil de ejemplo B"),
        profileConfig(MODEL_IDS[0]!, "Perfil de ejemplo A"),
      ],
    });
    useTerrainStore.setState({
      metadata: { terrain_id: TERRAIN_ID, bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 1, max_y: 1, max_z: 1 },
        resolution: 2, grid_rows: 2, grid_cols: 3 },
      grid: [[0, 0, 0], [0, NaN, 0]], terrainKey: twoRadars.terrainKey,
    });
    const exporter = vi.spyOn(api, "exportPDF");
    await prepareExport("pdf");
    expect(exporter).toHaveBeenCalledOnce();
    expect(exporter.mock.calls[0]![3]).toEqual(["Perfil de ejemplo A", "Perfil de ejemplo B"]);
  });
});

describe("CSV sin las líneas de ids", () => {
  const lines = async (snapshot: AnalysisSnapshot, losResult: LOSResponse) =>
    (await generateCSVBlob(snapshot, losResult).text()).split("\n");

  it.each([
    ["dos radares con calidad v2", () => twoRadars, result],
    ["un radar con calidad v2", () => oneRadar, result],
    ["un radar heredado", () => oneRadar, legacyResult],
  ])("no escribe «Terrain ID», «Analysis ID» ni «Radar n ID»: %s", async (_name, pick, makeResult) => {
    const csv = (await generateCSVBlob(pick(), makeResult()).text());
    expect(csv).not.toMatch(/^# Terrain ID,/m);
    expect(csv).not.toMatch(/^# Analysis ID/m);
    expect(csv).not.toMatch(/^# Radar( \d+)? ID,/m);
    for (const id of [TERRAIN_ID, ...JOBS, ...RADAR_IDS]) expect(csv, id).not.toContain(id);
  });

  it("conserva las demás líneas de metadatos", async () => {
    const all = await lines(twoRadars, result());
    expect(all).toContain("# GeotRadarSim — Coverage Analysis");
    expect(all).toContain("# Terrain Epoch,4");
    expect(all).toContain("# Analysis Generation,12");
    expect(all).toContain(`# Radar 3 Model,${MODEL_IDS[0]}`);
    expect(all).toContain("# Radar 3 Position X,1.000");
    expect(all).toContain("# Radar 3 Overrides,rangeMin=25; azCenter=90; azWidth=45");
    expect(all).toContain(`# Radar 1 Model,${MODEL_IDS[1]}`);
    expect(all).toContain("# Grid Dimensions,2x3");
    expect(all).toContain("# Quality Model,geometric-v2");
  });

  it.each([
    [result, V2_HEADER, `# Cell States (${V2_HEADER})`],
    [legacyResult, "row,col,state,quality,shadowed", "# Cell States (row,col,state,quality,shadowed)"],
  ])("conserva intacta la cabecera de datos %#", async (makeResult, header, note) => {
    const all = await lines(oneRadar, makeResult());
    const at = all.indexOf(header);
    expect(at).toBeGreaterThan(0);
    expect(all[at - 1]).not.toBe("");
    expect(all.join("\n")).toContain(note);
    expect(all.slice(at + 1)).toHaveLength(6);
    expect(all[at + 1]!.startsWith("0,0,VISIBLE")).toBe(true);
  });
});

describe("nombres de archivo de los exportes del análisis", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 22, 9, 5));
    const losResult = result();
    useAnalysisStore.setState({
      losResult, activeSnapshot: oneRadar, terrainKey: oneRadar.terrainKey, terrainTransitioning: false,
      radars: [profileConfig(MODEL_IDS[0]!, "Perfil de ejemplo A")],
    });
    useTerrainStore.setState({
      metadata: { terrain_id: TERRAIN_ID, bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 1, max_y: 1, max_z: 1 },
        resolution: 2, grid_rows: 2, grid_cols: 3 },
      grid: [[0, 0, 0], [0, NaN, 0]], terrainKey: oneRadar.terrainKey,
    });
    useVectorStore.setState({ visualizationMode: "QUALITY" });
    useQualityPolicyStore.getState().resetPolicy();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.querySelectorAll("canvas").forEach((canvas) => canvas.remove());
  });

  it("PDF técnico: informe-tecnico-AAAA-MM-DD-HHMM.pdf", async () => {
    const prepared = await prepareExport("pdf");
    expect(prepared.filename).toBe("informe-tecnico-2026-11-22-0905.pdf");
  });

  it("CSV: datos-cobertura-AAAA-MM-DD-HHMM.csv", async () => {
    const prepared = await prepareExport("csv");
    expect(prepared.filename).toBe("datos-cobertura-2026-11-22-0905.csv");
  });

  it("PNG: vista-terreno-AAAA-MM-DD-HHMM.png", async () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    vi.spyOn(canvas, "toBlob").mockImplementation((callback) => callback(new Blob(["png"], { type: "image/png" })));
    const prepared = await prepareExport("png");
    expect(prepared.filename).toBe("vista-terreno-2026-11-22-0905.png");
  });

  it("usa la hora local y rellena con ceros", () => {
    const january = analysisExportFilename("informe-tecnico", "pdf", new Date(2027, 0, 3, 0, 7));
    const december = analysisExportFilename("vista-terreno", "png", new Date(2026, 11, 31, 23, 59));
    expect(january).toBe("informe-tecnico-2027-01-03-0007.pdf");
    expect(december).toBe("vista-terreno-2026-12-31-2359.png");
  });

  it("ningún nombre contiene el id del terreno", async () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    vi.spyOn(canvas, "toBlob").mockImplementation((callback) => callback(new Blob(["png"], { type: "image/png" })));
    for (const format of ["pdf", "csv", "png"] as const) {
      const { filename } = await prepareExport(format);
      expect(filename).not.toContain(TERRAIN_ID);
      expect(filename).not.toContain("import");
      expect(filename).toMatch(/^[a-z-]+-\d{4}-\d{2}-\d{2}-\d{4}\.(pdf|csv|png)$/);
    }
  });

  it("el PDF que descarga el botón muestra el nombre del perfil de la interfaz y ningún id", async () => {
    const { blob } = await prepareExport("pdf");
    const text = await pdfLiteralText(blob);
    expect(text).toContain("(Radar \xB7 Modelo: Perfil de ejemplo A) Tj");
    expect(text).not.toContain(MODEL_IDS[0]!);
    expect(text).not.toContain(TERRAIN_ID);
    expect(text).not.toContain(RADAR_IDS[0]!);
    expect(text).not.toContain(JOBS[0]!);
  });

  it("el CSV que descarga el botón no lleva ids", async () => {
    const { blob } = await prepareExport("csv");
    const csv = await blob.text();
    for (const id of [TERRAIN_ID, JOBS[0]!, RADAR_IDS[0]!]) expect(csv).not.toContain(id);
    expect(csv).toContain("row,col,state,incidence,projection,shadowed");
  });

  it("el clon que viaja al exporte no agrega campos al análisis", () => {
    expect(Object.keys(cloneAnalysisSnapshot(oneRadar).radars[0]!).sort())
      .toEqual(["overrides", "position", "radarId", "radarModelId"]);
  });
});

/**
 * Export Engine Service.
 *
 * Provides pure functions to generate PDF reports and CSV data for LOS coverage.
 * An optional quality-report context (captured at the export click and verified
 * against the exact snapshot/result) adds the geometric-v2 useful-coverage and
 * quality metadata; without it the legacy report is generated untouched and no
 * quality summary is invented.
 */

import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { winAnsiText } from "../report/winAnsi";
import { LOSCellState } from "../types/api";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";
import { snapshotIdentities } from "../utils/analysisIdentity";
import { metricLabel } from "../utils/qualityMetrics";
import { validateQualityExportContext } from "../utils/qualityReport";
import type { QualityExportContext } from "../utils/qualityReport";
import type { ScanTimeExport } from "../utils/scanTime";
import { worstInterferenceLevel } from "../utils/interference";
import type { InterferenceAssessment, InterferencePair } from "../utils/interference";
import { interferenceLevelCsv, interferenceReasonText } from "../utils/interferenceText";

export class ScanExportContextError extends Error {
  constructor() { super("El contexto de escaneo no corresponde al análisis."); this.name = "ScanExportContextError"; }
}

/** Contexto del riesgo de interferencia capturado en el clic: lo escribe `captureInterferenceExport`. */
export interface InterferenceExport {
  readonly generation: number;
  readonly sourceAnalysisIds: readonly string[];
  readonly assessment: InterferenceAssessment;
  /** Etiqueta de cada radar, en el orden de `snapshot.radars`. */
  readonly labels: readonly string[];
}

export class InterferenceExportContextError extends Error {
  constructor() {
    super("El contexto de interferencia no corresponde al análisis.");
    this.name = "InterferenceExportContextError";
  }
}

export function csvText(value: string): string {
  const dangerous = /^[=+@\-\t\r]/.test(value);
  const safe = dangerous ? "'" + value : value;
  // A standalone -90 segment can be a formula; azCenter=-90 starts with a name and is safe.
  const dangerousSegment = value.split(/[;\t]/).some((segment) => /^[=+@-]/.test(segment.trimStart()));
  return dangerous || dangerousSegment || /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Texto libre del PDF: una línea, en WinAnsi (antes de recortar: no parte un emoji), de 70 caracteres como máximo. */
function pdfText(value: string): string {
  const singleLine = winAnsiText(value.replace(/[\r\n]+/g, " "));
  return singleLine.length > 70 ? singleLine.slice(0, 69) + "…" : singleLine;
}

function formatNullablePercent(value: number | null): string {
  return value !== null && Number.isFinite(value) ? `${value.toFixed(2)} %` : "Sin datos";
}

function formatPercentValue(value: number | null): string {
  return value !== null && Number.isFinite(value) ? value.toFixed(2) : "N/A";
}

function formatFinite(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "Sin datos";
}

function formatRadarOverrides(overrides: AnalysisSnapshot["radars"][number]["overrides"]): string {
  return ([
    ["rangeMin", overrides.rangeMin],
    ["rangeMax", overrides.rangeMax],
    ["elMin", overrides.elMin],
    ["elMax", overrides.elMax],
    ["azCenter", overrides.azCenter],
    ["azWidth", overrides.azWidth],
  ] as const)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}=${Number.isFinite(value) ? value : "Sin datos"}`)
    .join("; ");
}

/** Nombre del perfil como lo muestra la interfaz; sin nombre, «Sin datos», nunca el id interno del modelo. */
function radarModelLabel(names: readonly (string | null)[] | undefined, index: number): string {
  const name = names?.[index];
  return name ? pdfText(name) : "Sin datos";
}

/** Etiquetas y unidades de «Ajustes» en el PDF: las mismas de los campos de `RadarControls`. */
const PDF_OVERRIDE_LABELS = [
  ["rangeMin", "Rango mín", " m"],
  ["rangeMax", "Rango máx", " m"],
  ["elMin", "Elev. mín", "°"],
  ["elMax", "Elev. máx", "°"],
  ["azCenter", "Azimut", "°"],
  ["azWidth", "Apertura", "°"],
] as const;

/** «Rango mín 25 m; Azimut 90°; Apertura 120°»: mismo orden y valores que `formatRadarOverrides`. */
function formatRadarOverridesForPdf(overrides: AnalysisSnapshot["radars"][number]["overrides"]): string {
  return PDF_OVERRIDE_LABELS
    .filter(([key]) => overrides[key] !== null)
    .map(([key, label, unit]) => {
      const value = overrides[key];
      return Number.isFinite(value) ? `${label} ${value}${unit}` : `${label} Sin datos`;
    })
    .join("; ");
}

/** «Terreno: malla N × M celdas»: la resolución sale una sola vez, en la fila «Resolución» de la tabla «Resumen». */
function terrainMeshLabel(losResult: LOSResponse): string {
  return `Terreno: malla ${losResult.grid_cols} × ${losResult.grid_rows} celdas`;
}

function cellStateName(state: number): string {
  switch (state) {
    case LOSCellState.NODATA: return "NODATA";
    case LOSCellState.OUT_OF_RANGE: return "OUT_OF_RANGE";
    case LOSCellState.OUTSIDE_FOV: return "OUTSIDE_FOV";
    case LOSCellState.UNKNOWN_RAY: return "UNKNOWN_RAY";
    case LOSCellState.SHADOW: return "SHADOW";
    case LOSCellState.VISIBLE: return "VISIBLE";
    default: return "UNKNOWN_RAY";
  }
}

/**
 * Verified context for the exact snapshot/result being exported, or null for a
 * direct legacy call. Any provided context that does not belong to this export
 * is rejected instead of being reported.
 */
function verifiedContext(
  context: QualityExportContext | undefined,
  snapshot: AnalysisSnapshot,
  losResult: LOSResponse,
): QualityExportContext | null {
  return context === undefined ? null : validateQualityExportContext(context, snapshot, losResult);
}

/**
 * Measured v2 index cell value (0..1) as a Float32 round-trip token: the
 * shortest decimal that parses back to the same Float32, so per-cell rows
 * reproduce the summary band counts exactly. Measured zero prints as 0;
 * non-visible or missing indices stay blank. No 4-decimal rounding: it can
 * round a value across a threshold (0.29998 → "0.3000").
 */
function measuredIndex(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0 || value > 1) return "";
  if (value === 0) return "0";
  for (let digits = 1; digits <= 9; digits++) {
    const token = value.toPrecision(digits);
    if (Math.fround(Number(token)) === value) return token;
  }
  return String(value);
}

function qualityDistributionRows(context: QualityExportContext, losResult: LOSResponse): string[][] {
  const { summary, target, policy, metric, qualityModel } = context;
  const dist = summary.distribution;
  const distCell = (pct: number, count: number): string => `${pct.toFixed(2)} % (${count})`;
  return [
    ["Modelo de calidad", qualityModel],
    ["Métrica del índice", metricLabel(metric)],
    ["Umbrales de clasificación", `media >= ${policy.mediumMin}; alta >= ${policy.highMin} (provisional; no certificado)`],
    ["Precisión de clasificación", "Índices y umbrales en Float32"],
    ["Objetivo común", pdfText(target.label)],
    ["Celdas objetivo", String(target.cellCount)],
    ["Área nominal (planar)", `${formatFinite(target.nominalAreaM2, 2)} m²`],
    ["Cobertura útil", formatNullablePercent(summary.usefulCoveragePct)],
    ["Área útil", summary.usefulAreaM2 === null ? "Sin datos" : `${formatFinite(summary.usefulAreaM2, 2)} m²`],
    ["Media + alta de lo visible", formatNullablePercent(summary.mediumHighAmongVisiblePct)],
    ["Distribución de lo visible — Baja", dist ? distCell(dist.lowPct, dist.lowCount) : "Sin datos"],
    ["Distribución de lo visible — Media", dist ? distCell(dist.mediumPct, dist.mediumCount) : "Sin datos"],
    ["Distribución de lo visible — Alta", dist ? distCell(dist.highPct, dist.highCount) : "Sin datos"],
    ["Sin índice (visible)", dist ? distCell(dist.noIndexPct, dist.noIndexCount) : "Sin datos"],
    ["Visibilidad (candidatos)", formatNullablePercent(losResult.coverage_pct)],
  ];
}

/** Margen inferior y relleno por defecto de jspdf-autotable (40 pt y 5 pt), en las unidades del documento. */
const autoTableMarginMm = (doc: jsPDF): number => 40 / doc.internal.scaleFactor;
const autoTablePaddingMm = (doc: jsPDF): number => 5 / doc.internal.scaleFactor;
const TABLE_FONT_PT = 10;
const ZONE_TABLE_FONT_PT = 9;
const SECTION_MIN_ROWS = 3;
const ZONE_TITLE_TO_TABLE_MM = 14;
const ZONE_NEW_PAGE_TOP_MM = 10;
const SUMMARY_TITLE_TO_TABLE_MM = 4;
const SUMMARY_ROWS = 5;
const SUMMARY_NEW_PAGE_TITLE_MM = 20;

/**
 * Q3 y Q7 · ¿caben la cabecera y hasta tres filas (o todas, si son menos) de una tabla cuyo título está `top` mm más
 * arriba que la tabla (`titleToTableMm`), antes del margen inferior de `autoTable`? `rows` cuenta las filas de datos.
 */
function sectionFits(doc: jsPDF, top: number, titleToTableMm: number, rows: number, fontPt = TABLE_FONT_PT): boolean {
  const rowMm = fontPt * doc.getLineHeightFactor() / doc.internal.scaleFactor + 2 * autoTablePaddingMm(doc);
  const needed = 1 + Math.min(rows, SECTION_MIN_ROWS);
  const limit = doc.internal.pageSize.getHeight() - autoTableMarginMm(doc);
  return top + titleToTableMm + needed * rowMm <= limit;
}

export function generatePDFBlob(
  snapshot: AnalysisSnapshot,
  losResult: LOSResponse,
  context?: QualityExportContext,
  radarModelNames?: readonly (string | null)[]
): Blob {
  const qualityContext = verifiedContext(context, snapshot, losResult);
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });

  doc.setFontSize(18);
  doc.setTextColor(30, 40, 80);
  doc.text("GeotRadarSim — Informe técnico de cobertura", 14, 20);

  doc.setFontSize(10);
  doc.setTextColor(100, 100, 100);
  let metadataY = 28;
  doc.text(winAnsiText(`Generado: ${new Date().toLocaleString()}`), 14, metadataY);
  metadataY += 6;
  doc.text(terrainMeshLabel(losResult), 14, metadataY);
  metadataY += 6;
  if (losResult.quality_model) {
    doc.text(`Modelo de calidad: ${pdfText(losResult.quality_model)}`, 14, metadataY);
    metadataY += 6;
  }

  const ids = snapshotIdentities(snapshot);
  for (const [index, radar] of snapshot.radars.entries()) {
    const prefix = ids ? `Radar ${ids[index]!.number}` : (snapshot.radars.length > 1 ? `Radar ${index + 1}` : "Radar");
    doc.text(`${prefix} · Modelo: ${radarModelLabel(radarModelNames, index)}`, 14, metadataY);
    metadataY += 6;
    const { x, y, z } = radar.position;
    doc.text(
      `${prefix} · Posición: X=${formatFinite(x, 1)}  Y=${formatFinite(y, 1)}  Z=${formatFinite(z, 1)}`,
      14,
      metadataY
    );
    metadataY += 6;
    const overrides = formatRadarOverridesForPdf(radar.overrides);
    if (overrides) {
      // Con los seis ajustes la línea supera el ancho útil: se parte en el espacio, nunca se recorta.
      const lines: string[] = doc.splitTextToSize(`${prefix} · Ajustes: ${overrides}`, 182);
      for (const line of lines) {
        doc.text(line, 14, metadataY);
        metadataY += 6;
      }
    }
  }

  doc.setDrawColor(180, 180, 180);
  doc.line(14, metadataY, 196, metadataY);
  metadataY += 8;

  let sectionY = metadataY;
  if (qualityContext) {
    doc.setFontSize(12);
    doc.setTextColor(30, 40, 80);
    doc.text("Cobertura útil y calidad", 14, sectionY);
    autoTable(doc, {
      startY: sectionY + 4,
      head: [["Concepto", "Valor"]],
      body: [
        ...qualityDistributionRows(qualityContext, losResult),
        ["Completitud", formatNullablePercent(losResult.completeness_pct)],
      ],
      styles: { fontSize: 10 },
      headStyles: { fillColor: [30, 120, 80] },
      columnStyles: { 0: { fontStyle: "bold", cellWidth: 70 } },
    });
    sectionY = ((doc as any).lastAutoTable?.finalY ?? sectionY + 40) + 10;
  }

  // Q7 · «Resumen» no queda con el título o la cabecera solos al pie: sin sitio para tres filas, va a otra página.
  if (!sectionFits(doc, sectionY, SUMMARY_TITLE_TO_TABLE_MM, SUMMARY_ROWS)) {
    doc.addPage();
    sectionY = SUMMARY_NEW_PAGE_TITLE_MM;
  }
  doc.setFontSize(12);
  doc.setTextColor(30, 40, 80);
  doc.text("Resumen", 14, sectionY);
  const summaryStartY = sectionY + SUMMARY_TITLE_TO_TABLE_MM;


  const visibleArea = Number.isFinite(losResult.visible_area_m2)
    ? `${losResult.visible_area_m2.toFixed(2)} m²`
    : "Sin datos";
  autoTable(doc, {
    startY: summaryStartY,
    head: [["Indicador", "Valor"]],
    body: [
      ["Visibilidad (candidatos)", formatNullablePercent(losResult.coverage_pct)],
      ["Completitud", formatNullablePercent(losResult.completeness_pct)],
      ["Área visible", visibleArea],
      ["Resolución", Number.isFinite(losResult.resolution) ? `${losResult.resolution} m` : "Sin datos"],
      ["Zonas de sombra", String(losResult.shadow_zones.length)],
    ],
    styles: { fontSize: 10 },
    headStyles: { fillColor: [30, 40, 120] },
    columnStyles: { 0: { fontStyle: "bold", cellWidth: 60 } },
  });

  if (losResult.shadow_zones.length > 0) {
    let zonesTop = (doc as any).lastAutoTable?.finalY ?? 100;
    // Q3 · el título y la cabecera no quedan al pie sin filas: sin sitio para tres filas, la sección va a otra página.
    if (!sectionFits(doc, zonesTop, ZONE_TITLE_TO_TABLE_MM, losResult.shadow_zones.length, ZONE_TABLE_FONT_PT)) {
      doc.addPage();
      zonesTop = ZONE_NEW_PAGE_TOP_MM;
    }
    doc.setFontSize(12);
    doc.setTextColor(30, 40, 80);
    doc.text("Zonas de sombra", 14, zonesTop + 10);
    autoTable(doc, {
      startY: zonesTop + 14,
      head: [["Zona", "Celdas"]],
      body: losResult.shadow_zones.map((zone) => [String(zone.zone_id), String(zone.cell_count)]),
      styles: { fontSize: 9 },
      headStyles: { fillColor: [160, 60, 60] },
    });
  }

  return new Blob([doc.output("arraybuffer")], { type: "application/pdf" });
}

const NO_DATA = "Sin datos";
/** El CSV lleva el área compartida en hectáreas con 4 decimales: una celda pequeña no debe verse como 0. */
const SHARED_HECTARES_DIGITS = 4;
/** Una celda de 0,5 m (0,25 m² = 0,000025 ha) daría 0.0000 con 4 decimales: ahí el CSV usa 6. */
const SMALL_SHARED_HECTARES_DIGITS = 6;
const SQUARE_METERS_PER_HECTARE = 10_000;

function interferenceMatches(interference: InterferenceExport, snapshot: AnalysisSnapshot): boolean {
  const count = snapshot.radars.length;
  const sameIds = interference.sourceAnalysisIds.length === snapshot.sourceAnalysisIds.length &&
    interference.sourceAnalysisIds.every((id, index) => id === snapshot.sourceAnalysisIds[index]);
  const pairsInRange = interference.assessment.pairs.every((pair) =>
    Number.isInteger(pair.a) && Number.isInteger(pair.b) && pair.a >= 0 && pair.a < pair.b && pair.b < count);
  return interference.generation === snapshot.generation && sameIds && interference.labels.length === count &&
    pairsInRange;
}

function yesNoCell(value: boolean | null): string {
  if (value === null) return NO_DATA;
  return value ? "sí" : "no";
}

function distanceCell(meters: number | null): string {
  return meters !== null && Number.isFinite(meters) ? meters.toFixed(1) : NO_DATA;
}

function sharedHectaresCell(areaM2: number | null): string {
  if (areaM2 === null || !Number.isFinite(areaM2)) return NO_DATA;
  const hectares = areaM2 / SQUARE_METERS_PER_HECTARE;
  const text = hectares.toFixed(SHARED_HECTARES_DIGITS);
  // Solo un área positiva que con 4 decimales se vería como cero; el área exactamente 0 sigue siendo 0.0000.
  return areaM2 > 0 && Number(text) === 0 ? hectares.toFixed(SMALL_SHARED_HECTARES_DIGITS) : text;
}

/** Las columnas geométricas solo existen cuando el par llegó a trazar el rayo entre las antenas. */
function geometryCells(pair: InterferencePair): string[] {
  const reason = pair.reason;
  if (reason.kind !== "geometria") return [NO_DATA, NO_DATA, NO_DATA, NO_DATA];
  return [
    yesNoCell(reason.lineOfSight), yesNoCell(reason.aPointsAtB), yesNoCell(reason.bPointsAtA),
    sharedHectaresCell(reason.sharedAreaM2),
  ];
}

function interferencePairRow(pair: InterferencePair, position: number, labels: readonly string[]): string {
  const labelA = labels[pair.a] ?? NO_DATA;
  const labelB = labels[pair.b] ?? NO_DATA;
  const cells = [
    "# Interferencia par", String(position), csvText(labelA), csvText(labelB),
    csvText(interferenceLevelCsv(pair.level)), distanceCell(pair.distanceM),
    csvText(pair.bandA ?? NO_DATA), csvText(pair.bandB ?? NO_DATA), ...geometryCells(pair),
    csvText(interferenceReasonText(pair, labelA, labelB, ".")),
  ];
  return cells.join(",");
}

const INTERFERENCE_COLUMNS = [
  "# Interferencia columnas", "n", "radar A", "radar B", "nivel", "distancia m", "banda A", "banda B",
  "línea de vista", "A apunta a B", "B apunta a A", "pared compartida ha", "motivo",
].join(",");

/** Filas del riesgo de interferencia por par: todos los pares, sin truncar. */
function interferenceRows(interference: InterferenceExport): string[] {
  const { assessment, labels } = interference;
  const worst = worstInterferenceLevel(assessment.pairs);
  return [
    "# Riesgo de interferencia,estimación geométrica; sin potencia ni probabilidad",
    `# Interferencia pares evaluados,${assessment.pairs.length}`,
    `# Interferencia pares omitidos por misma posición,${assessment.omittedSamePosition}`,
    `# Interferencia peor nivel,${worst === null ? NO_DATA : csvText(interferenceLevelCsv(worst))}`,
    INTERFERENCE_COLUMNS,
    ...assessment.pairs.map((pair, index) => interferencePairRow(pair, index + 1, labels)),
  ];
}

export function generateCSVBlob(
  snapshot: AnalysisSnapshot,
  losResult: LOSResponse,
  context?: QualityExportContext,
  scan?: ScanTimeExport,
  interference?: InterferenceExport,
): Blob {
  if (interference && !interferenceMatches(interference, snapshot)) throw new InterferenceExportContextError();
  if (scan && (scan.generation !== snapshot.generation || scan.sourceAnalysisIds.length !== snapshot.sourceAnalysisIds.length || scan.sourceAnalysisIds.some((id, i) => id !== snapshot.sourceAnalysisIds[i]) || scan.summary.radars.length !== snapshot.radars.length)) throw new ScanExportContextError();
  const qualityContext = verifiedContext(context, snapshot, losResult);
  const rows: string[] = [];
  rows.push("# GeotRadarSim — Coverage Analysis");
  rows.push(`# Generated,${csvText(new Date().toLocaleString())}`);
  rows.push(`# Terrain Epoch,${snapshot.terrainKey.epoch}`);
  rows.push(`# Analysis Generation,${snapshot.generation}`);
  const ids = snapshotIdentities(snapshot);
  snapshot.radars.forEach((radar, index) => {
    const prefix = ids ? `Radar ${ids[index]!.number}` : (snapshot.radars.length > 1 ? `Radar ${index + 1}` : "Radar");
    rows.push(`# ${prefix} Model,${csvText(radar.radarModelId)}`);
    rows.push(`# ${prefix} Position X,${formatFinite(radar.position.x, 3)}`);
    rows.push(`# ${prefix} Position Y,${formatFinite(radar.position.y, 3)}`);
    rows.push(`# ${prefix} Position Z,${formatFinite(radar.position.z, 3)}`);
    const overrides = formatRadarOverrides(radar.overrides);
    if (overrides) rows.push(`# ${prefix} Overrides,${csvText(overrides)}`);
    if (scan) {
      const s = scan.summary.radars[index]!;
      const number = (n: number | null, digits?: number) => typeof n === "number" && Number.isFinite(n) ? (digits === undefined ? String(n) : n.toFixed(digits)) : "Sin datos";
      const outcome = (n: number | null, digits: number) => s.status === "no-visible" ? "Sin celdas visibles" : s.status !== "ok" ? "Sin datos" : number(n, digits);
      rows.push(`# ${prefix} Tiempo de escaneo min,${typeof s.timeMin === "number" && Number.isFinite(s.timeMin) ? String(Number(s.timeMin.toFixed(2))) : "Sin datos"}`);
      rows.push(`# ${prefix} Tiempo de escaneo origen,${radar.scan && s.timeMin !== null && Number.isFinite(s.timeMin) ? (radar.scan.overridden ? "ajustado" : "perfil") : "Sin datos"}`);
      rows.push(`# ${prefix} Barrido de fábrica grados,${number(s.factorySweepDeg)}`);
      rows.push(`# ${prefix} Arco de la pared grados,${outcome(s.arcDeg, 2)}`);
      rows.push(`# ${prefix} Escaneo de la pared s,${outcome(s.wallSeconds, 1)}`);
    }
  });
  if (scan) {
    rows.push(`# Escaneo de la pared alcance,${scan.summary.scope === "aoi" ? "área a monitorear" : "todo lo visible"}`);
    if (snapshot.radars.length >= 2) {
      const s = scan.summary;
      rows.push(`# Escaneo de la red s,${s.status === "no-visible" ? "Sin celdas visibles" : s.status === "ok" && s.networkSeconds !== null && Number.isFinite(s.networkSeconds) ? s.networkSeconds.toFixed(1) : "Sin datos"}`);
    }
  }
  if (interference && snapshot.radars.length >= 2) rows.push(...interferenceRows(interference));
  rows.push(`# Visibilidad (candidatos) %,${formatPercentValue(losResult.coverage_pct)}`);
  rows.push(`# Completitud %,${formatPercentValue(losResult.completeness_pct)}`);
  rows.push(`# Visible Area m2,${formatFinite(losResult.visible_area_m2, 2)}`);
  rows.push(`# Resolution m,${formatFinite(losResult.resolution, 3)}`);
  rows.push(`# Grid Dimensions,${losResult.grid_rows}x${losResult.grid_cols}`);
  rows.push(`# Shadow Zones,${losResult.shadow_zones.length}`);
  if (losResult.quality_model) rows.push(`# Quality Model,${csvText(losResult.quality_model)}`);

  if (qualityContext) {
    const { summary, target, policy, metric, qualityModel } = qualityContext;
    const dist = summary.distribution;
    const distShare = (pct: number, count: number): string => `${pct.toFixed(2)} (${count})`;
    rows.push("");
    rows.push("# Informe de calidad (cobertura útil)");
    rows.push(`# Modelo de calidad,${csvText(qualityModel)}`);
    rows.push(`# Métrica del índice,${csvText(metricLabel(metric))}`);
    rows.push(`# Umbrales de clasificación,media >= ${policy.mediumMin}; alta >= ${policy.highMin} (provisional; no certificado)`);
    rows.push("# Precisión de clasificación,Float32 (índices y umbrales; comparar en Float32 para reproducir)");
    rows.push(`# Objetivo común,${csvText(target.label)}`);
    rows.push(`# Celdas objetivo,${target.cellCount}`);
    rows.push(`# Área nominal m2,${formatFinite(target.nominalAreaM2, 2)}`);
    rows.push(`# Cobertura útil %,${formatPercentValue(summary.usefulCoveragePct)}`);
    rows.push(`# Área útil m2,${summary.usefulAreaM2 === null ? "N/A" : formatFinite(summary.usefulAreaM2, 2)}`);
    rows.push(`# Media + alta de lo visible %,${formatPercentValue(summary.mediumHighAmongVisiblePct)}`);
    rows.push(`# Distribución baja %,${dist ? distShare(dist.lowPct, dist.lowCount) : "N/A"}`);
    rows.push(`# Distribución media %,${dist ? distShare(dist.mediumPct, dist.mediumCount) : "N/A"}`);
    rows.push(`# Distribución alta %,${dist ? distShare(dist.highPct, dist.highCount) : "N/A"}`);
    rows.push(`# Sin índice %,${dist ? distShare(dist.noIndexPct, dist.noIndexCount) : "N/A"}`);
    rows.push(`# Visibilidad (candidatos) %,${formatPercentValue(losResult.coverage_pct)}`);
    rows.push(`# Completitud %,${formatPercentValue(losResult.completeness_pct)}`);
  }

  rows.push("");
  const v2Columns = losResult.quality_model === "geometric-v2";
  if (v2Columns) {
    rows.push("# Cell States (row,col,state,incidence,projection,shadowed)");
    rows.push("# incidence/projection: solo celdas VISIBLE con índice medido; vacío = no visible o sin índice; valores Float32 de precisión completa");
    rows.push("row,col,state,incidence,projection,shadowed");
  } else {
    rows.push("# Cell States (row,col,state,quality,shadowed)");
    rows.push("row,col,state,quality,shadowed");
  }

  const rowsCount = losResult.grid_rows;
  const colsCount = losResult.grid_cols;
  for (let row = 0; row < rowsCount; row++) {
    for (let col = 0; col < colsCount; col++) {
      const idx = row * colsCount + col;
      const state = losResult.cell_states?.[idx] ?? LOSCellState.UNKNOWN_RAY;
      const stateName = cellStateName(state);
      const shadowed = state === LOSCellState.SHADOW ? "1" : "0";
      if (v2Columns) {
        const incidence = state === LOSCellState.VISIBLE ? measuredIndex(losResult.flat_quality_grid?.[idx]) : "";
        const projection = state === LOSCellState.VISIBLE ? measuredIndex(losResult.flat_projection_grid?.[idx]) : "";
        rows.push(`${row},${col},${stateName},${incidence},${projection},${shadowed}`);
      } else {
        const qualityValue = losResult.quality_grid?.[row]?.[col] ?? losResult.flat_quality_grid?.[idx];
        const quality = (state === LOSCellState.VISIBLE || state === LOSCellState.SHADOW)
          && qualityValue !== undefined && Number.isFinite(qualityValue)
          ? qualityValue.toFixed(4)
          : "";
        rows.push(`${row},${col},${stateName},${quality},${shadowed}`);
      }
    }
  }

  return new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
}

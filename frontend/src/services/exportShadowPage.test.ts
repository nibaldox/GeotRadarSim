/**
 * Q3 · la sección «Zonas de sombra» del PDF técnico no deja su título ni su cabecera huérfanos: si no caben el título,
 * la cabecera y al menos tres filas (o todas, si son menos) antes del margen inferior, empieza en una página nueva.
 * La posición sale de los operadores de texto del PDF (página y `y` de cada `Tj`). Solo datos sintéticos.
 */
import { describe, expect, it } from "vitest";
import { generatePDFBlob } from "./exportEngine";
import { buildQualityExportContext } from "../utils/qualityReport";
import type { AnalysisSnapshot, LOSResponse } from "../types/api";

type Overrides = AnalysisSnapshot["radars"][number]["overrides"];
const NONE: Overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const NORMAL: Overrides = { rangeMin: 100, rangeMax: 2500, elMin: -30, elMax: 60, azCenter: 120, azWidth: 150 };
// Seis ajustes con decimales largos: la línea «Ajustes» ocupa dos renglones.
const LONG: Overrides = {
  rangeMin: 100.123456789, rangeMax: 2500.123456789, elMin: -30.123456789, elMax: 60.123456789,
  azCenter: 120.123456789, azWidth: 150.123456789,
};
const FIRST_ZONE_ID = 101;
const FIRST_CELL_COUNT = 5001;

const snapshot = (variants: readonly Overrides[]): AnalysisSnapshot => ({
  terrainKey: { terrain_id: "sample-pit-2-import-0", epoch: 1 }, analysisId: "los-job-1", sourceAnalysisIds: ["los-job-1"],
  generation: 1,
  radars: variants.map((overrides, index) => ({
    radarId: `radar-interno-${index + 1}`, radarModelId: "custom-radar-abc123", position: { x: 1, y: 2, z: 3 }, overrides,
  })),
});
const result = (zones: number): LOSResponse => ({
  shadow_grid: [[false, false, false], [true, false, false]], cell_states: new Uint8Array([5, 5, 5, 4, 0, 1]),
  grid_rows: 2, grid_cols: 3, resolution: 2, coverage_polygon: [], coverage_pct: 80, completeness_pct: 82.5,
  visible_area_m2: 12,
  shadow_zones: Array.from({ length: zones }, (_, i) => ({ zone_id: FIRST_ZONE_ID + i, cell_count: FIRST_CELL_COUNT + i })),
  quality_grid: [[0, 0.5, 0], [0, 0, 0]], flat_quality_grid: new Float32Array([0, 0.5, NaN, -1, -1, -1]),
  flat_projection_grid: new Float32Array([NaN, 0.8, 0.25, NaN, NaN, NaN]), quality_model: "geometric-v2",
});

interface Placed { text: string; size: string; page: number; y: number }

/** Cada operador `(...) Tj` con su página (orden de los flujos de contenido), tamaño de letra y `y` (pt desde abajo). */
async function placedText(blob: Blob): Promise<Placed[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  const streams = raw.split("stream\n").slice(1).map((part) => part.split("endstream")[0]!).filter((s) => s.includes("Tj"));
  const placed: Placed[] = [];
  streams.forEach((stream, page) => {
    for (const block of stream.split("BT").slice(1)) {
      const size = /\/F\d+ ([\d.]+) Tf/.exec(block)?.[1];
      const y = /([\d.]+) ([\d.]+) Td/.exec(block)?.[2];
      const text = /\((.*)\) Tj/s.exec(block)?.[1];
      if (size !== undefined && y !== undefined && text !== undefined) placed.push({ text, size, page, y: Number(y) });
    }
  });
  return placed;
}

interface ZoneSection { title: Placed; head: Placed; rows: Placed[]; pages: number }

function emptyZoneSection(placed: readonly Placed[]): { title: Placed; head: Placed; empty: Placed } {
  const title = placed.find((item) => item.text === "Zonas de sombra" && item.size === "12");
  const zoneHead = placed.find((item) => item.text === "Zona" && item.size === "9");
  const head = placed.find((item) => item.text === "Celdas" && item.size === "9");
  const empty = placed.find((item) => item.text === "Sin zonas" && item.size === "9");
  expect(title, "título de la sección").toBeDefined();
  expect(zoneHead, "cabecera «Zona»").toBeDefined();
  expect(head, "cabecera «Celdas»").toBeDefined();
  expect(empty, "fila con estado vacío").toBeDefined();
  return { title: title!, head: head!, empty: empty! };
}

function zoneSection(placed: readonly Placed[], zones: number): ZoneSection {
  // El título es el único «Zonas de sombra» de 12 pt; la fila del «Resumen» con ese nombre es de 10 pt.
  const title = placed.find((item) => item.text === "Zonas de sombra" && item.size === "12");
  const head = placed.find((item) => item.text === "Celdas" && item.size === "9");
  expect(title, "título de la sección").toBeDefined();
  expect(head, "cabecera «Celdas»").toBeDefined();
  const rows = Array.from({ length: zones }, (_, i) => {
    const row = placed.find((item) => item.text === String(FIRST_ZONE_ID + i) && item.size === "9");
    expect(row, `fila de la zona ${FIRST_ZONE_ID + i}`).toBeDefined();
    return row!;
  });
  return { title: title!, head: head!, rows, pages: Math.max(...placed.map((item) => item.page)) + 1 };
}

const CONFIGS: readonly (readonly [string, readonly Overrides[]])[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((count) => [
    [`${count} radares sin ajustes`, Array.from({ length: count }, () => NONE)],
    [`${count} radares con ajustes`, Array.from({ length: count }, () => NORMAL)],
    [`${count} radares con ajustes largos`, Array.from({ length: count }, () => LONG)],
  ] as const),
  ["seis con ajustes largos y uno sin ajustes (título al pie)", [LONG, LONG, LONG, LONG, LONG, LONG, NONE]],
  ["cinco con ajustes largos, uno con ajustes y uno sin ajustes (las tres filas no caben)",
    [LONG, LONG, LONG, LONG, LONG, NORMAL, NONE]],
];

describe("Q3 · «Zonas de sombra» no queda huérfana", () => {
  it("con cero zonas muestra el estado vacío junto a la cabecera en la página asignada", async () => {
    const variants = CONFIGS[CONFIGS.length - 1]![1];
    const placed = await placedText(generatePDFBlob(snapshot(variants), result(0), undefined, variants.map(() => "P")));
    const section = emptyZoneSection(placed);

    expect(section.head.page).toBe(section.title.page);
    expect(section.empty.page).toBe(section.title.page);
    expect(placed.filter((item) => item.text === "Sin zonas" && item.size === "9")).toHaveLength(1);
  });

  it("la tabla «Resumen» que termina cerca del pie lleva título, cabecera y filas a la página nueva", async () => {
    const variants = CONFIGS[CONFIGS.length - 1]![1];
    const placed = await placedText(generatePDFBlob(snapshot(variants), result(30), undefined, variants.map(() => "P")));
    const section = zoneSection(placed, 30);
    expect(section.head.page).toBe(section.title.page);
    expect(section.rows[0]!.page).toBe(section.title.page);
    expect(section.title.page).toBe(1);
    // Arriba de la página nueva: el título cerca del margen superior.
    expect(section.title.y).toBeGreaterThan(700);
  });

  it.each(CONFIGS)("%s · título, cabecera y las tres primeras filas comparten página", async (_name, variants) => {
    const names = variants.map(() => "P");
    const placed = await placedText(generatePDFBlob(snapshot(variants), result(30), undefined, names));
    const section = zoneSection(placed, 30);
    expect(section.head.page).toBe(section.title.page);
    for (const row of section.rows.slice(0, 3)) expect(row.page).toBe(section.title.page);
    expect(section.head.y).toBeLessThan(section.title.y);
  });

  it.each(CONFIGS)("%s · con una sola zona, título, cabecera y la fila comparten página", async (_name, variants) => {
    const names = variants.map(() => "P");
    const placed = await placedText(generatePDFBlob(snapshot(variants), result(1), undefined, names));
    const section = zoneSection(placed, 1);
    expect(section.head.page).toBe(section.title.page);
    expect(section.rows[0]!.page).toBe(section.title.page);
  });

  it("con espacio de sobra la sección sigue en la misma página que el «Resumen» (sin página en blanco)", async () => {
    const placed = await placedText(generatePDFBlob(snapshot([NONE]), result(3), undefined, ["P"]));
    const section = zoneSection(placed, 3);
    expect(section.title.page).toBe(0);
    expect(section.pages).toBe(1);
  });

  it("la tabla de zonas que no cabe en la página sigue con cabecera propia en la siguiente", async () => {
    const placed = await placedText(generatePDFBlob(snapshot([NONE]), result(60), undefined, ["P"]));
    const section = zoneSection(placed, 60);
    expect(section.title.page).toBe(0);
    expect(section.rows[section.rows.length - 1]!.page).toBeGreaterThan(0);
    expect(placed.filter((item) => item.text === "Celdas")).toHaveLength(section.pages);
  });
});

/** El contexto de calidad que manda la aplicación: añade la tabla «Cobertura útil y calidad» antes de «Resumen». */
function withQuality(variants: readonly Overrides[], zones: number): Blob {
  const snap = snapshot(variants);
  const losResult = result(zones);
  const context = buildQualityExportContext({
    snapshot: snap, losResult, metric: "INCIDENCE", policy: { mediumMin: 0.3, highMin: 0.7 },
    terrainGrid: [[0, 0, 0], [0, NaN, 0]],
    terrainMetadata: { terrain_id: snap.terrainKey.terrain_id, resolution: 2, grid_rows: 2, grid_cols: 3 },
    terrainKey: snap.terrainKey,
  });
  expect(context).not.toBeNull();
  return generatePDFBlob(snap, losResult, context!, variants.map(() => "P"));
}

interface SummarySection { title: Placed; head: Placed; rows: Placed[] }

/** «Resumen»: el título es el único «Resumen» de 12 pt; la cabecera y las filas son las que le siguen, de 10 pt. */
function summarySection(placed: readonly Placed[]): SummarySection {
  const titleIndex = placed.findIndex((item) => item.text === "Resumen" && item.size === "12");
  expect(titleIndex, "título «Resumen»").toBeGreaterThanOrEqual(0);
  const after = placed.slice(titleIndex);
  const head = after.find((item) => item.text === "Indicador" && item.size === "10");
  expect(head, "cabecera «Indicador»").toBeDefined();
  const labels = [
    "Visibilidad \\(candidatos\\)", "Completitud", "\u00C1rea visible", "Resoluci\u00F3n", "Zonas de sombra",
  ];
  const rows = labels.map((label) => {
    const row = after.find((item) => item.text === label && item.size === "10");
    expect(row, `fila «${label}»`).toBeDefined();
    return row!;
  });
  return { title: placed[titleIndex]!, head: head!, rows };
}

describe("Q7 · «Resumen» no queda huérfano", () => {
  it.each(CONFIGS)("%s · título, cabecera y las tres primeras filas comparten página", async (_name, variants) => {
    const placed = await placedText(withQuality(variants, 30));
    const section = summarySection(placed);
    expect(section.head.page).toBe(section.title.page);
    for (const row of section.rows.slice(0, 3)) expect(row.page).toBe(section.title.page);
    expect(section.head.y).toBeLessThan(section.title.y);
  });

  it.each([
    ["dos sin ajustes y dos con ajustes largos (el caso de la re-QA)", [NONE, NONE, LONG, LONG]],
    ["los mismos y un quinto sin ajustes", [NONE, NONE, LONG, LONG, NONE]],
  ] as const)("%s: «Resumen» completo va a la página nueva, arriba", async (_name, variants) => {
    const placed = await placedText(withQuality(variants, 30));
    const section = summarySection(placed);
    expect(section.title.page).toBe(1);
    expect(section.head.page).toBe(1);
    expect(section.rows[0]!.page).toBe(1);
    // Arriba de la página nueva, a la altura del título del documento.
    expect(section.title.y).toBeGreaterThan(700);
  });

  it("ninguna combinación de hasta cinco radares (sin, con, largos) deja el título o la cabecera solos", async () => {
    const kinds: readonly (readonly [string, Overrides])[] = [["sin", NONE], ["con", NORMAL], ["largos", LONG]];
    const combos = (count: number): (readonly (readonly [string, Overrides])[])[] =>
      count === 0 ? [[]] : combos(count - 1).flatMap((rest) => kinds.map((kind) => [...rest, kind] as const));
    const orphans: string[] = [];
    for (const count of [1, 2, 3, 4, 5]) {
      for (const combo of combos(count)) {
        const variants = combo.map(([, overrides]) => overrides);
        const placed = await placedText(withQuality(variants, 30));
        const section = summarySection(placed);
        const together = section.head.page === section.title.page && section.rows[0]!.page === section.title.page;
        if (!together) orphans.push(combo.map(([name]) => name).join(" + "));
      }
    }
    expect(orphans).toEqual([]);
  });

  it("mantiene «Resumen» en la primera página y lleva la fila vacía a una página completa", async () => {
    const placed = await placedText(withQuality([NONE], 0));
    const section = summarySection(placed);
    const zones = emptyZoneSection(placed);
    expect(section.title.page).toBe(0);
    expect(zones.title.page).toBeGreaterThan(section.title.page);
    expect(zones.head.page).toBe(zones.title.page);
    expect(zones.empty.page).toBe(zones.title.page);
  });
});

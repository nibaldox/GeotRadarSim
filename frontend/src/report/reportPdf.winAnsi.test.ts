/**
 * Q1 · el informe para reunión escribe todo texto variable en WinAnsi (la tipografía estándar de jsPDF): un nombre de
 * perfil con CJK, emoji, «≥» o «→» no deja operadores de texto fuera de WinAnsi, igual que el PDF técnico y el del plan.
 * El control ASCII conserva los bytes de antes. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportFixture1, reportFixture3 } from "./fixtures";
import { generateManagementReportPdf } from "./reportPdf";
import type { ReportModel, ReportRaster } from "./types";

const NAME = "Radar 测试 📡 ≥ → pared";
const NAME_ASCII = "Radar ?? ? >= -> pared";
// SHA-256 del PDF (sin fecha de creación ni identificador) de reportFixture3 con datos ASCII, medido antes de Q1.
const CONTROL_SHA256 = "c8a1852583d5226c2f9d9c3eba414f28d369554085fbf0aa6fe5b929a94875fe";

const raster = (): ReportRaster => ({
  width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 65, py: 2 - y / 72.5 }), metersPerPx: 65,
  legend: [{ label: "Calidad baja", color: "#ff0000" }],
});

const latin1 = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = "";
  for (let start = 0; start < bytes.length; start += 32768) {
    raw += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return raw;
};

/** Operandos crudos (bytes como Latin-1, con escapes resueltos) de cada operador de texto `(...) Tj`. */
function textOperands(raw: string): string[] {
  const found: string[] = [];
  const pattern = /\(((?:\\.|[^\\()])*)\) Tj/gs;
  for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
    const fromOctal = (_all: string, octal: string): string => String.fromCharCode(parseInt(octal, 8));
    const octals = match[1]!.replace(/\\([0-7]{1,3})/g, fromOctal);
    found.push(octals.replace(/\\(.)/gs, "$1"));
  }
  return found;
}
// Bytes sin glifo en WinAnsi: controles, DEL y los cinco huecos de CP1252.
const outsideWinAnsi = (text: string): boolean => /[\x00-\x1f\x7f\x81\x8d\x8f\x90\x9d]/.test(text);
// Texto en cadena hexadecimal (UTF-16 de jsPDF para lo que no cabe en WinAnsi): `<feff…> Tj`.
const hexOperators = (raw: string): string[] => raw.match(/<[0-9a-fA-F]{4,}> Tj/g) ?? [];

const withProfileName = (model: ReportModel, name: string): ReportModel => ({
  ...model,
  radars: model.radars.map((radar) => ({ ...radar, modelName: name })),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Q1 · informe para reunión en WinAnsi", () => {
  it("un nombre de perfil con CJK, emoji, «≥» y «→» no deja operadores fuera de WinAnsi", async () => {
    const model = withProfileName(reportFixture1(), NAME);
    const raw = await latin1(generateManagementReportPdf(model, { render: raster }));
    const operands = textOperands(raw);
    expect(operands.length).toBeGreaterThan(20);
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(hexOperators(raw)).toEqual([]);
    expect(operands).toContain(NAME_ASCII);
    expect(operands.filter((text) => text === NAME_ASCII)).toHaveLength(2);
  });

  it("también la tabla «Radares y cobertura» de varios radares y la unión", async () => {
    const model = withProfileName(reportFixture3(), NAME);
    const raw = await latin1(generateManagementReportPdf(model, { render: raster }));
    const operands = textOperands(raw);
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(hexOperators(raw)).toEqual([]);
    expect(operands.filter((text) => text === NAME_ASCII)).toHaveLength(6);
  });

  it("el título, la etiqueta del radar y el modelo de calidad también pasan por WinAnsi", async () => {
    const base = reportFixture3();
    const radars = base.radars.map((radar, index) => ({ ...radar, label: `Radar ${index + 1} ≥ 测试` }));
    const model: ReportModel = { ...base, title: "Informe → 测试 📡", qualityModel: "modelo ≥ 测试", radars };
    const raw = await latin1(generateManagementReportPdf(model, { render: raster }));
    const operands = textOperands(raw);
    expect(operands.filter(outsideWinAnsi)).toEqual([]);
    expect(hexOperators(raw)).toEqual([]);
    expect(operands).toContain("Informe -> ?? ?");
    expect(operands).toContain("Radar 1 >= ??");
    expect(operands.some((text) => text.includes("Modelo: modelo >= ??"))).toBe(true);
  });

  it("el ancho de la etiqueta del radar en el mapa se mide con el texto que se dibuja", async () => {
    const withLabel = (label: string): ReportModel => {
      const model = reportFixture1();
      return { ...model, radars: model.radars.map((radar) => ({ ...radar, label })) };
    };
    const drawn = await latin1(generateManagementReportPdf(withLabel(NAME), { render: raster }));
    const equivalent = await latin1(generateManagementReportPdf(withLabel(NAME_ASCII), { render: raster }));
    const strip = (raw: string): string => raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");
    expect(strip(drawn)).toBe(strip(equivalent));
  });

  it("los párrafos del anexo se parten con el ancho del texto que se dibuja", async () => {
    const withModel = (qualityModel: string): ReportModel => ({ ...reportFixture1(), qualityModel });
    const drawn = await latin1(generateManagementReportPdf(withModel("≥".repeat(120)), { render: raster }));
    const equivalent = await latin1(generateManagementReportPdf(withModel(">=".repeat(120)), { render: raster }));
    const strip = (raw: string): string => raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");
    expect(strip(drawn)).toBe(strip(equivalent));
  });

  it("el control ASCII conserva los bytes de antes (sin fecha de creación ni identificador)", async () => {
    // Mediodía UTC: el mismo día civil en cualquier zona horaria.
    const model: ReportModel = { ...reportFixture3(), createdAtIso: "2026-01-01T12:00:00.000Z" };
    const raw = await latin1(generateManagementReportPdf(model, { render: raster }));
    const stripped = raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");
    const bytes = Uint8Array.from(stripped, (char) => char.charCodeAt(0));
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
    const hex = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe(CONTROL_SHA256);
  });
});

/**
 * Q1 · control ASCII del informe para reunión, sin valor fijo: con texto que ya está en WinAnsi, el PDF con
 * `winAnsiText` real y el PDF con `winAnsiText` sustituido por la identidad tienen los mismos bytes (sin
 * `/CreationDate` ni `/ID`). No depende de la versión de jsPDF ni de la zona horaria. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({ identity: false }));
vi.mock("./winAnsi", async (importOriginal) => {
  const original = await importOriginal<typeof import("./winAnsi")>();
  return { ...original, winAnsiText: (text: string): string => (control.identity ? text : original.winAnsiText(text)) };
});

import { reportFixture1, reportFixture3 } from "./fixtures";
import { generateManagementReportPdf } from "./reportPdf";
import type { ReportModel, ReportRaster } from "./types";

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
const strip = (raw: string): string => raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");

async function pdfWith(model: ReportModel, identity: boolean): Promise<string> {
  control.identity = identity;
  return strip(await latin1(generateManagementReportPdf(model, { render: raster })));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
});
afterEach(() => {
  control.identity = false;
  vi.useRealTimers();
});

describe("Q1 · control ASCII del informe para reunión", () => {
  it.each([["un radar", reportFixture1], ["tres radares con unión", reportFixture3]])(
    "%s: con winAnsiText real o con la identidad, los bytes son los mismos",
    async (_name, fixture) => {
      const normal = await pdfWith(fixture(), false);
      const identity = await pdfWith(fixture(), true);
      expect(normal.length).toBeGreaterThan(10000);
      expect(normal).toBe(identity);
    },
  );

  it("el control detecta una winAnsiText que cambia texto: la identidad no es igual a un texto distinto", async () => {
    const model = reportFixture1();
    const changed: ReportModel = { ...model, title: "Informe ≥ 测试" };
    const normal = await pdfWith(changed, false);
    const identity = await pdfWith(changed, true);
    expect(normal).not.toBe(identity);
  });
});

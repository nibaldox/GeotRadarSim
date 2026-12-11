/**
 * Q6 · informe para reunión: ninguna cadena variable pasa el margen derecho (W − M = 285 mm). Un doc espía registra
 * cada `doc.text` con su tamaño, su estilo y su ancho medido con `getTextWidth`. Con texto corto y ASCII el PDF no
 * cambia: los bytes con el ajuste real y con un `fitText` que devuelve el texto tal cual son los mismos. Solo datos
 * sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({ bypass: false, drawn: [] as Drawn[] }));
interface Drawn { text: string; x: number; width: number; size: number; style: string; align: string }

vi.mock("./pdfFit", async (importOriginal) => {
  const original = await importOriginal<typeof import("./pdfFit")>();
  return {
    ...original,
    fitText: (...args: Parameters<typeof original.fitText>): ReturnType<typeof original.fitText> =>
      control.bypass ? { size: args[2], text: args[1] } : original.fitText(...args),
  };
});
vi.mock("jspdf", async (importOriginal) => {
  const original = await importOriginal<typeof import("jspdf")>();
  class SpyDoc extends original.jsPDF {
    constructor(...args: ConstructorParameters<typeof original.jsPDF>) {
      super(...args);
      const draw = this.text.bind(this) as (...a: unknown[]) => unknown;
      const self = this as unknown as import("jspdf").jsPDF;
      (this as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]): unknown => {
        const [value, x, , options] = a as [string | string[], number, number, { align?: string } | undefined];
        const lines = Array.isArray(value) ? value : [value];
        const width = Math.max(...lines.map((line) => self.getTextWidth(line)));
        const font = self.getFont();
        control.drawn.push({
          text: lines.join("\n"), x, width, size: self.getFontSize(), style: font.fontStyle,
          align: options?.align ?? "left",
        });
        return draw(...a);
      };
    }
  }
  return { ...original, jsPDF: SpyDoc, default: SpyDoc };
});

import { reportFixture1, reportFixture3 } from "./fixtures";
import { generateManagementReportPdf } from "./reportPdf";
import type { ReportModel, ReportRaster } from "./types";

const RIGHT_EDGE_MM = 285;
const raster = (): ReportRaster => ({
  width: 4, height: 3, rgba: new Uint8ClampedArray(48).fill(190),
  worldToPx: (x, y) => ({ px: x / 65, py: 2 - y / 72.5 }), metersPerPx: 65,
  legend: [{ label: "Calidad baja", color: "#ff0000" }],
});
const LONG_TITLE = "Informe de cobertura de radares para la reunión mensual de geotecnia, diciembre";
const WIDE_NAME = "W".repeat(40);

// jsPDF mide `getTextWidth` en las unidades del documento (mm); la tabla de `autoTable` usa la misma `text`.
const rightEdge = (item: Drawn): number => {
  if (item.align === "right") return item.x;
  if (item.align === "center") return item.x + item.width / 2;
  return item.x + item.width;
};
const overflowing = (): string[] =>
  control.drawn
    .filter((item) => rightEdge(item) > RIGHT_EDGE_MM + 0.01)
    .map((item) => `${item.text.slice(0, 40)} → ${rightEdge(item).toFixed(1)}`);

async function pdfFor(model: ReportModel): Promise<Blob> {
  control.drawn.length = 0;
  return generateManagementReportPdf(model, { render: raster });
}
const withModel = (model: ReportModel, name: string): ReportModel => ({
  ...model, radars: model.radars.map((radar) => ({ ...radar, modelName: name })),
});

beforeEach(() => {
  control.bypass = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
});
afterEach(() => {
  control.bypass = false;
  vi.useRealTimers();
});

describe("Q6 · el informe para reunión mantiene el texto variable dentro del margen derecho", () => {
  it("con textos cortos el espía mide bien: la fixture de un radar no pasa el margen (línea base)", async () => {
    await pdfFor(reportFixture1());
    expect(control.drawn.length).toBeGreaterThan(40);
    expect(overflowing()).toEqual([]);
  });

  it("un título de 79 caracteres no pasa el margen y baja de tamaño sin recortarse", async () => {
    await pdfFor({ ...reportFixture1(), title: LONG_TITLE });
    expect(LONG_TITLE).toHaveLength(79);
    expect(overflowing()).toEqual([]);
    const title = control.drawn.find((item) => item.text.startsWith("Informe de cobertura de radares para"))!;
    expect(title.size).toBeLessThan(22);
    expect(title.size).toBeGreaterThanOrEqual(14);
    expect(title.text).toBe(LONG_TITLE);
  });

  it("un título que ni a 14 pt cabe se recorta con «…» dentro del ancho W − 2·M", async () => {
    await pdfFor({ ...reportFixture1(), title: "W".repeat(79) });
    expect(overflowing()).toEqual([]);
    const title = control.drawn.find((item) => item.text.startsWith("WWW"))!;
    expect(title.size).toBe(14);
    expect(title.text.endsWith("…")).toBe(true);
    expect(title.x + title.width).toBeLessThanOrEqual(285 + 0.01);
  });

  it("un perfil de 40 «W» no pasa el margen en la línea «Modelo» de la página del radar", async () => {
    await pdfFor(withModel(reportFixture1(), WIDE_NAME));
    expect(overflowing()).toEqual([]);
    const value = control.drawn.find((item) => item.x === 200 && item.text.startsWith("WWW"))!;
    expect(value.size).toBeGreaterThanOrEqual(8);
    expect(value.size).toBeLessThan(10);
    expect(value.text.endsWith("…")).toBe(true);
    expect(value.x + value.width).toBeLessThanOrEqual(285 + 0.01);
  });

  it("tres radares con perfiles de 40 «W» y un título largo: ninguna cadena pasa el margen", async () => {
    await pdfFor({ ...withModel(reportFixture3(), WIDE_NAME), title: LONG_TITLE });
    expect(overflowing()).toEqual([]);
  });

  it("un nombre de perfil que cabe se dibuja entero y a 10 pt", async () => {
    await pdfFor(withModel(reportFixture1(), "Modelo corto"));
    const value = control.drawn.find((item) => item.x === 200 && item.text === "Modelo corto")!;
    expect(value.size).toBe(10);
  });
});

describe("Q6 · control ASCII: con texto corto el PDF no cambia", () => {
  const latin1 = async (blob: Blob): Promise<string> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let raw = "";
    for (let start = 0; start < bytes.length; start += 32768) {
      raw += String.fromCharCode(...bytes.subarray(start, start + 32768));
    }
    return raw.replace(/\/CreationDate \([^)]*\)/, "").replace(/\/ID \[[^\]]*\]/, "");
  };
  const showStrings = (raw: string): string[] =>
    [...raw.matchAll(/(\/F\d+ [\d.]+ Tf)|\(((?:[^()\\]|\\.)*)\) Tj|([\d.]+ [\d.]+ Td)/g)].map((m) => m[0]);

  it.each([["un radar", reportFixture1], ["tres radares con unión", reportFixture3]])(
    "%s: con `fitText` real o sin ajuste, los bytes y las cadenas «Tj» son los mismos",
    async (_name, fixture) => {
      control.bypass = false;
      const fitted = await latin1(await pdfFor(fixture()));
      control.bypass = true;
      const plain = await latin1(await pdfFor(fixture()));
      expect(showStrings(fitted).length).toBeGreaterThan(100);
      expect(showStrings(fitted)).toEqual(showStrings(plain));
      expect(fitted).toBe(plain);
    },
  );

  it("el control detecta un ajuste que sí cambia el PDF: con un título largo la identidad es otra", async () => {
    const model = { ...reportFixture1(), title: LONG_TITLE };
    control.bypass = false;
    const fitted = await latin1(await pdfFor(model));
    control.bypass = true;
    const plain = await latin1(await pdfFor(model));
    expect(fitted).not.toBe(plain);
  });
});


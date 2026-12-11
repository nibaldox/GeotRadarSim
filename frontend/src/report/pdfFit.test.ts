/**
 * `fitText` en su módulo propio (escrito después del traslado, sobre el comportamiento que ya fijaban los tests del PDF
 * del plan): tamaño máximo que entra, mínimo, recorte con «…» sobre el texto en WinAnsi y dependencias del módulo.
 */
import { jsPDF } from "jspdf";
import { describe, expect, it } from "vitest";
import { fitText } from "./pdfFit";
import { winAnsiText } from "./winAnsi";

const doc = (): jsPDF => new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
const measure = (d: jsPDF, text: string, size: number, style: "normal" | "bold" = "normal"): number => {
  d.setFont("helvetica", style);
  d.setFontSize(size);
  return d.getTextWidth(winAnsiText(text));
};

describe("fitText", () => {
  it("un texto que cabe se devuelve igual y con el tamaño pedido", () => {
    expect(fitText(doc(), "Modelo corto", 10, 85, "bold", 8)).toEqual({ size: 10, text: "Modelo corto" });
  });

  it("baja de a un punto hasta el mayor tamaño que entra, sin pasar del mínimo", () => {
    const d = doc();
    const text = "Informe de cobertura de radares para la reunión mensual de geotecnia, diciembre";
    const fit = fitText(d, text, 22, 273, "bold", 14);
    expect(fit.text).toBe(text);
    expect(fit.size).toBeLessThan(22);
    expect(fit.size).toBeGreaterThanOrEqual(14);
    expect(measure(d, text, fit.size, "bold")).toBeLessThanOrEqual(273);
    expect(measure(d, text, fit.size + 1, "bold")).toBeGreaterThan(273);
  });

  it("si ni al mínimo entra, recorta con «…» y el resultado cabe; el carácter siguiente ya no cabría", () => {
    const d = doc();
    const fit = fitText(d, "W".repeat(40), 10, 85, "bold", 8);
    expect(fit.size).toBe(8);
    expect(fit.text.endsWith("…")).toBe(true);
    expect(measure(d, fit.text, 8, "bold")).toBeLessThanOrEqual(85);
    expect(measure(d, `${fit.text.slice(0, -1)}W…`, 8, "bold")).toBeGreaterThan(85);
  });

  it("mide el texto ya pasado por winAnsiText: «≥» ocupa lo que «>=»", () => {
    const d = doc();
    const text = "≥".repeat(30);
    const width = measure(d, text, 10);
    expect(width).toBeGreaterThan(measure(d, "W".repeat(30), 10) / 2);
    expect(fitText(d, text, 10, width, "normal", 10).text).toBe(text);
    const clipped = fitText(d, text, 10, width - 1, "normal", 10).text;
    expect(clipped.endsWith("…")).toBe(true);
    expect(measure(d, clipped, 10)).toBeLessThanOrEqual(width - 1);
  });

  it("corta por puntos de código: un emoji no queda partido por la mitad", () => {
    const fit = fitText(doc(), "📡".repeat(40), 10, 20, "normal", 10);
    expect(fit.text).toMatch(/^(?:📡)*…$/u);
    expect([...fit.text].length).toBeGreaterThan(1);
  });

  it("usa la función de ancho que se le pasa", () => {
    const calls: number[] = [];
    const width = (_doc: jsPDF, s: string, size: number): number => {
      calls.push(size);
      return s.length * size;
    };
    expect(fitText(doc(), "abcdefghij", 10, 60, "normal", 6, width)).toEqual({ size: 6, text: "abcdefghij" });
    expect(calls[0]).toBe(10);
  });

  it("el módulo solo importa tipos de jsPDF y ./winAnsi", async () => {
    const { readFileSync } = await import("node:" + "fs");
    const source: string = readFileSync("src/report/pdfFit.ts", "utf8");
    const imports = source.split("\n").filter((line: string) => line.startsWith("import "));
    expect(imports).toEqual(['import type { jsPDF } from "jspdf";', 'import { winAnsiText } from "./winAnsi";']);
  });
});

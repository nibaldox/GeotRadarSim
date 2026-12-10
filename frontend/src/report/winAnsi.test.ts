/**
 * R1 · `winAnsiText` vive en un módulo puro (`report/winAnsi.ts`, sin imports) y `report/planPdf.ts` lo reexporta:
 * quien ya lo importaba de `planPdf` no cambia. Solo datos sintéticos.
 */
import { describe, expect, it } from "vitest";
import { winAnsiText } from "./winAnsi";
import { winAnsiText as fromPlanPdf } from "./planPdf";

describe("R1 · winAnsiText (módulo puro)", () => {
  it("planPdf reexporta la misma función", () => {
    expect(fromPlanPdf).toBe(winAnsiText);
  });

  it("el ASCII y lo que WinAnsi ya tiene pasan intactos", () => {
    const text = "Perfil A · Posición: X=1.0 — «Año» 12 m² 45° ×€";
    expect(winAnsiText(text)).toBe(text);
  });

  it("los símbolos con equivalente ASCII usan la tabla", () => {
    expect(winAnsiText("a ≥ b → c ≤ d ← e ≠ f \u2212 g")).toBe("a >= b -> c <= d <- e != f - g");
  });

  it("CJK y emoji pasan a un solo «?» por punto de código", () => {
    expect(winAnsiText("测试")).toBe("??");
    expect(winAnsiText("📡")).toBe("?");
    expect(winAnsiText("Radar 测试 📡 ≥ → pared")).toBe("Radar ?? ? >= -> pared");
  });

  it("los espacios especiales (U+202F, U+2009) pasan a un espacio normal", () => {
    expect(winAnsiText("6:08:05\u202Fp.\u00A0m.")).toBe("6:08:05 p.\u00A0m.");
    expect(winAnsiText("a\u2009b")).toBe("a b");
  });

  it("quita diacríticos solo si el resultado cabe en WinAnsi y conserva el salto de línea", () => {
    expect(winAnsiText("Ā\nb")).toBe("A\nb");
  });
});

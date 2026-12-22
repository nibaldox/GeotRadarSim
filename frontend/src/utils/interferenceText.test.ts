/**
 * Textos y formatos compartidos del riesgo de interferencia (E4, E7): un test por fila de «Textos exactos» que
 * corresponde a este módulo, con el texto completo esperado.
 */
import { describe, expect, it } from "vitest";
import type { RadarBand } from "../types/api";
import type { InterferenceLevel, InterferencePair, InterferenceReason, InterferenceWhich } from "./interference";
import {
  formatInterferenceDistance,
  formatSharedHectares,
  interferenceLevelCsv,
  interferenceLevelLabel,
  interferenceReasonText,
  interferenceScopeText,
} from "./interferenceText";

interface PairOptions {
  readonly level: InterferenceLevel;
  readonly reason: InterferenceReason;
  readonly bandA?: RadarBand | null;
  readonly bandB?: RadarBand | null;
  readonly distanceM?: number | null;
}

function makePair(options: PairOptions): InterferencePair {
  return {
    a: 0,
    b: 1,
    level: options.level,
    reason: options.reason,
    distanceM: options.distanceM === undefined ? 804.2 : options.distanceM,
    bandA: options.bandA === undefined ? "X" : options.bandA,
    bandB: options.bandB === undefined ? "X" : options.bandB,
  };
}

function geometry(
  lineOfSight: boolean,
  aPointsAtB: boolean,
  bPointsAtA: boolean,
  sharedAreaM2: number | null,
): InterferenceReason {
  const sharedCells = sharedAreaM2 === null ? null : sharedAreaM2 / 4;
  return { kind: "geometria", lineOfSight, aPointsAtB, bPointsAtA, sharedCells, sharedAreaM2 };
}

const reasonText = (pair: InterferencePair, decimal: "." | "," = "."): string =>
  interferenceReasonText(pair, "Radar 3", "Radar 1", decimal);

describe("niveles", () => {
  const rows: ReadonlyArray<readonly [InterferenceLevel, string, string]> = [
    ["alto", "Riesgo alto", "alto"],
    ["medio", "Riesgo medio", "medio"],
    ["bajo", "Riesgo bajo", "bajo"],
    ["sin-riesgo", "Sin riesgo identificado", "sin riesgo identificado"],
    ["sin-datos", "Sin datos", "sin datos"],
  ];
  for (const [level, label, csv] of rows) {
    it(`nivel ${level}: «${label}» y CSV «${csv}»`, () => {
      expect(interferenceLevelLabel(level)).toBe(label);
      expect(interferenceLevelCsv(level)).toBe(csv);
    });
  }

  it("un nivel desconocido en tiempo de ejecución da Sin datos", () => {
    const unknown = "inventado" as unknown as InterferenceLevel;
    expect(interferenceLevelLabel(unknown)).toBe("Sin datos");
    expect(interferenceLevelCsv(unknown)).toBe("sin datos");
    const inherited = "toString" as unknown as InterferenceLevel;
    expect(interferenceLevelLabel(inherited)).toBe("Sin datos");
    expect(interferenceLevelCsv(inherited)).toBe("sin datos");
  });
});

describe("motivo alto", () => {
  it("Misma banda ({b}); se ven entre sí y cada uno está en el sector del otro", () => {
    const pair = makePair({ level: "alto", reason: geometry(true, true, true, 143000) });
    expect(reasonText(pair)).toBe("Misma banda (X); se ven entre sí y cada uno está en el sector del otro");
  });

  it("nombra la banda del par: Ku y otra", () => {
    for (const band of ["Ku", "otra"] as const) {
      const pair = makePair({ level: "alto", reason: geometry(true, true, true, null), bandA: band, bandB: band });
      expect(reasonText(pair)).toBe(`Misma banda (${band}); se ven entre sí y cada uno está en el sector del otro`);
    }
  });
});

describe("motivo medio: nombra primero al radar que apunta", () => {
  it("apunta A: «solo {A} apunta a {B}»", () => {
    const pair = makePair({ level: "medio", reason: geometry(true, true, false, null) });
    expect(reasonText(pair)).toBe("Misma banda (X); se ven entre sí y solo Radar 3 apunta a Radar 1");
  });

  it("apunta B: «solo {B} apunta a {A}»", () => {
    const pair = makePair({ level: "medio", reason: geometry(true, false, true, null) });
    expect(reasonText(pair)).toBe("Misma banda (X); se ven entre sí y solo Radar 1 apunta a Radar 3");
  });

  it("usa las etiquetas del historial tal cual", () => {
    const pair = makePair({ level: "medio", reason: geometry(true, false, true, null), bandA: "Ku", bandB: "Ku" });
    const text = interferenceReasonText(pair, "R 2", "R 5", ".");
    expect(text).toBe("Misma banda (Ku); se ven entre sí y solo R 5 apunta a R 2");
  });
});

describe("motivo bajo", () => {
  it("D7: se ven y ninguno apunta al otro", () => {
    const pair = makePair({ level: "bajo", reason: geometry(true, false, false, 4000), bandA: "Ku", bandB: "Ku" });
    expect(reasonText(pair)).toBe("Misma banda (Ku); se ven entre sí, pero ninguno apunta al otro");
  });

  it("D6: terreno entre las antenas y hectáreas con punto (UI y CSV)", () => {
    const pair = makePair({ level: "bajo", reason: geometry(false, false, false, 143000) });
    expect(reasonText(pair, ".")).toBe(
      "Misma banda (X); hay terreno entre las antenas; comparten 14.30 ha de pared visible",
    );
  });

  it("D6: hectáreas con coma (PDF)", () => {
    const pair = makePair({ level: "bajo", reason: geometry(false, true, true, 143000) });
    expect(reasonText(pair, ",")).toBe(
      "Misma banda (X); hay terreno entre las antenas; comparten 14,30 ha de pared visible",
    );
  });

  it("D6 con una celda de 4 m² (E8): menos de 0.01 ha, nunca 0.00 ha", () => {
    const pair = makePair({ level: "bajo", reason: geometry(false, false, false, 4) });
    expect(reasonText(pair, ".")).toBe(
      "Misma banda (X); hay terreno entre las antenas; comparten menos de 0.01 ha de pared visible",
    );
    expect(reasonText(pair, ",")).toBe(
      "Misma banda (X); hay terreno entre las antenas; comparten menos de 0,01 ha de pared visible",
    );
  });

  it("D6 sin área (null o no finita): Sin datos en lugar de las hectáreas", () => {
    for (const area of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const reason = { ...geometry(false, false, false, null), sharedAreaM2: area } as InterferenceReason;
      const pair = makePair({ level: "bajo", reason });
      expect(reasonText(pair)).toBe(
        "Misma banda (X); hay terreno entre las antenas; comparten Sin datos de pared visible",
      );
    }
  });
});

describe("motivo sin riesgo", () => {
  it("geometría: hay terreno y no ven pared en común", () => {
    const pair = makePair({ level: "sin-riesgo", reason: geometry(false, true, true, 0) });
    expect(reasonText(pair)).toBe("Misma banda (X); hay terreno entre las antenas y no ven pared en común");
  });

  it("banda: Bandas distintas ({bA} y {bB})", () => {
    const reason: InterferenceReason = { kind: "bandas-distintas", bandA: "X", bandB: "Ku" };
    const pair = makePair({ level: "sin-riesgo", reason, bandA: "X", bandB: "Ku" });
    expect(reasonText(pair)).toBe("Bandas distintas (X y Ku)");
  });

  it("banda: «otra» frente a X", () => {
    const reason: InterferenceReason = { kind: "bandas-distintas", bandA: "otra", bandB: "X" };
    expect(reasonText(makePair({ level: "sin-riesgo", reason }))).toBe("Bandas distintas (otra y X)");
  });
});

describe("motivos sin datos", () => {
  const noData = (reason: InterferenceReason): InterferencePair => makePair({ level: "sin-datos", reason });

  it("banda sin especificar: nombra al radar afectado", () => {
    const text = (which: InterferenceWhich): string =>
      reasonText(noData({ kind: "banda-sin-especificar", which }));
    expect(text("a")).toBe("La banda de Radar 3 no está especificada");
    expect(text("b")).toBe("La banda de Radar 1 no está especificada");
    expect(text("ambos")).toBe("Ninguno de los dos perfiles tiene banda especificada");
  });

  it("banda «otra» en los dos", () => {
    expect(reasonText(noData({ kind: "banda-otra" }))).toBe(
      "Los dos perfiles tienen banda «otra»: no se sabe si coinciden",
    );
  });

  it("legado: sin parámetros del haz", () => {
    expect(reasonText(noData({ kind: "sin-parametros" }))).toBe(
      "Análisis anterior a esta versión: vuelve a calcularlo",
    );
  });

  it("fuera del terreno o sobre un hueco", () => {
    const text = (which: InterferenceWhich): string => reasonText(noData({ kind: "fuera-del-terreno", which }));
    expect(text("a")).toBe("Radar 3 está fuera del terreno o sobre un hueco");
    expect(text("b")).toBe("Radar 1 está fuera del terreno o sobre un hueco");
    expect(text("ambos")).toBe("Radar 3 y Radar 1 están fuera del terreno o sobre un hueco");
  });

  it("cota bajo el terreno", () => {
    const text = (which: InterferenceWhich): string => reasonText(noData({ kind: "bajo-el-terreno", which }));
    expect(text("a")).toBe("La cota de Radar 3 queda bajo el terreno");
    expect(text("b")).toBe("La cota de Radar 1 queda bajo el terreno");
    expect(text("ambos")).toBe("La cota de Radar 3 y la de Radar 1 quedan bajo el terreno");
  });

  it("huecos entre las antenas", () => {
    expect(reasonText(noData({ kind: "huecos" }))).toBe("La línea entre las antenas cruza huecos del terreno");
  });

  it("falta el LOS de uno de los radares", () => {
    expect(reasonText(noData({ kind: "sin-resultado" }))).toBe(
      "Falta el cálculo de cobertura de uno de los radares",
    );
  });

  it("un motivo desconocido en tiempo de ejecución da Sin datos", () => {
    const unknown = { kind: "inventado" } as unknown as InterferenceReason;
    expect(reasonText(noData(unknown))).toBe("Sin datos");
  });
});

describe("valores nulos o no finitos", () => {
  it("una banda nula en un motivo de misma banda da Sin datos", () => {
    const pair = makePair({ level: "alto", reason: geometry(true, true, true, null), bandA: null, bandB: null });
    expect(reasonText(pair)).toBe("Misma banda (Sin datos); se ven entre sí y cada uno está en el sector del otro");
  });

  it("formatInterferenceDistance redondea a metros enteros", () => {
    expect(formatInterferenceDistance(804.2)).toBe("804 m");
    expect(formatInterferenceDistance(804.5)).toBe("805 m");
    expect(formatInterferenceDistance(0)).toBe("0 m");
    expect(formatInterferenceDistance(-0.2)).toBe("0 m");
    expect(formatInterferenceDistance(12345.6)).toBe("12346 m");
  });

  it("formatInterferenceDistance: nulo o no finito da Sin datos", () => {
    for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatInterferenceDistance(value)).toBe("Sin datos");
    }
  });

  it("formatSharedHectares: nulo o no finito da Sin datos con cualquier separador", () => {
    for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatSharedHectares(value, ".")).toBe("Sin datos");
      expect(formatSharedHectares(value, ",")).toBe("Sin datos");
    }
  });

  it("ningún texto contiene NaN ni Infinity", () => {
    const reason = { ...geometry(false, false, false, null), sharedAreaM2: Number.NaN } as InterferenceReason;
    const pair = makePair({ level: "bajo", reason, distanceM: Number.POSITIVE_INFINITY });
    const texts = [reasonText(pair), formatInterferenceDistance(pair.distanceM), formatSharedHectares(Number.NaN, ",")];
    for (const text of texts) expect(text).not.toMatch(/NaN|Infinity/);
  });
});

describe("formatSharedHectares (E4: separador explícito, un solo redondeo)", () => {
  const rows: ReadonlyArray<readonly [number, string, string]> = [
    [143000, "14.30 ha", "14,30 ha"],
    [31500, "3.15 ha", "3,15 ha"],
    [0, "0.00 ha", "0,00 ha"],
    [4, "menos de 0.01 ha", "menos de 0,01 ha"],
    [49, "menos de 0.01 ha", "menos de 0,01 ha"],
    [49.999, "menos de 0.01 ha", "menos de 0,01 ha"],
    [50, "0.01 ha", "0,01 ha"],
    [60, "0.01 ha", "0,01 ha"],
    [406000, "40.60 ha", "40,60 ha"],
    [1_000_000_000, "100000.00 ha", "100000,00 ha"],
  ];
  for (const [area, dot, comma] of rows) {
    it(`${area} m² → «${dot}» / «${comma}»`, () => {
      expect(formatSharedHectares(area, ".")).toBe(dot);
      expect(formatSharedHectares(area, ",")).toBe(comma);
    });
  }

  it("E8: solo el área exactamente 0 muestra 0.00 ha; un área positiva nunca", () => {
    expect(formatSharedHectares(0, ".")).toBe("0.00 ha");
    expect(formatSharedHectares(-0, ",")).toBe("0,00 ha");
    for (const area of [Number.MIN_VALUE, 1, 4, 49.9999]) {
      expect(formatSharedHectares(area, ".")).toBe("menos de 0.01 ha");
      expect(formatSharedHectares(area, ",")).toBe("menos de 0,01 ha");
    }
  });

  it("el punto y la coma dan el mismo número, solo cambia el separador", () => {
    for (const area of [50, 99, 1234, 98765, 7_654_321]) {
      expect(formatSharedHectares(area, ",")).toBe(formatSharedHectares(area, ".").replace(".", ","));
    }
  });
});

describe("alcance", () => {
  it("1 seleccionada: Frente a las otras {n} entradas del historial, seleccionadas o no", () => {
    const text = interferenceScopeText({ scope: "anchor", radars: 5, pairs: 4, omittedSamePosition: 0 });
    expect(text).toBe("Frente a las otras 4 entradas del historial, seleccionadas o no");
  });

  it("1 seleccionada con una sola otra entrada (singular)", () => {
    const text = interferenceScopeText({ scope: "anchor", radars: 2, pairs: 1, omittedSamePosition: 0 });
    expect(text).toBe("Frente a la otra entrada del historial, seleccionada o no");
  });

  it("1 seleccionada sin otras entradas: 0, nunca un conteo negativo", () => {
    for (const radars of [0, 1]) {
      const text = interferenceScopeText({ scope: "anchor", radars, pairs: 0, omittedSamePosition: 0 });
      expect(text).toBe("Frente a las otras 0 entradas del historial, seleccionadas o no");
    }
  });

  it("≥ 2 seleccionadas: Entre los {n} radares seleccionados ({p} pares)", () => {
    const text = interferenceScopeText({ scope: "all", radars: 8, pairs: 28, omittedSamePosition: 0 });
    expect(text).toBe("Entre los 8 radares seleccionados (28 pares)");
  });

  it("≥ 2 seleccionadas con un solo par (singular)", () => {
    const text = interferenceScopeText({ scope: "all", radars: 2, pairs: 1, omittedSamePosition: 0 });
    expect(text).toBe("Entre los 2 radares seleccionados (1 par)");
  });

  it("≥ 2 seleccionadas sin pares evaluados: 0 pares", () => {
    const text = interferenceScopeText({ scope: "all", radars: 2, pairs: 0, omittedSamePosition: 1 });
    expect(text).toBe("Entre los 2 radares seleccionados (0 pares) · 1 en la misma posición, sin comparar");
  });

  it("omitidos: se agrega ` · {k} en la misma posición, sin comparar` solo si k > 0", () => {
    const anchor = interferenceScopeText({ scope: "anchor", radars: 5, pairs: 3, omittedSamePosition: 1 });
    expect(anchor).toBe(
      "Frente a las otras 4 entradas del historial, seleccionadas o no · 1 en la misma posición, sin comparar",
    );
    const all = interferenceScopeText({ scope: "all", radars: 4, pairs: 5, omittedSamePosition: 3 });
    expect(all).toBe("Entre los 4 radares seleccionados (5 pares) · 3 en la misma posición, sin comparar");
  });

  it("conteos inválidos (no finitos, negativos o fraccionarios) dan Sin datos", () => {
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5];
    const scopeOf = (scope: "anchor" | "all", radars: number, pairs: number, omitted: number): string =>
      interferenceScopeText({ scope, radars, pairs, omittedSamePosition: omitted });
    for (const value of bad) {
      expect(scopeOf("all", value, 1, 0)).toBe("Sin datos");
      expect(scopeOf("all", 3, value, 0)).toBe("Sin datos");
      expect(scopeOf("anchor", value, 1, 0)).toBe("Sin datos");
      expect(scopeOf("anchor", 3, 1, value)).toBe("Sin datos");
    }
  });
});

describe("pureza del módulo", () => {
  it("importa solo tipos y módulos puros de utils/", () => {
    const sources = import.meta.glob(["./interferenceText.ts"], { query: "?raw", import: "default", eager: true });
    const source = Object.values(sources)[0] as string;
    const imports = source.split("\n").filter((line) => /^\s*import\b/.test(line));
    expect(imports.length).toBeGreaterThan(0);
    for (const line of imports) {
      expect(line).toMatch(/^import type /);
      expect(line).toMatch(/from "(\.\/|\.\.\/types\/)/);
      expect(line).not.toMatch(/store|services|components|report/);
    }
  });
});

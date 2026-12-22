/**
 * Banda de frecuencia en los perfiles personalizados (D10): validar, derivar, serializar y ida y vuelta en
 * `localStorage`. Un valor espurio guardado salta el registro y deja el original intacto.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RadarConfig } from "../types/api";
import {
  CUSTOM_RADARS_STORAGE_KEY,
  deleteCustomRadar,
  deriveCustomRadarConfig,
  loadCustomRadars,
  saveCustomRadar,
  validateCustomRadarInput,
} from "./customRadars";
import type { CustomRadarInput } from "./customRadars";

const builtins: RadarConfig[] = [];

const base: CustomRadarInput = {
  name: "Radar Norte",
  manufacturer: "Acme",
  minRangeM: 30,
  maxRangeM: 3000,
  elMinDeg: -20,
  elMaxDeg: 25,
  pattern: "RAR",
  apertureDeg: 90,
  scanTimeMin: 4,
};

const BAND_ERROR = "La banda no es válida.";
const INVALID_BANDS: ReadonlyArray<readonly [string, unknown]> = [
  ["null", null],
  ["cadena vacía", ""],
  ["número", 5],
  ["cero", 0],
  ["__proto__", "__proto__"],
  ["x", "x"],
  ["ku en minúscula", "ku"],
  ["Otra con mayúscula", "Otra"],
  ["X con espacio", "X "],
  ["booleano", true],
  ["objeto", {}],
  ["arreglo", ["X"]],
];

const rawStored = (): string | null => localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY);

function record(modelId: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model_id: modelId,
    name,
    manufacturer: "Acme",
    minRangeM: 30,
    maxRangeM: 3000,
    elMinDeg: -20,
    elMaxDeg: 25,
    pattern: "RAR",
    apertureDeg: 90,
    scanTimeMin: 4,
    ...extra,
  };
}

beforeEach(() => {
  localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
});

describe("validateCustomRadarInput: banda", () => {
  it("ausente o undefined deja la clave ausente", () => {
    for (const input of [base, { ...base, band: undefined }]) {
      const result = validateCustomRadarInput(input);
      expect(result.ok).toBe(true);
      if (result.ok) expect(Object.keys(result.value)).not.toContain("band");
    }
  });

  it("copia X, Ku y otra", () => {
    for (const band of ["X", "Ku", "otra"] as const) {
      const result = validateCustomRadarInput({ ...base, band });
      expect(result).toMatchObject({ ok: true, value: { band } });
    }
  });

  it("rechaza cualquier otro valor con el mensaje exacto", () => {
    for (const [, band] of INVALID_BANDS) {
      expect(validateCustomRadarInput({ ...base, band })).toEqual({ ok: false, error: BAND_ERROR });
    }
  });

  it("los demás errores conservan su precedencia sobre la banda", () => {
    expect(validateCustomRadarInput({ ...base, name: "", band: "x" })).toEqual({
      ok: false,
      error: "Escribe un nombre para el perfil.",
    });
    const rangeError = validateCustomRadarInput({ ...base, maxRangeM: 1, band: "x" });
    expect(rangeError).toEqual({ ok: false, error: "El rango máximo debe ser mayor que el mínimo." });
  });
});

describe("deriveCustomRadarConfig: banda", () => {
  it("copia la banda válida al perfil", () => {
    for (const band of ["X", "Ku", "otra"] as const) {
      expect(deriveCustomRadarConfig("custom-r-abc123", { ...base, band }).band).toBe(band);
    }
  });

  it("sin banda no escribe la clave", () => {
    const config = deriveCustomRadarConfig("custom-r-abc123", base);
    expect(Object.keys(config)).not.toContain("band");
    expect(Object.keys(deriveCustomRadarConfig("custom-r-abc123", { ...base, band: undefined }))).not.toContain("band");
  });

  it("una banda fuera del conjunto no llega al perfil", () => {
    for (const [, band] of INVALID_BANDS) {
      const input = { ...base, band } as unknown as CustomRadarInput;
      expect(Object.keys(deriveCustomRadarConfig("custom-r-abc123", input))).not.toContain("band");
    }
  });
});

describe("ida y vuelta en localStorage", () => {
  it("guarda la banda y la devuelve en el perfil cargado", () => {
    for (const band of ["X", "Ku", "otra"] as const) {
      localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
      const saved = saveCustomRadar({ ...base, band }, builtins);
      expect(saved.ok).toBe(true);
      if (!saved.ok) continue;
      expect(saved.radar.band).toBe(band);
      const stored = JSON.parse(rawStored()!) as Array<Record<string, unknown>>;
      expect(stored[0]!.band).toBe(band);
      const keys = Object.keys(stored[0]!);
      expect(keys[keys.length - 1]).toBe("band");
      expect(loadCustomRadars(builtins)[0]!.band).toBe(band);
    }
  });

  it("un perfil sin banda guarda los mismos bytes que antes de existir la banda", () => {
    const saved = saveCustomRadar(base, builtins);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const expected = JSON.stringify([
      {
        model_id: saved.radar.model_id,
        name: "Radar Norte",
        manufacturer: "Acme",
        minRangeM: 30,
        maxRangeM: 3000,
        elMinDeg: -20,
        elMaxDeg: 25,
        pattern: "RAR",
        apertureDeg: 90,
        scanTimeMin: 4,
      },
    ]);
    expect(rawStored()).toBe(expected);
    expect(Object.keys(loadCustomRadars(builtins)[0]!)).not.toContain("band");
  });

  it("el perfil guardado antes sin banda sigue sin banda y no cambia de bytes al leer", () => {
    const before = JSON.stringify([record("custom-viejo-abc123", "Viejo")]);
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, before);
    const loaded = loadCustomRadars(builtins);
    expect(loaded).toHaveLength(1);
    expect(Object.keys(loaded[0]!)).not.toContain("band");
    expect(rawStored()).toBe(before);
  });

  for (const [label, band] of INVALID_BANDS) {
    it(`banda guardada inválida (${label}): salta el registro, avisa y deja el original intacto`, () => {
      const good = record("custom-bueno-abc123", "Bueno", { band: "Ku" });
      const bad = record("custom-malo-abc123", "Malo", { band });
      const before = JSON.stringify([good, bad]);
      localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, before);

      const loaded = loadCustomRadars(builtins);

      expect(loaded.map((radar) => radar.model_id)).toEqual(["custom-bueno-abc123"]);
      expect(loaded[0]!.band).toBe("Ku");
      const warning = "Perfiles de radar personalizados ignorados: 1 no válidos o repetidos.";
      expect(console.warn).toHaveBeenCalledWith(warning);
      expect(rawStored()).toBe(before);
    });
  }

  it("un guardado posterior conserva los bytes del registro inválido; borrar otro perfil también", () => {
    const bad = record("custom-malo-abc123", "Malo", { band: "__proto__" });
    const good = record("custom-bueno-abc123", "Bueno", { band: "X" });
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify([bad, good]));

    const saved = saveCustomRadar({ ...base, name: "Nuevo", band: "otra" }, builtins);
    expect(saved.ok).toBe(true);
    const afterSave = JSON.parse(rawStored()!) as Array<Record<string, unknown>>;
    expect(afterSave).toHaveLength(3);
    expect(JSON.stringify(afterSave[0])).toBe(JSON.stringify(bad));
    expect(JSON.stringify(afterSave[1])).toBe(JSON.stringify(good));
    expect(afterSave[2]!.band).toBe("otra");

    expect(deleteCustomRadar("custom-bueno-abc123", builtins)).toEqual({ ok: true });
    const afterDelete = JSON.parse(rawStored()!) as Array<Record<string, unknown>>;
    expect(afterDelete.map((item) => item.model_id)).toEqual(["custom-malo-abc123", afterSave[2]!.model_id]);
    expect(JSON.stringify(afterDelete[0])).toBe(JSON.stringify(bad));
  });

  it("guardar una banda inválida devuelve el error y no escribe nada", () => {
    for (const [, band] of INVALID_BANDS) {
      const result = saveCustomRadar({ ...base, band }, builtins);
      expect(result).toEqual({ ok: false, error: BAND_ERROR });
      expect(rawStored()).toBeNull();
    }
  });

  it("un valor espurio nunca se usa como clave de objeto ni contamina el prototipo", () => {
    const bad = record("custom-malo-abc123", "Malo", { band: "__proto__" });
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify([bad]));
    expect(loadCustomRadars(builtins)).toEqual([]);
    expect(({} as Record<string, unknown>).X).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});

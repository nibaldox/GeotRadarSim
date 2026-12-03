import { beforeEach, describe, expect, it } from "vitest";
import { CUSTOM_RADARS_STORAGE_KEY, deleteCustomRadar, loadCustomRadars, saveCustomRadar } from "./customRadars";

const valid = { name: "Antiguo", manufacturer: "", minRangeM: 1, maxRangeM: 1000, elMinDeg: -10, elMaxDeg: 20, pattern: "RAR", apertureDeg: 90 };
describe("tiempo de perfiles personalizados", () => {
  beforeEach(() => localStorage.clear());
  it("conserva crudos inválidos y antiguos sin migración y serializa el valor nuevo", () => {
    const legacy = { ...valid, model_id: "custom-legacy" };
    const invalid = ["4", null, 0, 61, 1e308].map((scanTimeMin, i) => ({ ...valid, name: `Invalido ${i}`, model_id: `custom-invalid-${i}`, scanTimeMin }));
    localStorage.setItem(CUSTOM_RADARS_STORAGE_KEY, JSON.stringify([legacy, ...invalid]));
    expect(loadCustomRadars([]).map(r => r.scan_time_min)).toEqual([4]);
    const saved = saveCustomRadar({ ...valid, name: "Nuevo", scanTimeMin: 7 }, []);
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error(saved.error);
    let raw = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!);
    expect(raw.slice(0, 6)).toEqual([legacy, ...invalid]);
    expect(raw[6].scanTimeMin).toBe(7);
    expect(deleteCustomRadar(saved.radar.model_id, []).ok).toBe(true);
    raw = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY)!);
    expect(raw).toEqual([legacy, ...invalid]);
  });
});

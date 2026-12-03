import { describe, expect, it } from "vitest";
import { RADAR_COLORS } from "../store/analysisStore";
import type { AnalysisSnapshot } from "../types/api";
import { ANALYSIS_COLORS, entryIdentity, nextAnalysisIdentity, radarColor, radarLabel, snapshotIdentities, validIdentity } from "./analysisIdentity";

const identity = (number: number, color = ANALYSIS_COLORS[number - 1]!) => ({ number, color });
const snap = (...ids: unknown[]) => ({ radars: ids.map(value => value === undefined ? {} : { identity: value }) }) as unknown as AnalysisSnapshot;
const entry = (number: number) => ({ snapshot: snap(identity(number)) });

describe("identidad pura", () => {
  it("mantiene la paleta legado y diez colores diferentes", () => {
    expect(ANALYSIS_COLORS.slice(0, 8)).toEqual(RADAR_COLORS);
    expect(new Set(ANALYSIS_COLORS).size).toBe(10);
    expect(Object.isFrozen(ANALYSIS_COLORS)).toBe(true);
  });
  it("valida números seguros y colores exactos sin lanzar", () => {
    const good = identity(1);
    expect(validIdentity(good)).toEqual(good);
    for (const number of [NaN, 0, -1, 1.5, "3", Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(validIdentity({ ...good, number })).toBeNull();
    for (const color of ["#FF4444", "#000000", null]) expect(validIdentity({ ...good, color })).toBeNull();
    expect(validIdentity(null)).toBeNull();
    expect(validIdentity(Object.defineProperty({}, "number", { get() { throw new Error("spoof"); } }))).toBeNull();
  });
  it("solo acepta entradas con exactamente un radar válido", () => {
    expect(entryIdentity(entry(1))).toEqual(identity(1));
    expect(entryIdentity({ snapshot: snap(identity(1), identity(2)) })).toBeNull();
    expect(entryIdentity({ snapshot: snap(undefined) })).toBeNull();
    expect(entryIdentity(null)).toBeNull();
  });
  it("rechaza uniones mixtas o con números o colores duplicados", () => {
    expect(snapshotIdentities(snap(identity(1), identity(2)))).toEqual([identity(1), identity(2)]);
    expect(snapshotIdentities(snap(identity(1), undefined))).toBeNull();
    expect(snapshotIdentities(snap(identity(1), identity(1, ANALYSIS_COLORS[1])))).toBeNull();
    expect(snapshotIdentities(snap(identity(1), identity(2, ANALYSIS_COLORS[0])))).toBeNull();
    expect(snapshotIdentities(null)).toBeNull();
  });
  it("usa identidad íntegra o legado para etiqueta y color, también fuera de rango", () => {
    const valid = snap(identity(3), identity(1));
    expect(radarLabel(valid, 0)).toBe("Radar 3"); expect(radarColor(valid, 0, "legacy")).toBe(ANALYSIS_COLORS[2]);
    expect(radarLabel(valid, 10)).toBe("Radar 11"); expect(radarColor(valid, 10, "legacy")).toBe("legacy");
    const mixed = snap(identity(3), undefined);
    expect(radarLabel(mixed, 0)).toBe("Radar 1"); expect(radarColor(mixed, 0, "legacy")).toBe("legacy");
  });
  it("retorna una copia congelada tras una sola lectura de cada propiedad", () => {
    let numbers = 0, colors = 0;
    const source = { get number() { if (++numbers > 1) throw Error("number"); return 1; }, get color() { if (++colors > 1) throw Error("color"); return ANALYSIS_COLORS[0]!; } };
    const found = validIdentity(source);
    expect(found).toEqual(identity(1)); expect(Object.is(found, source)).toBe(false); expect(Object.isFrozen(found)).toBe(true);
    expect(numbers).toBe(1); expect(colors).toBe(1);
    expect(snapshotIdentities(snap(source))).toBeNull();
  });
  it("rechaza funciones con propiedades de identidad válidas", () => {
    expect(validIdentity(Object.assign(() => {}, identity(1)))).toBeNull();
  });
  it("contiene getters hostiles, arrays dispersos y objetos array-like", () => {
    const boom = () => { throw Error("hostil"); };
    const radar = Object.defineProperty({}, "identity", { get: boom });
    const badSnapshot = Object.defineProperty({}, "radars", { get: boom }) as AnalysisSnapshot;
    const badEntry = Object.defineProperty({}, "snapshot", { get: boom });
    const proxied = new Proxy([radar], { get() { return boom(); } });
    expect(entryIdentity(badEntry)).toBeNull();
    expect(entryIdentity({ snapshot: snap(radar) })).toBeNull();
    expect(entryIdentity({ snapshot: { radars: { length: 1, 0: { identity: identity(1) } } } as unknown as AnalysisSnapshot })).toBeNull();
    expect(snapshotIdentities(badSnapshot)).toBeNull();
    expect(snapshotIdentities({ radars: proxied } as unknown as AnalysisSnapshot)).toBeNull();
    expect(snapshotIdentities({ radars: 7 } as unknown as AnalysisSnapshot)).toBeNull();
    expect(snapshotIdentities({ radars: new Array(1) } as unknown as AnalysisSnapshot)).toBeNull();
    expect(radarLabel(badSnapshot, 0)).toBe("Radar 1");
    expect(radarColor(badSnapshot, 0, "legacy")).toBe("legacy");
    expect(nextAnalysisIdentity([badEntry], 5)).toEqual({ number: 6, color: ANALYSIS_COLORS[0] });
  });
  it("tolera entradas legadas, último número negativo y el límite seguro", () => {
    const legacy = { snapshot: snap(undefined) };
    expect(nextAnalysisIdentity([legacy], 5)).toEqual({ number: 6, color: ANALYSIS_COLORS[0] });
    expect(nextAnalysisIdentity([legacy], -5)).toEqual({ number: 1, color: ANALYSIS_COLORS[0] });
    const alive = [entry(1), entry(2), { snapshot: snap(identity(Number.MAX_SAFE_INTEGER, ANALYSIS_COLORS[2])) }];
    expect(nextAnalysisIdentity(alive, 0)).toEqual({ number: 3, color: ANALYSIS_COLORS[3] });
    expect(nextAnalysisIdentity([legacy], Number.MAX_SAFE_INTEGER).number).toBe(1);
  });
  it("calcula el máximo de un historial grande sin agotar los argumentos", () => {
    const alive = Array.from({ length: 300_000 }, () => entry(3));
    expect(nextAnalysisIdentity(alive, 0).number).toBe(4);
  });
  it("reinicia vacío y usa máximo, primer color libre y nueve sobrevivientes", () => {
    expect(nextAnalysisIdentity([], 99)).toEqual(identity(1));
    expect(nextAnalysisIdentity([entry(1), entry(3)], 7)).toEqual({ number: 8, color: ANALYSIS_COLORS[1] });
    expect(nextAnalysisIdentity([entry(3)], NaN)).toEqual({ number: 4, color: ANALYSIS_COLORS[0] });
    expect(nextAnalysisIdentity(Array.from({ length: 9 }, (_, i) => entry(i + 1)), 0)).toEqual(identity(10));
    expect(nextAnalysisIdentity(Array.from({ length: 10 }, (_, i) => entry(i + 1)), 10)).toEqual({ number: 11, color: ANALYSIS_COLORS[9] });
  });
});

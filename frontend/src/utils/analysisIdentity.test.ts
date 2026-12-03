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
  it("reinicia vacío y usa máximo, primer color libre y nueve sobrevivientes", () => {
    expect(nextAnalysisIdentity([], 99)).toEqual(identity(1));
    expect(nextAnalysisIdentity([entry(1), entry(3)], 7)).toEqual({ number: 8, color: ANALYSIS_COLORS[1] });
    expect(nextAnalysisIdentity([entry(3)], NaN)).toEqual({ number: 4, color: ANALYSIS_COLORS[0] });
    expect(nextAnalysisIdentity(Array.from({ length: 9 }, (_, i) => entry(i + 1)), 0)).toEqual(identity(10));
    expect(nextAnalysisIdentity(Array.from({ length: 10 }, (_, i) => entry(i + 1)), 10)).toEqual({ number: 11, color: ANALYSIS_COLORS[9] });
  });
});

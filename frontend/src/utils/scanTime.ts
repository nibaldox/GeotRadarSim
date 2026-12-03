import { LOSCellState } from "../types/api";
import type { AnalysisRadarScan, AnalysisRadarSnapshot, AnalysisSnapshot, DTMMetadata, LOSResponse, RadarConfig } from "../types/api";
import { factoryAzimuthSector } from "./radarSector";
import { bearingDeg } from "./aoi/aoiAzimuth";

export const DEFAULT_SCAN_TIME_MIN = 4;
export const MIN_SCAN_TIME_MIN = 0.1;
export const MAX_SCAN_TIME_MIN = 60;
export const SCAN_TIME_RANGE_ERROR = "El tiempo de escaneo debe estar entre 0,1 y 60 min.";
export function isValidScanTimeMin(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= MIN_SCAN_TIME_MIN && value <= MAX_SCAN_TIME_MIN;
}
export function profileScanTimeMin(radar: Pick<RadarConfig, "scan_time_min">): number {
  return isValidScanTimeMin(radar.scan_time_min) ? radar.scan_time_min : DEFAULT_SCAN_TIME_MIN;
}
export function freezeRadarScan(profile: Pick<RadarConfig, "scan_time_min" | "scan_pattern" | "azimuth_range_deg">, overrideMin: number | null): AnalysisRadarScan | null {
  if (overrideMin !== null && !isValidScanTimeMin(overrideMin)) return null;
  const factorySweepDeg = factoryAzimuthSector(profile).widthDeg;
  if (!Number.isFinite(factorySweepDeg) || factorySweepDeg <= 0 || factorySweepDeg > 360) return null;
  return Object.freeze({ timeMin: overrideMin ?? profileScanTimeMin(profile), overridden: overrideMin !== null, factorySweepDeg });
}
export type ScanScope = "aoi" | "visible";
export interface ScanGrid { rows: number; cols: number; resolution: number; minX: number; minY: number }
export function scanGridFromMetadata(metadata: DTMMetadata): ScanGrid {
  return { rows: metadata.grid_rows, cols: metadata.grid_cols, resolution: metadata.resolution, minX: metadata.bounds.min_x, minY: metadata.bounds.min_y };
}
export function wallArcDeg(cellStates: Uint8Array, grid: ScanGrid, radarX: number, radarY: number, mask: Uint8Array | null): number | null {
  const { rows, cols, resolution, minX, minY } = grid;
  if (!Number.isInteger(rows) || rows <= 0 || !Number.isInteger(cols) || cols <= 0 || !Number.isFinite(resolution) || resolution <= 0 || ![minX, minY, radarX, radarY].every(Number.isFinite) || !(cellStates instanceof Uint8Array) || cellStates.length !== rows * cols || (mask !== null && (!(mask instanceof Uint8Array) || mask.length !== rows * cols))) throw new RangeError("Malla inválida");
  const lo = new Float64Array(3600).fill(Infinity), hi = new Float64Array(3600).fill(-Infinity);
  let count = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (cellStates[i] !== LOSCellState.VISIBLE || (mask && mask[i] !== 1)) continue;
    const dx = minX + c * resolution - radarX, dy = minY + r * resolution - radarY;
    if (dx === 0 && dy === 0) continue;
    const a = bearingDeg(dx, dy), bin = Math.min(3599, Math.max(0, Math.floor((a + 180) * 10)));
    lo[bin] = Math.min(lo[bin]!, a); hi[bin] = Math.max(hi[bin]!, a); count++;
  }
  if (!count) return null;
  if (count === 1) return 0;
  let first = -1, previous = -1, maxGap = 0, occupied = 0;
  for (let i = 0; i < 3600; i++) if (lo[i] !== Infinity) {
    if (first < 0) first = i;
    if (previous >= 0) maxGap = Math.max(maxGap, lo[i]! - hi[previous]!);
    previous = i; occupied++;
  }
  maxGap = Math.max(maxGap, lo[first]! + 360 - hi[previous]!);
  if (occupied === 3600) {
    const angles = new Float64Array(count);
    let index = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (cellStates[i] !== LOSCellState.VISIBLE || (mask && mask[i] !== 1)) continue;
      const dx = minX + c * resolution - radarX, dy = minY + r * resolution - radarY;
      if (dx !== 0 || dy !== 0) angles[index++] = bearingDeg(dx, dy);
    }
    angles.sort();
    maxGap = angles[0]! + 360 - angles[angles.length - 1]!;
    for (let i = 1; i < angles.length; i++) maxGap = Math.max(maxGap, angles[i]! - angles[i - 1]!);
  }
  return Math.max(0, Math.min(360, 360 - maxGap));
}
export type RadarScanStatus = "ok" | "no-visible" | "unavailable";
export interface RadarScanTime { status: RadarScanStatus; timeMin: number | null; factorySweepDeg: number | null; arcDeg: number | null; wallSeconds: number | null }
export function radarScanTime(radar: AnalysisRadarSnapshot, result: LOSResponse | null | undefined, grid: ScanGrid, mask: Uint8Array | null): RadarScanTime {
  try {
  const scan = radar.scan;
  const timeMin = scan && isValidScanTimeMin(scan.timeMin) ? scan.timeMin : null;
  const factorySweepDeg = scan && Number.isFinite(scan.factorySweepDeg) && scan.factorySweepDeg > 0 && scan.factorySweepDeg <= 360 ? scan.factorySweepDeg : null;
  const unavailable: RadarScanTime = { status: "unavailable", timeMin, factorySweepDeg, arcDeg: null, wallSeconds: null };
  if (timeMin === null || factorySweepDeg === null || !result || !radar.position || ![radar.position.x, radar.position.y, radar.position.z].every(Number.isFinite) || result.grid_rows !== grid.rows || result.grid_cols !== grid.cols || result.resolution !== grid.resolution) return unavailable;
  try {
    const arcDeg = wallArcDeg(result.cell_states, grid, radar.position.x, radar.position.y, mask);
    if (arcDeg === null) return { ...unavailable, status: "no-visible" };
    const wallSeconds = arcDeg * timeMin * 60 / factorySweepDeg;
    return Number.isFinite(wallSeconds) ? { status: "ok", timeMin, factorySweepDeg, arcDeg, wallSeconds } : unavailable;
  } catch { return unavailable; }
  } catch { return { status: "unavailable", timeMin: null, factorySweepDeg: null, arcDeg: null, wallSeconds: null }; }
}
export interface ScanTimeSummary { radars: readonly RadarScanTime[]; status: RadarScanStatus; networkSeconds: number | null; slowestIndex: number | null; scope: ScanScope }
export function summarizeScanTimes(snapshot: AnalysisSnapshot, results: readonly (LOSResponse | null)[], grid: ScanGrid, mask: Uint8Array | null): ScanTimeSummary {
  const radars = snapshot.radars.map((radar, i) => radarScanTime(radar, results[i], grid, mask));
  const scope = mask !== null ? "aoi" : "visible";
  if (radars.some(r => r.status === "unavailable")) return { radars, status: "unavailable", networkSeconds: null, slowestIndex: null, scope };
  let slowestIndex: number | null = null;
  radars.forEach((r, i) => { if (r.status === "ok" && (slowestIndex === null || r.wallSeconds! > radars[slowestIndex]!.wallSeconds!)) slowestIndex = i; });
  return slowestIndex === null ? { radars, status: "no-visible", networkSeconds: null, slowestIndex, scope } : { radars, status: "ok", networkSeconds: radars[slowestIndex]!.wallSeconds, slowestIndex, scope };
}
export function individualResultsFor(snapshot: AnalysisSnapshot, sources: { losResult: LOSResponse | null; unifiedLos: LOSResponse | null; history: readonly { selected?: boolean; result: LOSResponse; snapshot?: AnalysisSnapshot }[]; deployedRadars: readonly { id: string; result?: LOSResponse }[] }): (LOSResponse | null)[] {
  if (!Array.isArray(snapshot?.radars)) return [];
  const radars = snapshot.radars;
  if (!Array.isArray(snapshot.sourceAnalysisIds)) return radars.map(() => null);
  try {
  if (radars.length === 1) return [sources.losResult];
  if (sources.unifiedLos !== null && sources.losResult === sources.unifiedLos) return radars.map((r, i) => sources.deployedRadars.length === radars.length && sources.deployedRadars[i]?.id === r.radarId ? sources.deployedRadars[i]?.result ?? null : null);
  const selected = sources.history.filter(e => e.selected);
  return radars.map((_, i) => selected.length === radars.length && Array.isArray(selected[i]?.snapshot?.sourceAnalysisIds) && selected[i]?.snapshot?.sourceAnalysisIds.length === 1 && selected[i]?.snapshot?.sourceAnalysisIds[0] === snapshot.sourceAnalysisIds[i] ? selected[i]!.result : null);
  } catch { return radars.map(() => null); }
}
export interface ScanTimeExport { sourceAnalysisIds: readonly string[]; generation: number; summary: ScanTimeSummary }
export function formatScanDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "Sin datos";
  if (seconds === 0) return "0 s";
  if (seconds < 0.5) return "menos de 1 s";
  const t = Math.round(seconds);
  if (t < 60) return `${t} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ""}`;
  const minutes = Math.round(t / 60);
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
export function formatRadarScan(scan: RadarScanTime): string { return scan.status === "ok" ? formatScanDuration(scan.wallSeconds) : scan.status === "no-visible" ? "Sin celdas visibles" : "Sin datos"; }
export function formatScanSummary(summary: ScanTimeSummary): string { return summary.status === "ok" ? formatScanDuration(summary.networkSeconds) : summary.status === "no-visible" ? "Sin celdas visibles" : "Sin datos"; }

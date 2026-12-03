import type { AnalysisRadarIdentity, AnalysisSnapshot } from "../types/api";

export const HISTORY_LIMIT = 10;
export const ANALYSIS_COLORS: readonly string[] = Object.freeze([
  "#ff4444", "#44aaff", "#44ff88", "#ffaa00", "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44", "#008877", "#777700",
]);

/** Devuelve null para cualquier identidad inválida, incluso objetos con getters que lanzan. */
export function validIdentity(value: unknown): AnalysisRadarIdentity | null {
  try {
    if (typeof value !== "object" || value === null) return null;
    const { number, color } = value as Record<string, unknown>;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 ||
        typeof color !== "string" || !ANALYSIS_COLORS.includes(color)) return null;
    return value as AnalysisRadarIdentity;
  } catch { return null; }
}

export function entryIdentity(entry: { snapshot?: AnalysisSnapshot } | null | undefined): AnalysisRadarIdentity | null {
  const radars = entry?.snapshot?.radars;
  return radars?.length === 1 ? validIdentity(radars[0]?.identity) : null;
}

export function snapshotIdentities(snapshot: AnalysisSnapshot | null | undefined): readonly AnalysisRadarIdentity[] | null {
  if (!snapshot || !Array.isArray(snapshot.radars)) return null;
  const identities: AnalysisRadarIdentity[] = [];
  const numbers = new Set<number>();
  const colors = new Set<string>();
  for (const radar of snapshot.radars) {
    const identity = validIdentity(radar?.identity);
    if (!identity || numbers.has(identity.number) || colors.has(identity.color)) return null;
    identities.push(identity);
    numbers.add(identity.number);
    colors.add(identity.color);
  }
  return identities;
}

export function radarLabel(snapshot: AnalysisSnapshot | null | undefined, index: number): string {
  return `Radar ${snapshotIdentities(snapshot)?.[index]?.number ?? index + 1}`;
}

export function radarColor(snapshot: AnalysisSnapshot | null | undefined, index: number, legacy: string): string {
  return snapshotIdentities(snapshot)?.[index]?.color ?? legacy;
}

export function nextAnalysisIdentity(alive: readonly { snapshot?: AnalysisSnapshot }[], lastNumber: number): AnalysisRadarIdentity {
  const numbers = alive.map(entryIdentity).filter((identity): identity is AnalysisRadarIdentity => identity !== null);
  const previous = Number.isSafeInteger(lastNumber) && lastNumber >= 0 ? lastNumber : 0;
  const number = alive.length === 0 ? 1 : Math.max(previous, ...numbers.map(identity => identity.number)) + 1;
  const used = new Set(alive.slice(0, HISTORY_LIMIT - 1).map(entryIdentity).filter((identity): identity is AnalysisRadarIdentity => identity !== null).map(identity => identity.color));
  const color = ANALYSIS_COLORS.find(candidate => !used.has(candidate)) ?? ANALYSIS_COLORS[(number - 1) % ANALYSIS_COLORS.length]!;
  return { number, color };
}

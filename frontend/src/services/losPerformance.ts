export type LOSPerformanceMode = "auto" | "eco" | "max";

export const LOS_PERFORMANCE_STORAGE_KEY = "geotradarsim.los-performance";
export const DEFAULT_LOS_PERFORMANCE_MODE: LOSPerformanceMode = "auto";

let unsavedMode: LOSPerformanceMode | undefined;

function isLOSPerformanceMode(value: unknown): value is LOSPerformanceMode {
  return value === "auto" || value === "eco" || value === "max";
}

export function getLOSPerformanceMode(): LOSPerformanceMode {
  if (unsavedMode !== undefined) return unsavedMode;
  try {
    const stored = globalThis.localStorage?.getItem(LOS_PERFORMANCE_STORAGE_KEY);
    if (isLOSPerformanceMode(stored)) return stored;
  } catch {
    // Storage may be disabled by the browser.
  }
  return DEFAULT_LOS_PERFORMANCE_MODE;
}

export function setLOSPerformanceMode(mode: LOSPerformanceMode): void {
  try {
    globalThis.localStorage.setItem(LOS_PERFORMANCE_STORAGE_KEY, mode);
    unsavedMode = undefined;
  } catch {
    // Keep the selection usable in this tab even if storage cannot be written.
    unsavedMode = mode;
  }
}

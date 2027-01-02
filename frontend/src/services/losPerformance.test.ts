import { afterEach, describe, expect, it, vi } from "vitest";
import { getLOSPerformanceMode, LOS_PERFORMANCE_STORAGE_KEY, setLOSPerformanceMode } from "./losPerformance";

afterEach(() => {
  vi.unstubAllGlobals();
  setLOSPerformanceMode("auto");
  localStorage.removeItem(LOS_PERFORMANCE_STORAGE_KEY);
});

describe("LOS performance preference", () => {
  it("defaults to Auto and ignores an unrecognised stored value", () => {
    expect(getLOSPerformanceMode()).toBe("auto");
    localStorage.setItem(LOS_PERFORMANCE_STORAGE_KEY, "other");
    expect(getLOSPerformanceMode()).toBe("auto");
  });

  it.each(["eco", "max", "auto"] as const)("persists the %s profile", (mode) => {
    setLOSPerformanceMode(mode);
    expect(localStorage.getItem(LOS_PERFORMANCE_STORAGE_KEY)).toBe(mode);
    expect(getLOSPerformanceMode()).toBe(mode);
  });

  it("remembers a new selection in the tab when writing to storage fails", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => "auto",
      setItem: () => { throw new DOMException("Storage disabled", "SecurityError"); },
    });
    setLOSPerformanceMode("max");
    expect(getLOSPerformanceMode()).toBe("max");
  });

  it("starts with Auto when storage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(getLOSPerformanceMode()).toBe("auto");
    setLOSPerformanceMode("eco");
    expect(getLOSPerformanceMode()).toBe("eco");
  });
});

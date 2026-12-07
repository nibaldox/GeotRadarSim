import { describe, expect, it } from "vitest";
import { SAMPLE_QUINQUENNIUM_ASSETS, sampleQuinquenniumDates } from "./sampleTerrain";

describe("sampleQuinquenniumDates", () => {
  it("el ejemplo del contrato: 7 dic 2026 da el día 1 del mes y los saltos de cada asset", () => {
    expect(sampleQuinquenniumDates(new Date(2026, 11, 7, 10, 0))).toEqual([
      "2026-12-01", "2027-03-01", "2027-06-01", "2027-09-01", "2027-12-01",
      "2028-12-01", "2029-12-01", "2030-12-01", "2031-12-01",
    ]);
  });

  it("el 31 de enero no salta de mes: los meses se suman desde el día 1", () => {
    expect(sampleQuinquenniumDates(new Date(2027, 0, 31, 23, 59))).toEqual([
      "2027-01-01", "2027-04-01", "2027-07-01", "2027-10-01", "2028-01-01",
      "2029-01-01", "2030-01-01", "2031-01-01", "2032-01-01",
    ]);
  });

  it("el 30 de noviembre cruza el año con el mes correcto", () => {
    expect(sampleQuinquenniumDates(new Date(2026, 10, 30))).toEqual([
      "2026-11-01", "2027-02-01", "2027-05-01", "2027-08-01", "2027-11-01",
      "2028-11-01", "2029-11-01", "2030-11-01", "2031-11-01",
    ]);
  });

  it("todas son AAAA-MM-DD de fechas reales, siempre con el día 01", () => {
    const dates = sampleQuinquenniumDates(new Date(2026, 11, 7, 10, 0));
    for (const date of dates) {
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const [y, m, d] = date.split("-").map(Number) as [number, number, number];
      const real = new Date(y, m - 1, d);
      expect([real.getFullYear(), real.getMonth() + 1, real.getDate()]).toEqual([y, m, d]);
      expect(d).toBe(1);
    }
  });

  it("son estrictamente crecientes y su largo es 1 + los assets del quinquenio", () => {
    for (const now of [new Date(2026, 0, 1), new Date(2026, 11, 7), new Date(2028, 1, 29, 12, 0)]) {
      const dates = sampleQuinquenniumDates(now);
      expect(dates).toHaveLength(1 + SAMPLE_QUINQUENNIUM_ASSETS.length);
      for (let i = 1; i < dates.length; i++) expect(dates[i]! > dates[i - 1]!).toBe(true);
    }
  });

  it("usa la hora local de `now`: el último instante del mes sigue en ese mes", () => {
    expect(sampleQuinquenniumDates(new Date(2026, 11, 31, 23, 59, 59, 999))[0]).toBe("2026-12-01");
    expect(sampleQuinquenniumDates(new Date(2027, 0, 1, 0, 0, 0, 0))[0]).toBe("2027-01-01");
  });
});

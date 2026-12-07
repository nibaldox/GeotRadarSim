/**
 * Fechas del plan para el PDF (`planDates.ts`): el valor de cada auxiliar se fija contra un calendario gregoriano
 * escrito sin `Date` (algoritmo de días civiles), para que un error de escala no pase por «todo es proporcional».
 */
import { describe, expect, it } from "vitest";
import { dayOfDate, firstDayOfYear, shortDateText, yearOfDay } from "./planDates";

/** Días desde 1970-01-01 de una fecha del calendario gregoriano (Howard Hinnant, «days_from_civil»), sin `Date`. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const shifted = month + (month > 2 ? -3 : 9);
  const dayOfYear = Math.floor((153 * shifted + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

describe("dayOfDate", () => {
  it("fija el valor: el día 0 es 1970-01-01 y cada día vale 1", () => {
    expect(dayOfDate("1970-01-01")).toBe(0);
    expect(dayOfDate("1970-01-02")).toBe(1);
    expect(dayOfDate("1999-12-31")).toBe(10956);
    expect(dayOfDate("2000-03-01")).toBe(11017);
    expect(dayOfDate("2026-12-01")).toBe(20788);
    expect(dayOfDate("2031-12-01")).toBe(22614);
  });

  it("2028 es bisiesto y 2100 no: el 29 de febrero existe solo en el primero", () => {
    expect(dayOfDate("2028-02-29")).toBe(21243);
    expect(dayOfDate("2028-03-01")).toBe(21244);
    expect(dayOfDate("2100-02-29")).toBeNull();
    expect(dayOfDate("2100-03-01")).toBe(47541);
  });

  it("coincide con el calendario sin `Date` en 2 400 fechas repartidas entre 1900 y 2200", () => {
    for (let i = 0; i < 2400; i++) {
      const year = 1900 + ((i * 37) % 301);
      const month = 1 + ((i * 7) % 12);
      const day = 1 + ((i * 11) % 28);
      const text = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      expect(dayOfDate(text), text).toBe(daysFromCivil(year, month, day));
    }
  });

  it("una fecha ausente, mal escrita o inexistente da null", () => {
    for (const bad of [null, "", "2027-02-31", "2027-13-01", "2027-00-10", "27-03-01", "2027-3-1", "no es fecha"]) {
      expect(dayOfDate(bad), String(bad)).toBeNull();
    }
  });
});

describe("yearOfDay y firstDayOfYear", () => {
  it("son inversos en los bordes de año, incluido un año bisiesto", () => {
    expect(firstDayOfYear(1970)).toBe(0);
    expect(firstDayOfYear(2000)).toBe(daysFromCivil(2000, 1, 1));
    expect(firstDayOfYear(2028)).toBe(daysFromCivil(2028, 1, 1));
    expect(firstDayOfYear(2029) - firstDayOfYear(2028)).toBe(366);
    expect(firstDayOfYear(2027) - firstDayOfYear(2026)).toBe(365);
    for (const year of [1999, 2000, 2026, 2028, 2100]) {
      expect(yearOfDay(firstDayOfYear(year))).toBe(year);
      expect(yearOfDay(firstDayOfYear(year) - 1)).toBe(year - 1);
      expect(yearOfDay(firstDayOfYear(year + 1) - 1)).toBe(year);
    }
  });
});

describe("shortDateText", () => {
  it("escribe día sin cero, mes en tres letras y año, y null si la fecha no existe", () => {
    expect(shortDateText("2026-12-01")).toBe("1 dic 2026");
    expect(shortDateText("2028-02-29")).toBe("29 feb 2028");
    expect(shortDateText("2100-02-29")).toBeNull();
    expect(shortDateText(null)).toBeNull();
  });
});

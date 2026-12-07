/**
 * Fechas del plan «AAAA-MM-DD» para el PDF (informe y carta Gantt). Puro: sin jsPDF, store ni Workers.
 *
 * Las fechas se toman como día de calendario sin hora; los días se cuentan en UTC para que no haya horario de verano.
 */

export const longDate = (date: Date): string =>
  new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" }).format(date);
export function periodDateText(date: string | null): string | null {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!match) return null;
  return longDate(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

const MS_PER_DAY = 86_400_000;
/** Tabla propia (no `Intl`) para que la fecha corta no dependa del ICU del navegador. */
const SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Año, mes y día de una fecha «AAAA-MM-DD» que existe en el calendario; `null` si no. */
function dateParts(date: string | null): DateParts | null {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const real = new Date(Date.UTC(year, month - 1, day));
  const exists = real.getUTCFullYear() === year && real.getUTCMonth() === month - 1 && real.getUTCDate() === day;
  return exists ? { year, month, day } : null;
}

/** Día de calendario de una fecha, como entero (`Date.UTC / 86 400 000`); `null` si la fecha no es válida. */
export function dayOfDate(date: string | null): number | null {
  const parts = dateParts(date);
  return parts ? Date.UTC(parts.year, parts.month - 1, parts.day) / MS_PER_DAY : null;
}

/** «1 dic 2026»; `null` si la fecha no es válida. */
export function shortDateText(date: string | null): string | null {
  const parts = dateParts(date);
  return parts ? `${parts.day} ${SHORT_MONTHS[parts.month - 1]} ${parts.year}` : null;
}

/** Año de un día de calendario (el de `dayOfDate`). */
export function yearOfDay(day: number): number {
  return new Date(day * MS_PER_DAY).getUTCFullYear();
}

/** Día de calendario del 1 de enero de `year`. */
export function firstDayOfYear(year: number): number {
  return Date.UTC(year, 0, 1) / MS_PER_DAY;
}

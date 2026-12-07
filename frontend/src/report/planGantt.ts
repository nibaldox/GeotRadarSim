/**
 * Modelo puro de la carta Gantt del PDF «Plan de monitoreo» (DESIGN §3 y §4).
 *
 * No importa jsPDF, el store ni ningún Worker. Recibe, por equipo y período, lo que `buildTimeline` ya clasificó
 * (instalado, operativo, hito) y devuelve fotos, barras, hitos y años listos para dibujar.
 */
import { dayOfDate, firstDayOfYear, periodDateText, shortDateText, yearOfDay } from "./planDates";

export type PlanGanttMilestoneKind = "install" | "relocate" | "retire" | "pending";

/** Un equipo en un período, tal como lo clasifica `buildTimeline`. */
export interface PlanGanttStep {
  readonly installed: boolean;
  readonly operational: boolean;
  readonly milestone: PlanGanttMilestoneKind | null;
}
export interface PlanGanttInput {
  readonly periods: readonly { readonly name: string; readonly date: string | null }[];
  readonly radars: readonly {
    readonly label: string;
    readonly color: string;
    readonly steps: readonly PlanGanttStep[];
  }[];
}
export interface PlanReportGanttPhoto {
  readonly name: string;
  /** «1 dic 2026»; `null` sin fecha válida. */
  readonly dateText: string | null;
  /** 0..1 sobre el eje. */
  readonly at: number;
}
export interface PlanReportGanttBar {
  /** Índice de foto. */
  readonly from: number;
  /** Índice de foto, mayor que `from`. */
  readonly to: number;
  /** 1, 2, …: «Posición k» del equipo. */
  readonly position: number;
  readonly muted: boolean;
}
export interface PlanReportGanttMilestone {
  readonly photo: number;
  readonly kind: PlanGanttMilestoneKind;
}
export interface PlanReportGanttRow {
  readonly label: string;
  readonly color: string;
  readonly bars: readonly PlanReportGanttBar[];
  readonly milestones: readonly PlanReportGanttMilestone[];
}
export interface PlanReportGanttYear {
  readonly at: number;
  readonly label: string;
}
export interface PlanReportGantt {
  readonly scale: "dates" | "uniform";
  readonly note: string;
  readonly photos: readonly PlanReportGanttPhoto[];
  /** `[]` en la escala «uniform». */
  readonly years: readonly PlanReportGanttYear[];
  readonly rows: readonly PlanReportGanttRow[];
}

export const GANTT_NOTE_UNIFORM =
  "Faltan fechas o no van en orden: los períodos se dibujan a igual distancia, no a escala de tiempo.";
export const GANTT_NOTE_SINGLE =
  "El plan tiene un solo período: la carta Gantt necesita al menos dos para dibujar tramos.";
const ganttNoteDates = (first: string | null, last: string | null): string =>
  `Escala de tiempo según las fechas de los períodos, del ${periodDateText(first)} al ${periodDateText(last)}.`;

/** Los días de todos los períodos, si hay 2 o más, todos válidos y estrictamente crecientes; si no, `null`. */
function increasingDays(periods: PlanGanttInput["periods"]): number[] | null {
  if (periods.length < 2) return null;
  const days: number[] = [];
  for (const period of periods) {
    const day = dayOfDate(period.date);
    if (day === null) return null;
    days.push(day);
  }
  return days.every((day, i) => i === 0 || day > days[i - 1]!) ? days : null;
}

const uniformAt = (index: number, count: number): number => (count > 1 ? index / (count - 1) : 0);

/** Una etiqueta por cada 1 de enero que cae estrictamente entre el primer y el último día. */
function yearMarks(days: readonly number[]): PlanReportGanttYear[] {
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const marks: PlanReportGanttYear[] = [];
  for (let year = yearOfDay(first) + 1; year <= yearOfDay(last); year++) {
    const day = firstDayOfYear(year);
    if (day > first && day < last) marks.push({ at: (day - first) / (last - first), label: String(year) });
  }
  return marks;
}

function buildPhotos(periods: PlanGanttInput["periods"], days: readonly number[] | null): PlanReportGanttPhoto[] {
  return periods.map((period, i) => ({
    name: period.name,
    dateText: shortDateText(period.date),
    at: days ? (days[i]! - days[0]!) / (days[days.length - 1]! - days[0]!) : uniformAt(i, periods.length),
  }));
}

const isNewPosition = (step: PlanGanttStep): boolean => step.milestone === "install" || step.milestone === "relocate";

/** Los tramos del equipo, sin fundir: uno por cada par de fotos vecinas en que el equipo está instalado. */
function rawBars(steps: readonly PlanGanttStep[]): PlanReportGanttBar[] {
  const bars: PlanReportGanttBar[] = [];
  let position = 0;
  steps.forEach((step, i) => {
    if (isNewPosition(step)) position++;
    // Un paso instalado sin `install` ni `relocate` previos abre la «Posición 1».
    if (step.installed && position === 0) position = 1;
    if (step.installed && i < steps.length - 1) bars.push({ from: i, to: i + 1, position, muted: !step.operational });
  });
  return bars;
}

/** Funde los tramos contiguos con igual posición e igual estado tenue. */
function mergeBars(bars: readonly PlanReportGanttBar[]): PlanReportGanttBar[] {
  const merged: PlanReportGanttBar[] = [];
  for (const bar of bars) {
    const last = merged[merged.length - 1];
    if (last && last.to === bar.from && last.position === bar.position && last.muted === bar.muted) {
      merged[merged.length - 1] = { ...last, to: bar.to };
    } else {
      merged.push(bar);
    }
  }
  return merged;
}

function milestonesOf(steps: readonly PlanGanttStep[]): PlanReportGanttMilestone[] {
  const milestones: PlanReportGanttMilestone[] = [];
  steps.forEach((step, photo) => {
    if (step.milestone !== null) milestones.push({ photo, kind: step.milestone });
  });
  return milestones;
}

function buildRow(radar: PlanGanttInput["radars"][number], photoCount: number): PlanReportGanttRow {
  if (radar.steps.length !== photoCount) {
    throw new RangeError(`«${radar.label}» tiene ${radar.steps.length} pasos para ${photoCount} períodos.`);
  }
  return {
    label: radar.label,
    color: radar.color,
    bars: mergeBars(rawBars(radar.steps)),
    milestones: milestonesOf(radar.steps),
  };
}

function ganttNote(periods: PlanGanttInput["periods"], days: readonly number[] | null): string {
  if (periods.length < 2) return GANTT_NOTE_SINGLE;
  if (!days) return GANTT_NOTE_UNIFORM;
  return ganttNoteDates(periods[0]!.date, periods[periods.length - 1]!.date);
}

export function buildPlanGantt(input: PlanGanttInput): PlanReportGantt {
  const days = increasingDays(input.periods);
  return {
    scale: days ? "dates" : "uniform",
    note: ganttNote(input.periods, days),
    photos: buildPhotos(input.periods, days),
    years: days ? yearMarks(days) : [],
    rows: input.radars.map((radar) => buildRow(radar, input.periods.length)),
  };
}

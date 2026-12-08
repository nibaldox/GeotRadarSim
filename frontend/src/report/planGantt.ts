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
  /** «E 1 591,3 · N 1 200,0» si el equipo está instalado en una posición finita; si no, `null` o ausente. */
  readonly where?: string | null;
  /** Estado de la posición («Minada») si el equipo está instalado y no operativo; si no, `null` o ausente. */
  readonly statusText?: string | null;
  /** Motivo corto de la reubicación, solo en el paso `relocate`; si no, `null` o ausente. */
  readonly reason?: string | null;
  /** Cota de instalación (`installGroundZ`) si el equipo está instalado y es finita; si no, `null` o ausente. */
  readonly cota?: number | null;
  /** Solo en el paso `relocate`: estado de la posición que se deja («Minada») si ya no servía; si no, `null`. */
  readonly leftStatus?: string | null;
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
  /** Las coordenadas del primer paso del tramo; `null` si no las hay. */
  readonly where: string | null;
  /** El estado de la posición del primer paso; solo lo tienen las barras tenues, en las demás es `null`. */
  readonly statusText: string | null;
}
export interface PlanReportGanttMilestone {
  readonly photo: number;
  readonly kind: PlanGanttMilestoneKind;
  /** El motivo corto del paso; solo es distinto de `null` en `relocate`. */
  readonly reason: string | null;
  /** Las coordenadas del paso («E 1 591,3 · N 1 200,0»); solo en `install` y `relocate`, y `null` si no hay. */
  readonly where: string | null;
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

/** Filas de la carta Gantt que caben en una hoja. */
export const GANTT_ROWS_PER_PAGE = 10;
export interface PlanReportGanttTeam {
  readonly label: string;
  readonly color: string;
}
/** Una barra en la fila de una ubicación: un equipo que la ocupa entre dos fotos. */
export interface PlanReportGanttStay {
  /** Índice en `teams`. */
  readonly team: number;
  readonly from: number;
  readonly to: number;
  readonly muted: boolean;
  readonly statusText: string | null;
  /** «12 meses», «1 mes», «20 días»; `null` en la escala «uniform». */
  readonly duration: string | null;
}
export interface PlanReportGanttMark {
  readonly team: number;
  readonly photo: number;
  readonly kind: PlanGanttMilestoneKind;
}
/** Ubicación que ya no sirve desde una foto: «Minada desde Año 1» y su forma corta «Minada». */
export interface PlanReportGanttFate {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly short: string;
}
/** Hueco entre dos ocupaciones de una ubicación. */
export interface PlanReportGanttFree {
  readonly from: number;
  readonly to: number;
}
export interface PlanReportGanttLocation {
  /** «Cota 964 m»; `null` si la primera estadía no tiene cota. */
  readonly name: string | null;
  /** «E 2 093,3 · N 1 732,0»; `null` si el equipo no tiene posición finita. */
  readonly where: string | null;
  readonly stays: readonly PlanReportGanttStay[];
  readonly marks: readonly PlanReportGanttMark[];
  readonly fates: readonly PlanReportGanttFate[];
  readonly free: readonly PlanReportGanttFree[];
}
/** Un traslado: de la fila que el equipo deja a la que ocupa desde `photo`. */
export interface PlanReportGanttMove {
  readonly team: number;
  readonly photo: number;
  readonly from: number;
  readonly to: number;
  readonly reason: string | null;
}
export interface PlanReportGantt {
  readonly scale: "dates" | "uniform";
  readonly note: string;
  readonly photos: readonly PlanReportGanttPhoto[];
  /** `[]` en la escala «uniform». */
  readonly years: readonly PlanReportGanttYear[];
  readonly rows: readonly PlanReportGanttRow[];
  readonly teams: readonly PlanReportGanttTeam[];
  /** Las filas de la carta: una por ubicación. */
  readonly locations: readonly PlanReportGanttLocation[];
  readonly moves: readonly PlanReportGanttMove[];
  /** `max(1, ceil(locations.length / GANTT_ROWS_PER_PAGE))`. */
  readonly pages: number;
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
    if (step.installed && i < steps.length - 1) {
      const muted = !step.operational;
      const statusText = muted ? step.statusText ?? null : null;
      bars.push({ from: i, to: i + 1, position, muted, where: step.where ?? null, statusText });
    }
  });
  return bars;
}

/** Funde los tramos contiguos con igual posición, estado tenue, texto de estado y coordenadas. */
function mergeBars(bars: readonly PlanReportGanttBar[]): PlanReportGanttBar[] {
  const merged: PlanReportGanttBar[] = [];
  for (const bar of bars) {
    const last = merged[merged.length - 1];
    const same = last && last.to === bar.from && last.position === bar.position && last.muted === bar.muted
      && last.statusText === bar.statusText && last.where === bar.where;
    if (last && same) {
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
    if (step.milestone === null) return;
    const placed = step.milestone === "install" || step.milestone === "relocate";
    const where = placed ? step.where ?? null : null;
    milestones.push({ photo, kind: step.milestone, reason: step.reason ?? null, where });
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

// ---- Ubicaciones (paquete U) ----

/** Un tramo continuo de un equipo instalado en una misma posición; `to === from` si empieza en la última foto. */
interface Stay {
  readonly team: number;
  readonly from: number;
  /** La foto en que el equipo llega a otra posición o se retira; la última foto si sigue instalado. */
  to: number;
  readonly where: string | null;
  readonly cota: number | null;
  readonly entry: PlanGanttMilestoneKind | null;
  /** Estado de la posición que deja al salir de esta estadía y motivo del traslado; solo si salió con `relocate`. */
  leftStatus: string | null;
  exit: "relocate" | "install" | "retire" | "out" | "end";
  reason: string | null;
}

/** Cómo termina una estadía en el paso que la cierra. */
function exitOf(step: PlanGanttStep): Stay["exit"] {
  if (step.installed) return step.milestone === "relocate" ? "relocate" : "install";
  return step.milestone === "retire" ? "retire" : "out";
}

/** Las estadías de un equipo, en orden de tiempo. Un paso instalado sin hito previo abre la estadía. */
function staysOf(team: number, steps: readonly PlanGanttStep[]): Stay[] {
  const stays: Stay[] = [];
  let open: Stay | null = null;
  const last = steps.length - 1;
  steps.forEach((step, i) => {
    const opens = step.installed && (isNewPosition(step) || open === null);
    if (open && (opens || !step.installed)) {
      open.to = i;
      open.exit = exitOf(step);
      if (step.milestone === "relocate") {
        open.leftStatus = step.leftStatus ?? null;
        open.reason = step.reason ?? null;
      }
      open = null;
    }
    if (!opens) return;
    open = {
      team, from: i, to: last, where: step.where ?? null, cota: finiteOrNull(step.cota), entry: step.milestone,
      leftStatus: null, exit: "end", reason: null,
    };
    stays.push(open);
  });
  return stays;
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const DAYS_PER_MONTH = 30.4375;
/** «12 meses», «1 mes», «20 días»: meses de 30,4375 días y, si no llega a uno, días. */
function durationText(days: number): string {
  const months = Math.round(days / DAYS_PER_MONTH);
  if (months >= 1) return months === 1 ? "1 mes" : `${months} meses`;
  return days === 1 ? "1 día" : `${days} días`;
}

const groupThousands = (n: number): string =>
  `${n < 0 ? "-" : ""}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")}`;
/** «Cota 964 m», con espacio duro como separador de miles («Cota 1 010 m»). */
const cotaName = (cota: number | null): string | null =>
  cota === null ? null : `Cota ${groupThousands(Math.round(cota) + 0)} m`;

/** Las barras de una estadía: un tramo por par de fotos vecinas, fundidos si tienen el mismo estado. */
function stayBars(
  stay: Stay, steps: readonly PlanGanttStep[], days: readonly number[] | null,
): PlanReportGanttStay[] {
  const bars: PlanReportGanttStay[] = [];
  for (let i = stay.from; i < stay.to; i++) {
    const step = steps[i]!;
    const muted = !step.operational;
    const statusText = muted ? step.statusText ?? null : null;
    const prev = bars[bars.length - 1];
    if (prev && prev.muted === muted && prev.statusText === statusText) bars[bars.length - 1] = { ...prev, to: i + 1 };
    else bars.push({ team: stay.team, from: i, to: i + 1, muted, statusText, duration: null });
  }
  return bars.map((bar) => ({
    ...bar, duration: days ? durationText(days[bar.to]! - days[bar.from]!) : null,
  }));
}

/** El índice de fila de cada estadía: por equipo del plan y, dentro de él, por tiempo; `where` nulo no se comparte. */
function assignRows(stays: readonly (readonly Stay[])[]): { rows: Map<Stay, number>; count: number } {
  const rows = new Map<Stay, number>();
  const byWhere = new Map<string, number>();
  let count = 0;
  for (const own of stays) {
    for (const stay of own) {
      const known = stay.where === null ? undefined : byWhere.get(stay.where);
      if (known !== undefined) {
        rows.set(stay, known);
        continue;
      }
      rows.set(stay, count);
      if (stay.where !== null) byWhere.set(stay.where, count);
      count++;
    }
  }
  return { rows, count };
}

interface MutableLocation {
  name: string | null;
  where: string | null;
  stays: PlanReportGanttStay[];
  marks: PlanReportGanttMark[];
  fates: PlanReportGanttFate[];
  free: PlanReportGanttFree[];
  /** Las estadías de la fila (con y sin barra), para el hueco y la marca. */
  spans: Stay[];
}

/** La marca de ubicación que ya no sirve: de la foto del traslado al inicio de la siguiente estadía de esa fila. */
function fateOf(
  loc: MutableLocation, stay: Stay, photos: PlanGanttInput["periods"],
): PlanReportGanttFate | null {
  if (stay.exit !== "relocate" || stay.leftStatus === null) return null;
  const at = stay.to;
  // Una estadía de otro equipo que ya ocupa la fila en esa foto, o que llega en ella, no deja tramo.
  const busy = loc.spans.some((other) => other !== stay && other.from <= at && at < Math.max(other.to, other.from + 1));
  if (busy) return null;
  const next = loc.spans.filter((other) => other.from > at).map((other) => other.from);
  const to = next.length ? Math.min(...next) : photos.length - 1;
  if (to <= at) return null;
  return { from: at, to, text: `${stay.leftStatus} desde ${photos[at]!.name}`, short: stay.leftStatus };
}

/** Los huecos entre una estadía y la siguiente de la fila que ninguna marca de ubicación que ya no sirve cubre. */
function freeOf(loc: MutableLocation): PlanReportGanttFree[] {
  const spans = [...loc.spans].sort((a, b) => a.from - b.from);
  const free: PlanReportGanttFree[] = [];
  let end = spans.length ? spans[0]!.to : 0;
  for (const span of spans.slice(1)) {
    if (span.from > end) {
      let cursor = end;
      const covers = loc.fates.filter((fate) => fate.to > end && fate.from < span.from).sort((a, b) => a.from - b.from);
      for (const fate of covers) {
        if (fate.from > cursor) free.push({ from: cursor, to: fate.from });
        cursor = Math.max(cursor, fate.to);
      }
      if (cursor < span.from) free.push({ from: cursor, to: span.from });
    }
    end = Math.max(end, span.to);
  }
  return free;
}

/** Las filas por ubicación, los traslados y las hojas (DESIGN §3). */
function buildLocations(
  input: PlanGanttInput, days: readonly number[] | null,
): Pick<PlanReportGantt, "teams" | "locations" | "moves" | "pages"> {
  const stays = input.radars.map((radar, k) => staysOf(k, radar.steps));
  const { rows, count } = assignRows(stays);
  const locations: MutableLocation[] = Array.from({ length: count }, () => ({
    name: null, where: null, stays: [], marks: [], fates: [], free: [], spans: [],
  }));
  const named = new Set<number>();
  const moves: PlanReportGanttMove[] = [];
  stays.forEach((own, k) => {
    own.forEach((stay, n) => {
      const row = rows.get(stay)!;
      const loc = locations[row]!;
      if (!named.has(row)) {
        named.add(row);
        loc.name = cotaName(stay.cota);
        loc.where = stay.where;
      }
      loc.spans.push(stay);
      loc.stays.push(...stayBars(stay, input.radars[k]!.steps, days));
      if (stay.entry !== null) loc.marks.push({ team: k, photo: stay.from, kind: stay.entry });
      const previous = own[n - 1];
      if (stay.entry === "relocate" && previous && previous.to === stay.from) {
        moves.push({ team: k, photo: stay.from, from: rows.get(previous)!, to: row, reason: previous.reason });
      }
      if (stay.exit === "retire") loc.marks.push({ team: k, photo: stay.to, kind: "retire" });
    });
    input.radars[k]!.steps.forEach((step, photo) => {
      if (step.milestone !== "pending") return;
      const stay = own.find((s) => s.from <= photo && photo < Math.max(s.to, s.from + 1));
      if (stay) locations[rows.get(stay)!]!.marks.push({ team: k, photo, kind: "pending" });
    });
  });
  for (const loc of locations) {
    loc.marks.sort((a, b) => a.photo - b.photo);
    loc.stays.sort((a, b) => a.from - b.from);
  }
  stays.forEach((own) => own.forEach((stay) => {
    const loc = locations[rows.get(stay)!]!;
    const fate = fateOf(loc, stay, input.periods);
    if (fate) loc.fates.push(fate);
  }));
  for (const loc of locations) loc.free = freeOf(loc);
  return {
    teams: input.radars.map((radar) => ({ label: radar.label, color: radar.color })),
    locations: locations.map(({ name, where, stays: bars, marks, fates, free }) => ({
      name, where, stays: bars, marks, fates, free,
    })),
    moves: moves.sort((a, b) => a.photo - b.photo || a.team - b.team),
    pages: ganttPagesFor(count),
  };
}

/** Páginas de la carta para `rows` filas: `max(1, ceil(rows / GANTT_ROWS_PER_PAGE))`. */
export const ganttPagesFor = (rows: number): number => Math.max(1, Math.ceil(rows / GANTT_ROWS_PER_PAGE));

/** Las filas `[desde, hasta)` de cada hoja: parejo, y las primeras llevan la fila extra (25 filas dan 9, 8 y 8). */
export function ganttPageSlices(rows: number, pages: number): [number, number][] {
  const base = Math.floor(rows / pages);
  const extra = rows % pages;
  const slices: [number, number][] = [];
  let start = 0;
  for (let page = 0; page < pages; page++) {
    const size = base + (page < extra ? 1 : 0);
    slices.push([start, start + size]);
    start += size;
  }
  return slices;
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
    ...buildLocations(input, days),
  };
}

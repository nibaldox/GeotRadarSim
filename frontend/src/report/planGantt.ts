/**
 * Modelo puro de la carta Gantt del PDF «Plan de monitoreo» (DESIGN §3 y §4).
 *
 * No importa jsPDF, el store ni ningún Worker. Recibe, por equipo y período, lo que `buildTimeline` ya clasificó
 * (instalado, operativo, hito, ubicación) y devuelve fotos, años, filas por ubicación, traslados y hojas listos para
 * dibujar (paquete U: una fila por ubicación, no por equipo).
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
export interface PlanReportGanttYear {
  readonly at: number;
  readonly label: string;
}

/** Filas de la carta Gantt que caben en una hoja: con 9 el motivo de un traslado cabe en la fila (X5). */
export const GANTT_ROWS_PER_PAGE = 9;
/** Entre dos hitos de una misma foto y fila hay 0,4 mm entre bordes (V4). */
export const GANTT_MARK_GAP = 0.4;
/**
 * Con fotos tan juntas que los hitos no caben a su tamaño, se achican hasta este lado en mm (X10), siempre que dejen
 * `GANTT_MARK_CLEARANCE_SHRUNK` mm libres con los hitos de las fotos vecinas de su fila.
 */
export const GANTT_MARK_MIN_SHRUNK = 2.4;
export const GANTT_MARK_CLEARANCE_SHRUNK = 0.3;
/**
 * La menor distancia en mm entre fotos vecinas con la que un grupo de `extra + 1` hitos en una misma foto y fila
 * cabe achicado al mínimo con su holgura; con menos, la carta admite que los hitos se toquen.
 */
export const ganttMarkRoom = (extra: number): number => (
  GANTT_MARK_MIN_SHRUNK * (1 + extra) + GANTT_MARK_GAP * extra + GANTT_MARK_CLEARANCE_SHRUNK);
/** Ancho de la punta de una flecha de traslado, en mm (el de su base). */
export const GANTT_HEAD_WIDTH = 2;
/**
 * Lo que ocupa la punta de una flecha para los textos, a cada lado de su eje: la mitad de su ancho y 0,3 mm de aire
 * (Y1). El texto de un traslado con rótulo se ancla a esta distancia del eje de su flecha, más el relleno de su parche.
 */
export const GANTT_HEAD_CLEAR = GANTT_HEAD_WIDTH / 2 + 0.3;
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
/**
 * Ubicación que se dejó porque ya no servía: «Minada en Año 1» y su forma corta «Minada». El rayado va de `from` (la
 * foto del traslado) a `to`; el texto lleva la foto `since` en que dejó de servir.
 */
export interface PlanReportGanttFate {
  readonly from: number;
  readonly to: number;
  readonly since: number;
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
  /** La primera foto de la racha en que esa posición ya no servía, contada hacia atrás desde el traslado (X1). */
  since: number;
  exit: "relocate" | "install" | "retire" | "out" | "end";
  reason: string | null;
}

/** Cómo termina una estadía en el paso que la cierra. */
function exitOf(step: PlanGanttStep): Stay["exit"] {
  if (step.installed) return step.milestone === "relocate" ? "relocate" : "install";
  return step.milestone === "retire" ? "retire" : "out";
}

/**
 * La primera foto en que la posición que deja la estadía dejó de servir: se cuenta hacia atrás desde el traslado,
 * dentro de la estadía, mientras el paso no sea operativo y diga el mismo estado que `leftStatus`. Sin racha, la foto
 * del traslado.
 */
function brokenSince(steps: readonly PlanGanttStep[], stay: Stay, status: string): number {
  let since = stay.to;
  for (let i = stay.to - 1; i >= stay.from; i--) {
    const step = steps[i]!;
    if (step.operational || step.statusText !== status) break;
    since = i;
  }
  return since;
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
        open.since = open.leftStatus === null ? i : brokenSince(steps, open, open.leftStatus);
      }
      open = null;
    }
    if (!opens) return;
    open = {
      team, from: i, to: last, where: step.where ?? null, cota: finiteOrNull(step.cota), entry: step.milestone,
      leftStatus: null, since: i, exit: "end", reason: null,
    };
    stays.push(open);
  });
  return stays;
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const DAYS_PER_MONTH = 30.4375;
/** Menos de este número de días se dice en días; desde él, en meses. */
const MONTH_FROM_DAYS = 30;
/** «20 días» o «1 día» con menos de 30 días; si no, «12 meses» o «1 mes» (meses de 30,4375 días, al menos 1). */
function durationText(days: number): string {
  if (days < MONTH_FROM_DAYS) return days === 1 ? "1 día" : `${days} días`;
  const months = Math.max(1, Math.round(days / DAYS_PER_MONTH));
  return months === 1 ? "1 mes" : `${months} meses`;
}

const groupThousands = (n: number): string =>
  `${n < 0 ? "-" : ""}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")}`;
/** La cota en metros enteros, como `roundTenths`: la mitad se aleja del cero y el cero no lleva signo. */
function roundCota(cota: number): number {
  const rounded = Math.sign(cota) * Math.round(Math.abs(cota));
  return rounded === 0 ? 0 : rounded;
}
/** «Cota 964 m», con espacio duro como separador de miles («Cota 1 010 m»). */
const cotaName = (cota: number | null): string | null =>
  cota === null ? null : `Cota ${groupThousands(roundCota(cota))} m`;
/** Cómo se dice en el rayado el estado que dejó de servir: «Fuera» es «Fuera del terreno». */
const FATE_PHRASE: Readonly<Record<string, string>> = { Fuera: "Fuera del terreno" };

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

/** Hasta qué foto (sin incluirla) ocupa una estadía el lugar: la última foto cuenta si el equipo sigue instalado. */
const occupiedTo = (stay: Stay): number => (stay.exit === "end" ? stay.to + 1 : stay.to);
const overlaps = (a: Stay, b: Stay): boolean => a.from < occupiedTo(b) && b.from < occupiedTo(a);

/** Una ubicación (coordenadas y cota en metros) con sus estadías, y las filas («carriles») que ocupa. */
interface Place {
  name: string | null;
  where: string | null;
  stays: Stay[];
  lanes: Stay[][];
}

/**
 * Las ubicaciones, en el orden del plan (equipo por equipo y, dentro de cada uno, por tiempo). Dos estadías con el
 * mismo `where` y la misma cota en metros comparten ubicación (otra cota en las mismas coordenadas, como pasa tras
 * minar, es otra fila); `where` nulo no se comparte. Si dos estadías de una ubicación se cruzan en el
 * tiempo, la segunda va en otra fila de la misma ubicación (otro carril), justo debajo y con el mismo nombre.
 */
function placesOf(stays: readonly (readonly Stay[])[]): Place[] {
  const places: Place[] = [];
  const byWhere = new Map<string, Place>();
  for (const own of stays) {
    for (const stay of own) {
      const level = stay.cota === null ? "sin cota" : roundCota(stay.cota);
      const key = stay.where === null ? null : `${stay.where}|${level}`;
      let place = key === null ? undefined : byWhere.get(key);
      if (!place) {
        place = { name: cotaName(stay.cota), where: stay.where, stays: [], lanes: [] };
        places.push(place);
        if (key !== null) byWhere.set(key, place);
      }
      place.stays.push(stay);
      const lane = place.lanes.find((own_) => !own_.some((other) => overlaps(stay, other)));
      if (lane) lane.push(stay);
      else place.lanes.push([stay]);
    }
  }
  return places;
}

interface MutableRow {
  name: string | null;
  where: string | null;
  stays: PlanReportGanttStay[];
  marks: PlanReportGanttMark[];
  fates: PlanReportGanttFate[];
  free: PlanReportGanttFree[];
}

/** La marca de ubicación que ya no sirve: de la foto del traslado al inicio de la siguiente estadía del lugar. */
function fateOf(place: Place, stay: Stay, photos: PlanGanttInput["periods"]): PlanReportGanttFate | null {
  if (stay.exit !== "relocate" || stay.leftStatus === null) return null;
  const at = stay.to;
  // Una estadía de otro equipo que ya ocupa el lugar en esa foto, o que llega en ella, no deja tramo.
  if (place.stays.some((other) => other !== stay && other.from <= at && at < occupiedTo(other))) return null;
  const next = place.stays.filter((other) => other.from > at).map((other) => other.from);
  const to = next.length ? Math.min(...next) : photos.length - 1;
  if (to <= at) return null;
  const phrase = FATE_PHRASE[stay.leftStatus] ?? stay.leftStatus;
  return { from: at, to, since: stay.since, text: `${phrase} en ${photos[stay.since]!.name}`, short: stay.leftStatus };
}

/** Los huecos entre una estadía y la siguiente del lugar que ninguna marca de ubicación que ya no sirve cubre. */
function freeOf(place: Place, fates: readonly PlanReportGanttFate[]): PlanReportGanttFree[] {
  const spans = [...place.stays].sort((a, b) => a.from - b.from);
  const free: PlanReportGanttFree[] = [];
  let end = spans.length ? spans[0]!.to : 0;
  for (const span of spans.slice(1)) {
    if (span.from > end) {
      let cursor = end;
      const covers = fates.filter((fate) => fate.to > end && fate.from < span.from).sort((a, b) => a.from - b.from);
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
  for (const radar of input.radars) {
    if (radar.steps.length !== input.periods.length) {
      throw new RangeError(`«${radar.label}» tiene ${radar.steps.length} pasos para ${input.periods.length} períodos.`);
    }
  }
  const stays = input.radars.map((radar, k) => staysOf(k, radar.steps));
  const places = placesOf(stays);
  const rows: MutableRow[] = [];
  const rowOf = new Map<Stay, number>();
  const firstRow = new Map<Place, number>();
  for (const place of places) {
    firstRow.set(place, rows.length);
    place.lanes.forEach((lane) => {
      lane.forEach((stay) => rowOf.set(stay, rows.length));
      rows.push({ name: place.name, where: place.where, stays: [], marks: [], fates: [], free: [] });
    });
  }
  const moves: PlanReportGanttMove[] = [];
  stays.forEach((own, k) => {
    own.forEach((stay, n) => {
      const row = rows[rowOf.get(stay)!]!;
      row.stays.push(...stayBars(stay, input.radars[k]!.steps, days));
      if (stay.entry !== null) row.marks.push({ team: k, photo: stay.from, kind: stay.entry });
      const previous = own[n - 1];
      if (stay.entry === "relocate" && previous && previous.to === stay.from) {
        moves.push({
          team: k, photo: stay.from, from: rowOf.get(previous)!, to: rowOf.get(stay)!, reason: previous.reason,
        });
      }
      if (stay.exit === "retire") row.marks.push({ team: k, photo: stay.to, kind: "retire" });
    });
    input.radars[k]!.steps.forEach((step, photo) => {
      if (step.milestone !== "pending") return;
      const stay = own.find((s) => s.from <= photo && (photo < s.to || s.exit === "end" || photo === s.from));
      if (stay) rows[rowOf.get(stay)!]!.marks.push({ team: k, photo, kind: "pending" });
    });
  });
  for (const row of rows) {
    row.marks.sort((a, b) => a.photo - b.photo);
    row.stays.sort((a, b) => a.from - b.from);
  }
  for (const place of places) {
    const fates: PlanReportGanttFate[] = [];
    for (const stay of place.stays) {
      const fate = fateOf(place, stay, input.periods);
      if (!fate) continue;
      fates.push(fate);
      rows[rowOf.get(stay)!]!.fates.push(fate);
    }
    rows[firstRow.get(place)!]!.free = freeOf(place, fates);
  }
  return {
    teams: input.radars.map((radar) => ({ label: radar.label, color: radar.color })),
    locations: rows,
    moves: moves.sort((a, b) => a.photo - b.photo || a.team - b.team),
    pages: ganttPagesFor(rows.length),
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
    ...buildLocations(input, days),
  };
}

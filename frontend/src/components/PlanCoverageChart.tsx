/**
 * PlanCoverageChart — gráfico «Cobertura por período» de la pestaña Plan (DESIGN §3).
 *
 * Una columna por período, en el orden del plan, con la cobertura útil de la red (unión de los equipos, igual que la
 * fila del período y su detalle). La escala parte de 0. Un clic es «Ver período»: el mismo camino que la barra de
 * períodos del visor (`useViewPeriodRequest` y `ViewConfirm` de `PlanPeriodBar.tsx`). No lee ni escribe nada fuera del
 * store del plan; el componente no se monta aquí, lo coloca el panel.
 *
 * Las etiquetas no se miden en el navegador: el texto más ancho de cifras y de nombres se estima por sus caracteres,
 * se redondea a un «cubo» y el CSS (`@container`, una regla por cantidad de períodos y cubo) decide si caben todas.
 */
import { useState } from "react";
import { planPeriodUnion, planViewedPeriod, usePlanStore } from "../store/planStore";
import type { Plan, PlanPeriod, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain } from "../types/plan";
import { formatPlanHa, formatPlanPct } from "../report/planReport";
import { ViewConfirm, useViewPeriodRequest } from "./PlanPeriodBar";
import "./PlanCoverageChart.css";

/** Alto útil de las barras (px). */
const BAR_MAX_PX = 56;
/** Separación entre columnas (px); la misma en el gráfico y en la fila de nombres. */
export const COLUMN_GAP_PX = 3;
/** Holgura que se reserva a cada nombre dentro de su columna (px). */
export const NAME_PAD_PX = 4;
/** Cubos de ancho (px) de la cifra más ancha y del nombre más ancho; el CSS tiene una regla por cubo. */
export const FIG_BUCKETS: readonly number[] = [18, 19, 26, 34];
export const NAME_BUCKETS: readonly number[] = [32, 44, 56, 72, 80, 96, 128, 176];
const LABEL_FONT_PX = 10.5;
const NO_FIGURE = "—";

type ColumnState = "calculated" | "pending" | "none";
type TerrainMap = ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
type ResultMap = ReadonlyMap<PlanPeriodId, PlanPeriodResult>;

/**
 * Ancho relativo (em) de un carácter: tabla a mano, tomada de las medidas de la fuente del proyecto (Outfit, pesos
 * 400 y 600, a 10,5 px) y redondeada hacia arriba. Sobre-estima a propósito (un cubo de más solo reduce las etiquetas
 * a las de los extremos; uno de menos las recortaría); `PlanCoverageChart.test.tsx` fija con los anchos medidos que
 * nunca queda por debajo del real.
 */
function charEm(char: string): number {
  if (/[0-9]/u.test(char)) return 0.68;
  if (/[ .,:;'!|il]/u.test(char)) return 0.34;
  if (/[fjrt1]/u.test(char)) return 0.42;
  if (/[mw]/u.test(char)) return 0.92;
  if (/[MW]/u.test(char)) return 0.98;
  if (/[@#%&]/u.test(char)) return 0.86;
  if (/[OQGDCÓÒÔÕÖÇØ]/u.test(char)) return 0.84;
  if (/[A-ZÁÉÍÚÑ]/u.test(char)) return 0.74;
  if (char === NO_FIGURE) return 1;
  if (/\p{Extended_Pictographic}/u.test(char)) return 1.4;
  if (/[Ææ]/u.test(char)) return 1;
  if (char.codePointAt(0)! > 0xff) return 1.15;
  return /[\u0020-\u007e]/u.test(char) ? 0.62 : 0.8;
}

/** Ancho estimado en px (a 10,5 px) de una etiqueta: suma por carácter, sin medir el DOM; 0 si no hay texto. */
export function estimateLabelWidth(text: string): number {
  let em = 0;
  for (const char of text) em += charEm(char);
  return em === 0 ? 0 : Math.ceil(em * LABEL_FONT_PX) + 1;
}

/** Primer cubo que contiene el ancho; «max» si ninguno (la etiqueta nunca cabe entera salvo en extremos). */
function bucketOf(width: number, buckets: readonly number[]): string {
  const bucket = buckets.find((size) => width <= size);
  return bucket === undefined ? "max" : String(bucket);
}

/** Cifra sin unidad: el resultado de `formatPlanPct` sin « %» (mismo redondeo). */
const figureText = (pct: number): string => formatPlanPct(pct).replace(/ %$/u, "");

/** `usefulPct` de la unión vigente del período, o null si no hay terreno, no se calculó o no es finito. */
function usefulPctOf(plan: Plan, period: PlanPeriod, terrains: TerrainMap, results: ResultMap): number | null {
  if (!terrains.has(period.id)) return null;
  const pct = planPeriodUnion(period.id, { plan, terrains, results })?.usefulPct;
  return pct !== null && pct !== undefined && Number.isFinite(pct) ? pct : null;
}

interface ChartColumn {
  readonly id: PlanPeriodId;
  readonly name: string;
  readonly state: ColumnState;
  readonly figure: string | null;
  /** Alto de la barra en px (null si no hay barra o está sin calcular). */
  readonly height: number | null;
  /** Nombre accesible y `title` del botón. */
  readonly label: string;
  /** Texto del pie cuando la columna está activa. */
  readonly foot: string;
}

function barHeight(pct: number, max: number): number {
  if (max <= 0 || pct <= 0) return 0;
  return Math.max(1, Math.round((pct / max) * BAR_MAX_PX));
}

function buildColumns(plan: Plan, terrains: TerrainMap, results: ResultMap): ChartColumn[] {
  const values = plan.periods.map((period) => usefulPctOf(plan, period, terrains, results));
  const max = Math.max(0, ...values.filter((value): value is number => value !== null));
  return plan.periods.map((period, index) => {
    const { id, name } = period;
    const pct = values[index] ?? null;
    if (!terrains.has(id)) {
      return { id, name, state: "none", figure: null, height: null, label: `«${name}» · Sin terreno`,
        foot: `${name} · Sin terreno` };
    }
    if (pct === null) {
      return { id, name, state: "pending", figure: NO_FIGURE, height: null, label: `Ver «${name}» · Sin calcular`,
        foot: `${name} · Sin calcular` };
    }
    const area = planPeriodUnion(id, { plan, terrains, results })?.usefulAreaM2;
    return { id, name, state: "calculated", figure: figureText(pct), height: barHeight(pct, max),
      label: `Ver «${name}» · red ${formatPlanPct(pct)}`,
      foot: `${name} · red ${formatPlanPct(pct)} · área útil ${formatPlanHa(area)}` };
  });
}

/** Resumen del encabezado de la sección (§3.5). */
export function planCoverageSummary(plan: Plan, terrains: TerrainMap, results: ResultMap): string {
  const values = plan.periods
    .map((period) => usefulPctOf(plan, period, terrains, results))
    .filter((value): value is number => value !== null);
  if (values.length === 0) return "Sin calcular";
  if (values.length < plan.periods.length) return `${values.length} de ${plan.periods.length} calculados`;
  const low = formatPlanPct(Math.min(...values));
  const high = formatPlanPct(Math.max(...values));
  return low === high ? `red ${low}` : `red ${low} – ${high}`;
}

function nameClass(index: number, count: number): string {
  if (count === 1) return "is-only";
  if (index === 0) return "is-first";
  return index === count - 1 ? "is-last" : "is-mid";
}

export function PlanCoverageChart({ plan }: { plan: Plan }) {
  const terrains = usePlanStore((s) => s.terrains);
  const results = usePlanStore((s) => s.results);
  const viewedId = usePlanStore((s) => planViewedPeriod(s)?.periodId ?? null);
  const { pending, busy, request, confirm, cancel } = useViewPeriodRequest();
  const [hover, setHover] = useState<PlanPeriodId | null>(null);
  const [focus, setFocus] = useState<PlanPeriodId | null>(null);
  const columns = buildColumns(plan, terrains, results);
  const widest = (texts: readonly string[]): number => Math.max(0, ...texts.map(estimateLabelWidth));
  const figureBucket = bucketOf(widest(columns.map((column) => column.figure ?? "")), FIG_BUCKETS);
  const nameBucket = bucketOf(widest(columns.map((column) => column.name)), NAME_BUCKETS);
  const nameClassName = (id: PlanPeriodId, index: number): string =>
    `plan-cov-name ${nameClass(index, columns.length)}${viewedId === id ? " is-viewed" : ""}`;
  const active = columns.find((column) => column.id === (hover ?? focus ?? viewedId));
  return (
    <div className="plan-cov" data-count={columns.length} data-fig={figureBucket} data-name={nameBucket}>
      <div className="plan-cov-chart" role="group" aria-label="Cobertura útil de la red por período">
        {columns.map((column) => (
          <div key={column.id} className="plan-cov-cell"
            onMouseEnter={() => setHover(column.id)} onMouseLeave={() => setHover(null)}>
            <button
              type="button"
              className="plan-cov-col"
              data-state={column.state}
              aria-pressed={viewedId === column.id}
              aria-label={column.label}
              title={column.label}
              disabled={column.state === "none" || busy}
              onFocus={() => setFocus(column.id)}
              onBlur={() => setFocus(null)}
              onClick={(event) => request(column.id, event.currentTarget)}
            >
              {column.figure !== null && <span className="plan-cov-fig" aria-hidden="true">{column.figure}</span>}
              {column.state === "calculated" && (
                <span className="plan-cov-bar" data-h={column.height ?? 0} aria-hidden="true" />
              )}
              {column.state === "pending" && <span className="plan-cov-bar" data-empty="true" aria-hidden="true" />}
            </button>
          </div>
        ))}
      </div>
      <div className="plan-cov-names" aria-hidden="true">
        {columns.map((column, index) => (
          <span key={column.id} title={column.name} className={nameClassName(column.id, index)}>
            {column.name}
          </span>
        ))}
      </div>
      <div className="plan-cov-foot" title={active?.foot}>{active?.foot}</div>
      {pending !== null && <ViewConfirm key={pending} periodId={pending} onConfirm={confirm} onCancel={cancel} />}
    </div>
  );
}

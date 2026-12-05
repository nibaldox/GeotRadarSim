import { create } from "zustand";
import { planViewedPeriod, usePlanStore } from "../store/planStore";
import type { Plan } from "../types/plan";
import type { PlanPeriodId } from "../types/plan";
import { useAnalysisStore } from "../store/analysisStore";
import { planRadarStatus } from "../utils/planCalc";
import {
  analyzeViewedPeriod, entryMatches, PLAN_VIEWER_PASSTHROUGH, planViewerPreflight,
} from "./planViewerAnalysis";
import type { PlanViewerTeam } from "./planViewerAnalysis";

/** Todo el historial debe coincidir con equipos operativos del período visto. */
export function historyIsOnlyPlanCoverage(): boolean {
  const state = usePlanStore.getState();
  const viewed = planViewedPeriod(state);
  const plan = state.plan;
  const period = plan?.periods.find((item) => item.id === viewed?.periodId);
  const terrain = viewed ? state.terrains.get(viewed.periodId) : undefined;
  if (!plan || !period || !terrain) return false;
  const teams: PlanViewerTeam[] = [];
  for (const radar of plan.radars) {
    const placement = period.placements.find((item) => item.radarId === radar.id)?.placement;
    if (!placement || placement.kind !== "installed" ||
        planRadarStatus(placement, terrain, plan.minedThresholdM).status !== "OPERATIONAL") continue;
    const base = radar.params.overrides;
    teams.push({
      radarId: radar.id,
      number: radar.number,
      params: radar.params,
      overrides: {
        rangeMin: base.rangeMin ?? null, rangeMax: base.rangeMax ?? null,
        elMin: base.elMin ?? null, elMax: base.elMax ?? null,
        azCenter: placement.azCenterDeg ?? base.azCenter ?? null, azWidth: base.azWidth ?? null,
      },
      scanOverride: radar.params.scan?.overridden ? radar.params.scan.timeMin : null,
      position: { x: placement.x, y: placement.y, z: placement.installGroundZ + placement.heightAboveGroundM },
    });
  }
  return useAnalysisStore.getState().history.every((entry) =>
    Array.isArray(entry.snapshot?.radars) && teams.some((team) => entryMatches(entry, team)));
}

interface AutoState {
  periodId: PlanPeriodId | null;
  error: string | null;
  plan: Plan | null;
}

export const usePlanAutoCoverage = create<AutoState>(() => ({ periodId: null, error: null, plan: null }));

export function clearPlanAutoCoverageError(): void {
  usePlanAutoCoverage.setState({ error: null, plan: null });
}
let generation = 0;
let controller: AbortController | null = null;
let previous: Promise<void> = Promise.resolve();

/** Invalida vistas pendientes y detiene silenciosamente la corrida automática. */
export function cancelPlanAutoCoverage(): number {
  generation += 1;
  controller?.abort();
  controller = null;
  usePlanAutoCoverage.setState({ periodId: null, error: null, plan: null });
  return generation;
}

/** Corre solo para la vista y la petición que siguen vigentes. */
export async function showViewedPeriodCoverage(
  periodId: PlanPeriodId,
  request: number,
  plan: Plan | null,
): Promise<void> {
  await previous;
  const state = usePlanStore.getState();
  if (request !== generation || !plan || state.plan !== plan || planViewedPeriod(state)?.periodId !== periodId) return;
  const preflight = planViewerPreflight();
  if (!preflight.ok) {
    if (preflight.code !== "none") usePlanAutoCoverage.setState({ error: preflight.message, plan });
    return;
  }
  const abort = new AbortController();
  controller = abort;
  clearPlanAutoCoverageError();
  usePlanAutoCoverage.setState({ periodId, plan });
  const run = async (): Promise<void> => {
    try {
      const outcome = await analyzeViewedPeriod({ signal: abort.signal });
      if (request !== generation || abort.signal.aborted) return;
      if ((outcome.status === "failed" || outcome.status === "busy") && outcome.message) {
        usePlanAutoCoverage.setState({ error: outcome.message });
      }
    } finally {
      if (controller === abort) {
        controller = null;
        usePlanAutoCoverage.setState({ periodId: null });
      }
    }
  };
  previous = run().catch((error: unknown) => {
    if (request !== generation || abort.signal.aborted) return;
    const message = error instanceof Error ? error.message : "";
    const safe = PLAN_VIEWER_PASSTHROUGH.some((item) =>
      typeof item === "string" ? item === message : item.test(message));
    usePlanAutoCoverage.setState({
      error: `No se pudo completar el análisis del período.${safe ? ` ${message}` : ""}`,
    });
  });
  await previous;
}

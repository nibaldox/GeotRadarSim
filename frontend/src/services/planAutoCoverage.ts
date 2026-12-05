import { create } from "zustand";
import { planViewedPeriod, usePlanStore } from "../store/planStore";
import type { Plan } from "../types/plan";
import type { PlanPeriodId } from "../types/plan";
import { useAnalysisStore } from "../store/analysisStore";
import { analyzeViewedPeriod, planViewerPreflight, usePlanViewerRun } from "./planViewerAnalysis";

/** Solo la última cobertura del período visto puede descartarse sin confirmación. */
export function historyIsOnlyPlanCoverage(): boolean {
  const run = usePlanViewerRun.getState().run;
  const viewed = planViewedPeriod(usePlanStore.getState());
  if (!run || run.periodId !== viewed?.periodId) return false;
  const ids = new Set(run.entries.map((entry) => entry.analysisId));
  return useAnalysisStore.getState().history.every((entry) => {
    const id = entry.snapshot?.analysisId;
    return id != null && ids.has(id);
  });
}

interface AutoState {
  periodId: PlanPeriodId | null;
  error: string | null;
}

export const usePlanAutoCoverage = create<AutoState>(() => ({ periodId: null, error: null }));
let generation = 0;
let controller: AbortController | null = null;
let previous: Promise<void> = Promise.resolve();

/** Invalida vistas pendientes y detiene silenciosamente la corrida automática. */
export function cancelPlanAutoCoverage(): number {
  generation += 1;
  controller?.abort();
  controller = null;
  usePlanAutoCoverage.setState({ periodId: null, error: null });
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
    if (preflight.code !== "none") usePlanAutoCoverage.setState({ periodId, error: preflight.message });
    return;
  }
  const abort = new AbortController();
  controller = abort;
  usePlanAutoCoverage.setState({ periodId, error: null });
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
  previous = run();
  await previous;
}

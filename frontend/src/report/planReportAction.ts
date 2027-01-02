import { evaluatePlanPeriod, retainedPlanLos } from "../services/planEvaluation";
import { planEvaluationKey, planPeriodUnion, planPeriodViews, usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useVectorStore } from "../store/vectorStore";
import type { LOSResponse } from "../types/api";
import type { Plan, PlanCoverage, PlanPeriodId, PlanPeriodTerrain, PlanRadarId, PlanRadarView } from "../types/plan";
import type { QualityMetric, QualityPolicy } from "../utils/qualityMetrics";
import { metricForVisualizationMode } from "../utils/qualityReport";
import { generatePlanReportPdf } from "./planPdf";
import {
  UNCOMPUTED_PREFIX, buildPlanReportModel, planExportBlocker, planExportFilename, planReportSignature,
} from "./planReport";

export class PlanExportError extends Error {
  constructor(readonly code: "NOT_READY" | "STALE" | "FAILED", message: string) {
    super(message);
    this.name = "PlanExportError";
  }
}

const STALE_MESSAGE = "El plan cambió mientras se generaba; vuelve a intentarlo.";
const stale = (): PlanExportError => new PlanExportError("STALE", STALE_MESSAGE);

/** Cifras ya filtradas por vigencia (`planPeriodViews` y `planPeriodUnion`), tomadas de una sola vez. */
export interface PlanExportSnapshot {
  readonly plan: Plan;
  readonly terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
  readonly views: ReadonlyMap<PlanPeriodId, readonly PlanRadarView[]>;
  readonly unions: ReadonlyMap<PlanPeriodId, PlanCoverage | null>;
  readonly policy: QualityPolicy;
  readonly metric: QualityMetric;
}
export interface CapturedPlanExport {
  /** Firma de vigencia tomada al hacer clic. */
  readonly signature: string;
  /** ¿Sigue igual el plan, sus claves de evaluación, la política, la métrica y el título? */
  current(): boolean;
  /** Vuelve a leer las cifras vigentes, sin `await` de por medio; `STALE` si cambió algo. */
  refresh(): PlanExportSnapshot;
}

function liveContext(): { policy: QualityPolicy; metric: QualityMetric } {
  const { mediumMin, highMin } = useQualityPolicyStore.getState().policy;
  const metric = metricForVisualizationMode(useVectorStore.getState().visualizationMode);
  return { policy: { mediumMin, highMin }, metric };
}

function liveSignature(title: string | null): string | null {
  const { plan } = usePlanStore.getState();
  if (!plan) return null;
  const keys = new Map(plan.periods.map((period) => [period.id, planEvaluationKey(period.id)] as const));
  return planReportSignature({ plan, keys, ...liveContext(), title });
}

function liveSnapshot(): PlanExportSnapshot | null {
  const state = usePlanStore.getState();
  if (!state.plan) return null;
  const views = new Map(state.plan.periods.map((period) => [period.id, planPeriodViews(period.id, state)] as const));
  const unions = new Map(state.plan.periods.map((period) => [period.id, planPeriodUnion(period.id, state)] as const));
  return { plan: state.plan, terrains: state.terrains, views, unions, ...liveContext() };
}

const blockerOf = (snapshot: PlanExportSnapshot | null): string | null =>
  planExportBlocker(
    snapshot?.plan ?? null,
    snapshot?.terrains ?? new Map(),
    snapshot?.views ?? new Map(),
    snapshot?.unions ?? new Map(),
  );

/**
 * Captura la firma al hacer clic, calcula los períodos que faltan y devuelve cifras vigentes.
 * - Sin plan, sin equipos, sin terreno o con un cálculo en curso: `NOT_READY`, sin calcular nada.
 * - Si el plan, la política, la métrica o el título cambian tras cualquier `await`: `STALE`.
 */
export async function captureEvaluatedPlan(title: string | null): Promise<CapturedPlanExport> {
  const signature = liveSignature(title);
  const first = liveSnapshot();
  if (signature === null || !first) throw new PlanExportError("NOT_READY", "Primero crea un plan.");
  if (usePlanStore.getState().evaluation.status === "running") {
    throw new PlanExportError("NOT_READY", "Espera a que termine el cálculo del plan.");
  }
  const blocker = blockerOf(first);
  if (blocker && !blocker.startsWith(UNCOMPUTED_PREFIX)) throw new PlanExportError("NOT_READY", blocker);
  const current = (): boolean => liveSignature(title) === signature;
  const refresh = (): PlanExportSnapshot => {
    if (!current()) throw stale();
    const snapshot = liveSnapshot();
    if (!snapshot || blockerOf(snapshot)) throw stale();
    return snapshot;
  };
  if (blocker) {
    await usePlanStore.getState().evaluateAll();
    if (!current()) throw stale();
    const after = blockerOf(liveSnapshot());
    if (after) {
      // Sin cambios en el plan: o el cálculo falló (hay un mensaje) o alguien lo canceló o lo reemplazó.
      const message = usePlanStore.getState().error;
      if (message) throw new PlanExportError("NOT_READY", message);
      throw stale();
    }
  }
  return { signature, current, refresh };
}

const cleanTitle = (title: string | undefined, fallback: string): string => {
  const clean = (title ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ").trim().slice(0, 60);
  return clean || fallback;
};

export async function preparePlanReport(opts?: { title?: string }): Promise<{ blob: Blob; filename: string }> {
  const planName = usePlanStore.getState().plan?.name ?? "Plan de monitoreo";
  const title = cleanTitle(opts?.title, planName);
  const captured = await captureEvaluatedPlan(title);
  // Los mapas necesitan el LOS de cada equipo: el retenido por el canal, o se recalcula con la misma clave.
  const los = new Map<PlanPeriodId, ReadonlyMap<PlanRadarId, LOSResponse>>();
  const periods = captured.refresh().plan.periods;
  for (const [index, period] of periods.entries()) {
    const snapshot = captured.refresh();
    if (!snapshot.views.get(period.id)!.some((view) => view.status === "OPERATIONAL")) continue;
    const key = planEvaluationKey(period.id);
    const retained = key === null ? null : retainedPlanLos.get(period.id, key);
    if (retained) {
      los.set(period.id, retained.los);
      continue;
    }
    let output: Awaited<ReturnType<typeof evaluatePlanPeriod>>;
    try {
      output = await evaluatePlanPeriod({
        plan: snapshot.plan, periodId: period.id, terrain: snapshot.terrains.get(period.id)!, policy: snapshot.policy,
        metric: snapshot.metric, currentKey: () => planEvaluationKey(period.id),
        pending: periods.slice(index + 1).map(({ id }) => id),
      });
    } catch (error) {
      if (!captured.current()) throw stale();
      throw new PlanExportError("FAILED", error instanceof Error ? error.message : "No se pudo calcular el plan.");
    }
    if (!captured.current() || !output || output.result.evaluationKey !== key) throw stale();
    los.set(period.id, output.los);
  }
  const snapshot = captured.refresh();
  const now = new Date();
  let blob: Blob;
  try {
    blob = generatePlanReportPdf(buildPlanReportModel({ ...snapshot, los, title, now }));
  } catch (error) {
    console.warn("No se pudo generar el PDF del plan.", error);
    throw new PlanExportError("FAILED", "No se pudo generar el PDF del plan.");
  }
  if (!captured.current()) throw stale();
  return { blob, filename: planExportFilename(now, "pdf") };
}

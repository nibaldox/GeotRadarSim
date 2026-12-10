/**
 * PlanAnalyzeInViewer — botón «Analizar en el visor» del detalle de un período (DESIGN §14.8).
 *
 * Solo se habilita cuando ese período es el visto. Pide una confirmación en línea (sin `confirm()`), corre
 * `analyzeViewedPeriod` con progreso y «Cancelar», y muestra un aviso breve al terminar. Al desmontarse aborta la corrida
 * y no deja `setState` pendientes. Aquí también viven los lectores de la relación «Equipo n» ↔ «R n» (§14.6).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { planPeriodStatuses, planViewedPeriod, usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import type { PlanPeriodId } from "../types/plan";
import {
  analyzeViewedPeriod, planViewerConfirmationChanged, planViewerPreflight, planViewerRelations, usePlanViewerRun,
} from "../services/planViewerAnalysis";
import type { PlanViewerPreflight, PlanViewerRelation } from "../services/planViewerAnalysis";
import { cancelPlanAutoCoverage, clearPlanAutoCoverageError } from "../services/planAutoCoverage";
import { useConfirmKeys, useReturnFocus } from "./confirmFocus";
import "./PlanAnalyzeInViewer.css";

const TEXT = {
  button: "Analizar en el visor",
  notViewed: "Primero ve este período en el visor.",
  none: "No hay equipos operativos en este período.",
  ok: "Analizar",
  cancel: "Cancelar",
  stale: "El historial o el plan cambiaron; revisa lo que se hará y confirma de nuevo.",
  shownNow: "Los análisis de estos equipos ya están en el historial; se seleccionarán en el visor sin calcular.",
} as const;

const count = (n: number, one: string, many: string): string => (n === 1 ? one : many);
/** analyze.confirm (la forma singular solo cambia número y verbo). La sección Radar queda con el último equipo corrido. */
function confirmText(plan: PlanViewerPreflight): string {
  if (plan.alreadyShown) return TEXT.shownNow;
  const n = plan.teams.length;
  const last = plan.teams[n - 1]!.number;
  return n === 1
    ? `Se calculará 1 equipo con el análisis normal; quedará en el historial y la sección Radar quedará con el Equipo ${last}.`
    : `Se calcularán ${n} equipos con el análisis normal; quedarán en el historial y la sección Radar quedará con el Equipo ${last}.`;
}
const skippedText = (plan: PlanViewerPreflight): string =>
  `No se analiza: ${plan.skipped.map((s) => `Equipo ${s.number}: ${s.text}`).join("; ")}`;
const displaceText = (n: number): string =>
  `Se ${count(n, "descartará", "descartarán")} ${n} ${count(n, "análisis antiguo", "análisis antiguos")} del historial.`;
/** analyze.relation: `title` de la fila del equipo y línea de su detalle. */
export const relationText = (number: number): string => `En el visor: R ${number}`;

/** La relación «Equipo n» ↔ «R n» (y qué equipos están seleccionados en el visor) mientras la corrida esté completa y vigente. */
export function usePlanViewerRelations(): readonly PlanViewerRelation[] {
  const run = usePlanViewerRun((s) => s.run);
  const history = useAnalysisStore((s) => s.history);
  const analysisKey = useAnalysisStore((s) => s.terrainKey);
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const terrainKey = useTerrainStore((s) => s.terrainKey);
  const policy = useQualityPolicyStore((s) => s.policy);
  const mode = useVectorStore((s) => s.visualizationMode);
  // Las dependencias son las lecturas que hace `planViewerRelations` (que se evalúa sobre el estado vivo de los stores).
  return useMemo(() => planViewerRelations(), [run, history, analysisKey, viewed, plan, terrains, terrainKey, policy, mode]);
}

type Notice = { kind: "info" | "error"; text: string };

export function PlanAnalyzeInViewer({ periodId }: { periodId: PlanPeriodId }) {
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const running = usePlanViewerRun((s) => s.running);
  const done = usePlanViewerRun((s) => s.done);
  const total = usePlanViewerRun((s) => s.total);
  const currentNumber = usePlanViewerRun((s) => s.currentNumber);
  const [confirming, setConfirming] = useState<PlanViewerPreflight | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stale, setStale] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const confirmOpen = confirming !== null && !running;
  const markReturn = useReturnFocus(confirmOpen, openerRef, running);
  const cancelConfirm = useCallback(() => {
    markReturn();
    setConfirming(null);
    setStale(false);
  }, [markReturn]);
  useConfirmKeys(confirmOpen, confirmRef, cancelConfirm);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);
  // El aviso habla de lo que hay en el visor: si cambia el período visto, ya no corresponde.
  const viewedKey = viewed ? `${viewed.periodId}:${viewed.terrainKey.epoch}` : null;
  useEffect(() => { setNotice(null); setConfirming(null); setStale(false); }, [viewedKey]);

  const isViewed = viewed?.periodId === periodId;
  const hasTeams = !!plan && planPeriodStatuses(periodId, { plan, terrains }).includes("OPERATIONAL");
  const reason = !isViewed ? TEXT.notViewed : !hasTeams ? TEXT.none : undefined;
  const periodName = plan?.periods.find((p) => p.id === periodId)?.name ?? "";

  const start = async (): Promise<void> => {
    clearPlanAutoCoverageError();
    setConfirming(null);
    setStale(false);
    setNotice(null);
    const abort = new AbortController();
    controller.current = abort;
    const outcome = await analyzeViewedPeriod({ signal: abort.signal });
    if (controller.current === abort) controller.current = null;
    if (!mounted.current) return;
    if (outcome.status === "published") {
      const k = outcome.run?.entries.length ?? 0;
      setNotice({ kind: "info", text: `Cobertura de «${periodName}» en el visor: ${k} ${count(k, "equipo", "equipos")}.` });
    } else if (outcome.message) {
      const info = outcome.status === "already_shown" || outcome.status === "cancelled";
      setNotice({ kind: info ? "info" : "error", text: outcome.message });
    }
  };

  const request = (): void => {
    setNotice(null);
    setStale(false);
    const pre = planViewerPreflight();
    if (!pre.ok) setNotice({ kind: "error", text: pre.message });
    else if (pre.plan.alreadyShown) void start(); // nada se corre ni se descarta: solo se selecciona, sin confirmación
    else setConfirming(pre.plan);
  };

  /** «Analizar» de la confirmación (A-01): solo corre lo mostrado; si el preflight cambió, se vuelve a pintar. */
  const confirm = (): void => {
    if (!confirming) return;
    const pre = planViewerPreflight();
    if (!pre.ok) {
      markReturn();
      setConfirming(null);
      setStale(false);
      setNotice({ kind: "error", text: pre.message });
    } else if (planViewerConfirmationChanged(confirming, pre.plan)) {
      setConfirming(pre.plan);
      setStale(true);
    } else {
      markReturn();
      void start();
    }
  };

  return (
    <div className="plan-analyze">
      <div className="plan-analyze-row field-row">
        <button type="button" className="btn-compact" ref={openerRef} disabled={!!reason || running} title={reason} onClick={request}>
          {TEXT.button}
        </button>
      </div>
      {confirming && !running && (
        <div className="plan-analyze-confirm" role="group" aria-label="Confirmar análisis del período">
          {stale && <div className="plan-analyze-stale field-row" role="status">{TEXT.stale}</div>}
          <span className="plan-analyze-confirm-text">{confirmText(confirming)}</span>
          {confirming.skipped.length > 0 && (
            <span className="plan-analyze-confirm-skipped" title={skippedText(confirming)}>{skippedText(confirming)}</span>
          )}
          {confirming.discard > 0 && <span className="plan-analyze-confirm-text">{displaceText(confirming.discard)}</span>}
          <span className="plan-analyze-confirm-actions">
            <button type="button" className="btn-compact primary" ref={confirmRef} onClick={confirm}>{TEXT.ok}</button>
            <button type="button" className="btn-compact" onClick={cancelConfirm}>{TEXT.cancel}</button>
          </span>
        </div>
      )}
      {running && (
        <div className="plan-analyze-progress field-row" role="status" aria-live="polite">
          <span className="plan-analyze-progress-text">
            {`Analizando Equipo ${currentNumber ?? ""} (${Math.min(done + 1, Math.max(total, 1))} de ${Math.max(total, 1)})…`}
          </span>
          <button type="button" className="btn-compact" onClick={() => {
            controller.current?.abort();
            cancelPlanAutoCoverage();
          }}>{TEXT.cancel}</button>
        </div>
      )}
      {notice && (
        <div className={notice.kind === "error" ? "plan-analyze-notice plan-analyze-error" : "plan-analyze-notice"}
          role={notice.kind === "error" ? "alert" : "status"}>
          {notice.text}
        </div>
      )}
    </div>
  );
}

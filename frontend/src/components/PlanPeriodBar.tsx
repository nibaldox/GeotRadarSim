/**
 * PlanPeriodBar — selector de período sobre el visor (DESIGN §8.1).
 *
 * Visible solo con un plan que tenga al menos un terreno cargado. Botones segmentados con el nombre del período
 * (con elipsis y el nombre completo en `title`); el período que se ve lleva `aria-pressed="true"`. Un clic es «Ver
 * período»: activa el terreno de ese período en el visor y, si el historial no está vacío, pide antes una
 * confirmación en línea (D16), porque ver otro terreno borra el historial.
 */
import { useCallback, useState } from "react";
import { useAnalysisStore } from "../store/analysisStore";
import { planViewedPeriod, usePlanStore } from "../store/planStore";
import type { PlanPeriodId } from "../types/plan";
import "./PlanningPanel.css";

/** Pide ver un período: confirma en línea cuando hay historial y lo activa por el store. */
export function useViewPeriodRequest() {
  const [pending, setPending] = useState<PlanPeriodId | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (id: PlanPeriodId) => {
    setBusy(true);
    try {
      await usePlanStore.getState().viewPeriod(id);
    } finally {
      setBusy(false);
    }
  }, []);

  const request = useCallback((id: PlanPeriodId) => {
    if (planViewedPeriod(usePlanStore.getState())?.periodId === id) {
      setPending(null);
    } else if (useAnalysisStore.getState().history.length > 0) {
      setPending(id);
    } else {
      setPending(null);
      void run(id);
    }
  }, [run]);

  const confirm = useCallback(() => {
    if (pending === null) return;
    const id = pending;
    setPending(null);
    void run(id);
  }, [pending, run]);

  const cancel = useCallback(() => setPending(null), []);
  return { pending, busy, request, confirm, cancel };
}

/** Fila de confirmación en línea de «Ver período» (sin `confirm()` nativo). */
export function ViewConfirm({ periodId, onConfirm, onCancel }: {
  periodId: PlanPeriodId; onConfirm: () => void; onCancel: () => void;
}) {
  const name = usePlanStore((s) => s.plan?.periods.find((p) => p.id === periodId)?.name);
  if (name === undefined) return null;
  return (
    <div className="plan-confirm" role="group" aria-label="Confirmar cambio de terreno">
      <span className="plan-confirm-text">{`Ver «${name}» borra el historial del terreno actual.`}</span>
      <span className="plan-confirm-actions">
        <button type="button" className="btn-compact primary" onClick={onConfirm}>Ver</button>
        <button type="button" className="btn-compact" onClick={onCancel}>Cancelar</button>
      </span>
    </div>
  );
}

export function PlanPeriodBar() {
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const { pending, busy, request, confirm, cancel } = useViewPeriodRequest();

  if (!plan || !plan.periods.some((p) => terrains.has(p.id))) return null;
  return (
    <div className="plan-period-bar" role="group" aria-label="Períodos del plan">
      <div className="plan-period-segments">
        {plan.periods.map((period) => {
          const hasTerrain = terrains.has(period.id);
          return (
            <button
              key={period.id}
              type="button"
              className="plan-period-btn"
              aria-pressed={viewed?.periodId === period.id}
              disabled={!hasTerrain || busy}
              title={hasTerrain ? period.name : `${period.name} · Sin terreno`}
              onClick={() => request(period.id)}
            >
              <span className="plan-period-btn-name">{period.name}</span>
            </button>
          );
        })}
      </div>
      {pending !== null && <ViewConfirm periodId={pending} onConfirm={confirm} onCancel={cancel} />}
    </div>
  );
}

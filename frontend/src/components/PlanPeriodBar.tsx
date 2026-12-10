/**
 * PlanPeriodBar — selector de período sobre el visor (DESIGN §8.1).
 *
 * Visible solo con un plan que tenga al menos un terreno cargado. Botones segmentados con el nombre del período
 * (con elipsis y el nombre completo en `title`); el período que se ve lleva `aria-pressed="true"`. Un clic es «Ver
 * período»: activa el terreno de ese período en el visor y, si el historial no está vacío, pide antes una
 * confirmación en línea (D16), porque ver otro terreno borra el historial.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { canViewPeriodWithoutConfirm, planViewedPeriod, usePlanStore } from "../store/planStore";
import type { PlanPeriodId } from "../types/plan";
import {
  cancelPlanAutoCoverage, historyIsOnlyPlanCoverage, showViewedPeriodCoverage, usePlanAutoCoverage,
} from "../services/planAutoCoverage";
import { usePlanViewerRun } from "../services/planViewerAnalysis";
import { showSidebarTab } from "../store/sidebarTabStore";
import "./PlanningPanel.css";

/** Encabezado del panel del plan (`.plan-head`): adonde vuelve el foco si el botón de la confirmación ya no existe. */
export const SECTION_HEADER = '[data-section="planning"] .plan-head';

/**
 * ¿Se ve el botón? Conectado, fuera de todo `[hidden]` (los paneles de la consola quedan montados y ocultos) y de todo
 * `[inert]` (la consola colapsada) y, donde hay diseño (navegador), con cajas de pantalla. jsdom no calcula cajas: ahí
 * `getClientRects` siempre viene vacío.
 */
function isShown(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected || element.closest("[hidden], [inert]")) return false;
  const hasLayout = element.ownerDocument.documentElement.getClientRects().length > 0;
  return !hasLayout || element.getClientRects().length > 0;
}

/**
 * Teclado de una confirmación en línea: al abrirse, el foco va al botón de confirmar; Escape cancela. Mismo patrón que
 * `TerrainViewer.tsx` (`keydown` con limpieza; `stopPropagation` solo con Escape). Si la confirmación no se ve (otra
 * pestaña de la consola a la vista), Escape no se intercepta: sigue su camino, por ejemplo a cancelar un dibujo.
 */
export function useConfirmKeys(open: boolean, confirmRef: RefObject<HTMLElement | null>, onCancel: () => void): void {
  useEffect(() => {
    if (open) confirmRef.current?.focus();
  }, [open, confirmRef]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !isShown(confirmRef.current)) return;
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel, confirmRef]);
}

/**
 * Devuelve el foco al botón que abrió la confirmación cuando esta se cierra (la función devuelta marca el cierre, ya
 * sea por cancelar o por confirmar). Si ese botón está deshabilitado porque `busy` (una carga en curso), el foco espera
 * a que `busy` termine; si entonces ya no existe o sigue deshabilitado, va al encabezado del panel del plan. Solo
 * actúa si el foco quedó perdido (en `body` o en un nodo desconectado): nunca se lo quita a otro control.
 */
export function useReturnFocus(open: boolean, openerRef: RefObject<HTMLElement | null>, busy = false): () => void {
  const returning = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      returning.current = false;
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    if (returning.current && busy) return;
    wasOpen.current = false;
    if (!returning.current) return;
    returning.current = false;
    // Solo si el foco se perdió: si el usuario ya lo movió a otro control (p. ej. durante `busy`), no se le quita.
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused.isConnected) return;
    const opener = openerRef.current;
    const usable = opener !== null && opener.isConnected && !(opener as HTMLButtonElement).disabled;
    (usable ? opener : document.querySelector<HTMLElement>(SECTION_HEADER))?.focus();
  }, [open, busy, openerRef]);
  return useCallback(() => { returning.current = true; }, []);
}

/** Pide ver un período: confirma en línea cuando hay historial y lo activa por el store. */
export function useViewPeriodRequest() {
  const [pending, setPending] = useState<PlanPeriodId | null>(null);
  const [busy, setBusy] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const markReturn = useReturnFocus(pending !== null, openerRef, busy);
  const pendingExists = usePlanStore((s) => pending === null || s.plan?.periods.some((p) => p.id === pending) === true);

  // Si el período pendiente se borra del plan, la confirmación se cierra (sin confirmación ni oyente de Escape).
  useEffect(() => {
    if (!pendingExists) setPending(null);
  }, [pendingExists]);

  const run = useCallback(async (id: PlanPeriodId) => {
    const token = cancelPlanAutoCoverage();
    const plan = usePlanStore.getState().plan;
    setBusy(true);
    try {
      await usePlanStore.getState().viewPeriod(id);
      void showViewedPeriodCoverage(id, token, plan);
    } finally {
      setBusy(false);
    }
  }, []);

  /** `opener` es el botón que se pulsó: a él vuelve el foco si se cancela la confirmación. */
  const request = useCallback((id: PlanPeriodId, opener?: HTMLElement | null) => {
    if (planViewedPeriod(usePlanStore.getState())?.periodId === id) {
      setPending(null);
    } else if (!(canViewPeriodWithoutConfirm() || historyIsOnlyPlanCoverage())) {
      openerRef.current = opener ?? null;
      setPending(id);
    } else {
      setPending(null);
      void run(id);
    }
  }, [run]);

  const confirm = useCallback(() => {
    if (pending === null) return;
    const id = pending;
    markReturn();
    setPending(null);
    void run(id);
  }, [pending, run, markReturn]);

  const cancel = useCallback(() => {
    markReturn();
    setPending(null);
  }, [markReturn]);
  return { pending, busy, request, confirm, cancel };
}

/** Fila de confirmación en línea de «Ver período» (sin `confirm()` nativo). */
export function ViewConfirm({ periodId, onConfirm, onCancel }: {
  periodId: PlanPeriodId; onConfirm: () => void; onCancel: () => void;
}) {
  const name = usePlanStore((s) => s.plan?.periods.find((p) => p.id === periodId)?.name);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useConfirmKeys(true, confirmRef, onCancel);
  if (name === undefined) return null;
  return (
    <div className="plan-confirm" role="group" aria-label="Confirmar cambio de terreno">
      <span className="plan-confirm-text">
        {`Ver «${name}» borra el historial del terreno actual y calcula su cobertura.`}
      </span>
      <span className="plan-confirm-actions">
        <button type="button" className="btn-compact primary" ref={confirmRef} onClick={onConfirm}>Ver</button>
        <button type="button" className="btn-compact" onClick={onCancel}>Cancelar</button>
      </span>
    </div>
  );
}

export function PlanPeriodBar() {
  const segmentsRef = useRef<HTMLDivElement>(null);
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const { pending, busy, request, confirm, cancel } = useViewPeriodRequest();
  const auto = usePlanAutoCoverage();
  const { running, done, total, currentNumber } = usePlanViewerRun();
  const name = plan?.periods.find((period) => period.id === auto.periodId)?.name;
  const progressTotal = Math.max(total, 1);
  const progressDone = Math.min(done + 1, progressTotal);

  useEffect(() => {
    segmentsRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [viewed?.periodId]);

  if (!plan || !plan.periods.some((p) => terrains.has(p.id))) return null;
  return (
    <div className="plan-period-bar" role="group" aria-label="Períodos del plan">
      <div className="plan-period-segments" ref={segmentsRef}>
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
              onFocus={(event) => event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" })}
              onClick={(event) => {
                showSidebarTab("plan");
                request(period.id, event.currentTarget);
              }}
            >
              <span className="plan-period-btn-name">{period.name}</span>
            </button>
          );
        })}
      </div>
      {pending !== null && <ViewConfirm key={pending} periodId={pending} onConfirm={confirm} onCancel={cancel} />}
      {running && auto.plan === plan && name && (
        <div className="plan-analyze-progress" role="status">
          <span>
            {`Calculando la cobertura de «${name}»: Equipo ${currentNumber ?? ""} ` +
              `(${progressDone} de ${progressTotal})…`}
          </span>
          <button type="button" className="btn-compact" onClick={cancelPlanAutoCoverage}>Cancelar</button>
        </div>
      )}
      {auto.error && auto.plan === plan && <div className="plan-error" role="alert">{auto.error}</div>}
    </div>
  );
}

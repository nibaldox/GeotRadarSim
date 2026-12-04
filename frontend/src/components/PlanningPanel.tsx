/**
 * PlanningPanel — sección «Planificación» de la consola (DESIGN §8.2 y §8.3).
 *
 * Plan de monitoreo por períodos del rajo: una fila por período y, del período seleccionado, una fila por equipo;
 * el detalle de cada fila se abre con un clic. Todas las cifras salen de los selectores de `planStore`
 * (`planPeriodViews`, `planPeriodUnion`): si una cifra no está vigente se muestra «Sin calcular» o «—», nunca una
 * cifra vieja. El id interno del equipo (R#), el de los períodos y los nombres de archivo no aparecen en pantalla.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { PlanExportError, preparePlanReport } from "../report/planReportAction";
import { preparePlanCsv } from "../services/planCsvAction";
import {
  planEvaluationKey, planPeriodStatuses, planPeriodUnion, planPeriodViews, planRadarProfileNotice, planViewedPeriod, usePlanStore,
} from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useVectorStore } from "../store/vectorStore";
import { formatPlanHa, formatPlanPct, roundTenths } from "../report/planReport";
import { PLAN_MAX_RADARS } from "../types/plan";
import type { Plan, PlanPeriod, PlanPeriodId, PlanPeriodTerrain, PlanRadar, PlanRadarId, PlanRadarStatus, PlanRadarView } from "../types/plan";
import { planRadarStatus } from "../utils/planCalc";
import { PlanAnalyzeInViewer, relationText, usePlanViewerRelations } from "./PlanAnalyzeInViewer";
import { ViewConfirm, useConfirmKeys, useReturnFocus, useViewPeriodRequest } from "./PlanPeriodBar";
import { Section } from "./ui/Section";
import "./PlanningPanel.css";

const MAX_PLAN_FILE_BYTES = 1024 * 1024;

const TEXT = {
  intro: "Planifica dónde va cada radar a medida que avanza la excavación.",
  honesty: "Ayuda geométrica: no simula señal ni detección, y la sugerencia no garantiza la mejor posición.",
  secureContext: "Guardar el plan necesita un contexto seguro (https o localhost).",
  needsSecureContext: "El plan necesita un contexto seguro (https o localhost) para verificar los terrenos.",
  discardTitle: "Confirmar descarte de la huella",
  tooBig: "El archivo es demasiado grande para ser un plan.",
  openReplace: "Abrir un plan reemplaza el plan actual.",
  noProfile: "Primero selecciona un perfil de radar.",
  maxRadars: "Un plan admite hasta 8 equipos.",
  suggestNeedView: "Para sugerir, primero ve este período en el visor.",
  exportStale: "El plan cambió mientras se generaba; vuelve a intentarlo.",
  // Propuestos por B1: §8.3 solo trae el texto de STALE.
  exportNotReady: "La exportación del plan aún no está disponible.",
  exportFailed: "No se pudo generar el archivo del plan.",
  openFailed: "No se pudo leer el archivo.",
} as const;

/** La huella (SHA-256) de la muestra y de cada archivo exige `crypto.subtle`, que solo existe en un contexto seguro. */
const hasSecureContext = (): boolean => typeof crypto !== "undefined" && !!crypto.subtle;

const STATUS_TEXT: Record<PlanRadarStatus, string> = {
  OPERATIONAL: "Operativa",
  MINED: "Minada: reubicar",
  FILLED: "Cubierta por relleno: reubicar",
  NO_DATA: "Sin datos: reubicar",
  OUTSIDE: "Fuera del terreno: reubicar",
  NOT_INSTALLED: "Sin instalar",
};
const RELOCATE: ReadonlySet<PlanRadarStatus> = new Set(["MINED", "FILLED", "NO_DATA", "OUTSIDE"]);
const NEXT_WARNING: Partial<Record<PlanRadarStatus, (period: string) => string>> = {
  MINED: (p) => `Se mina en ${p}`,
  NO_DATA: (p) => `Queda sin datos en ${p}`,
  OUTSIDE: (p) => `Queda fuera en ${p}`,
  FILLED: (p) => `Se cubre en ${p}`,
};

// ---- Formatos (coma decimal) ----
const comma = (text: string): string => text.replace(".", ",");
const fmtFixed = (value: number, digits: number): string => comma(value.toFixed(digits));
const fmtPct = (value: number | null): string => (value !== null && Number.isFinite(value) ? `${fmtFixed(value, 1)} %` : "—");
const fmtHa = (m2: number | null): string => (m2 !== null && Number.isFinite(m2) ? `${fmtFixed(m2 / 10000, 2)} ha` : "—");
const fmtPlain = (value: number): string => comma(String(value));
function fmtLoss(points: number): string {
  const rounded = roundTenths(points);
  if (rounded === 0) return "0,0 pts";
  return `${rounded > 0 ? "+" : "−"}${fmtFixed(Math.abs(rounded), 1)} pts`;
}
const NETWORK_TITLE = "Cobertura útil de la red (unión de los equipos operativos)";
function fmtShortDate(date: string | null): string {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date) : null;
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}
function parseDecimal(text: string): number {
  const clean = text.trim().replace(",", ".");
  return clean === "" ? Number.NaN : Number(clean);
}
function polygonAreaHa(vertices: readonly { x: number; y: number }[]): number {
  let twice = 0;
  vertices.forEach((v, i) => {
    const next = vertices[(i + 1) % vertices.length]!;
    twice += v.x * next.y - next.x * v.y;
  });
  return Math.abs(twice) / 2 / 10000;
}

// ---- Descargas y lectura de archivos ----
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error(TEXT.openFailed));
    reader.readAsText(file);
  });
}
/** Lleva al usuario a la sección «Sugerir ubicación» (la abre si está plegada), sin tocar su código. */
function openSuggestSection(): void {
  const host = document.querySelector('[data-section="suggest"]');
  const toggle = host?.querySelector<HTMLButtonElement>(".cs-section-toggle");
  if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
  (host as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
}

// ---- Piezas pequeñas ----
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
  );
}

/** Campo de texto que edita un borrador y lo entrega al salir (o con Enter); si el valor no cambia en el store, vuelve. */
function DraftField({ label, value, onCommit, title, inputMode }: {
  label: string; value: string; onCommit: (draft: string) => void; title?: string; inputMode?: "decimal" | "text";
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = (): void => {
    if (draft === null) return;
    const text = draft;
    setDraft(null);
    if (text !== value) onCommit(text);
  };
  return (
    <label className="plan-field" title={title}>
      <span className="plan-field-label">{label}</span>
      <input
        type="text"
        inputMode={inputMode}
        value={draft ?? value}
        title={title}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
      />
    </label>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="plan-fig">
      <span className="plan-fig-label" title={label}>{label}</span>
      <span className="plan-fig-value">{value}</span>
    </div>
  );
}

// ---- Cálculo de lo que se muestra ----
const periodName = (plan: Plan, id: PlanPeriodId): string => plan.periods.find((p) => p.id === id)?.name ?? "";

function unusableNotice(
  plan: Plan, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>, periodIndex: number, radarIndex: number,
  view: PlanRadarView,
): string | null {
  const unusable = view.unusable;
  if (unusable.kind === "never") return null;
  if (unusable.kind === "unknown") return `Sin terreno de ${periodName(plan, unusable.missingPeriodId)}`;
  const placement = plan.periods[periodIndex]!.placements[radarIndex]!.placement;
  const later = planRadarStatus(placement, terrains.get(unusable.periodId) ?? null, plan.minedThresholdM).status;
  const text = NEXT_WARNING[later];
  return text ? text(periodName(plan, unusable.periodId)) : null;
}

function periodCounts(plan: Plan, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>, period: PlanPeriod) {
  if (!terrains.has(period.id)) return null;
  const statuses = planPeriodStatuses(period.id, { plan, terrains });
  return {
    operational: statuses.filter((s) => s === "OPERATIONAL").length,
    relocate: statuses.filter((s) => RELOCATE.has(s)).length,
  };
}

function summaryText(plan: Plan | null, terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>): string {
  if (!plan) return "Sin plan";
  const flagged = new Set<number>();
  for (const period of plan.periods) {
    if (!terrains.has(period.id)) continue;
    planPeriodStatuses(period.id, { plan, terrains }).forEach((status, index) => { if (RELOCATE.has(status)) flagged.add(index); });
  }
  const n = plan.periods.length;
  const m = plan.radars.length;
  return `${n} ${n === 1 ? "período" : "períodos"} · ${m} ${m === 1 ? "equipo" : "equipos"} · ${flagged.size} por reubicar`;
}

// ---- Período que espera su terreno guardado ----
/** «Usar otro terreno»: salida del período pendiente, con confirmación en línea (sin `confirm()` nativo). */
function PendingTerrain({ period }: { period: PlanPeriod }) {
  const [asking, setAsking] = useState(false);
  const loading = usePlanStore((s) => s.terrainLoading !== null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const markReturn = useReturnFocus(asking, openerRef);
  const cancel = useCallback(() => {
    markReturn();
    setAsking(false);
  }, [markReturn]);
  useConfirmKeys(asking, confirmRef, cancel);
  if (!asking) {
    return (
      <div className="plan-pending field-row">
        <button type="button" className="btn-compact" ref={openerRef} disabled={loading} onClick={() => setAsking(true)}>
          Usar otro terreno
        </button>
      </div>
    );
  }
  const discard = (): void => {
    setAsking(false);
    void usePlanStore.getState().discardPendingTerrain(period.id);
  };
  const reloadsSample = period.terrainRef?.format === "SAMPLE" && !!period.terrainRef.sampleAsset;
  const confirmText = reloadsSample
    ? `Se descartará la huella guardada de «${period.name}» y se cargará el terreno de ejemplo de esta versión; `
      + "las cifras se recalcularán."
    : `Se descartará la huella guardada de «${period.name}»; las cifras se calcularán con el terreno que cargues.`;
  return (
    <div className="plan-confirm" role="group" aria-label={TEXT.discardTitle}>
      <span className="plan-confirm-text">{confirmText}</span>
      <span className="plan-confirm-actions">
        <button type="button" className="btn-compact primary" ref={confirmRef} onClick={discard}>Descartar huella</button>
        <button type="button" className="btn-compact" onClick={cancel}>Cancelar</button>
      </span>
    </div>
  );
}

// ---- Detalle de un equipo ----
function RadarDetail({ plan, period, periodIndex, radar, radarIndex, view, terrains, hasArea }: {
  plan: Plan; period: PlanPeriod; periodIndex: number; radar: PlanRadar; radarIndex: number; view: PlanRadarView;
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>; hasArea: boolean;
}) {
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const inViewer = usePlanViewerRelations().find((relation) => relation.radarId === radar.id);
  const [needView, setNeedView] = useState(false);
  const placement = period.placements[radarIndex]!.placement;
  const hasTerrain = terrains.has(period.id);
  const place = (x: number, y: number): void => usePlanStore.getState().placeRadar(period.id, radar.id, { x, y }, "manual");

  const currentEast = placement.kind === "installed" ? fmtFixed(placement.x, 1) : "";
  const currentNorth = placement.kind === "installed" ? fmtFixed(placement.y, 1) : "";
  const moveEast = (text: string): void => {
    if (currentNorth === "") return;
    place(parseDecimal(text), parseDecimal(currentNorth));
  };
  const moveNorth = (text: string): void => {
    if (currentEast === "") return;
    place(parseDecimal(currentEast), parseDecimal(text));
  };

  useEffect(() => { setNeedView(false); }, [period.id, radar.id, viewed]);
  const suggest = (): void => {
    if (viewed?.periodId !== period.id) {
      setNeedView(true);
      return;
    }
    setNeedView(false);
    if (usePlanStore.getState().prepareSuggestionFor(radar.id)) openSuggestSection();
  };

  const profileNotice = planRadarProfileNotice(radar.id, plan);
  const warning = unusableNotice(plan, terrains, periodIndex, radarIndex, view);
  const status = view.status === "NO_DATA" && !hasTerrain ? "Sin terreno" : STATUS_TEXT[view.status];
  const operational = view.status === "OPERATIONAL";
  const coverage = view.coverage;
  const pending = operational && coverage === null;
  const dash = "—";
  const figure = (value: string): string => (pending ? "Sin calcular" : operational ? value : dash);

  return (
    <div className="plan-detail">
      <div className="plan-detail-line"><span className="plan-status" data-status={view.status}>{status}</span></div>
      {inViewer && <div className="plan-detail-line">{relationText(inViewer.number)}</div>}
      {warning && <div className="plan-warning">{warning}</div>}
      {profileNotice === "profile_changed" && <div className="plan-note">El perfil cambió desde que se guardó el plan</div>}
      {profileNotice === "profile_missing" && <div className="plan-note">Perfil no instalado en este equipo</div>}
      <div className="plan-detail-pair field-row">
        <DraftField label="Este (m)" value={currentEast} onCommit={moveEast} inputMode="decimal" />
        <DraftField label="Norte (m)" value={currentNorth} onCommit={moveNorth} inputMode="decimal" />
      </div>
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().placeRadarAtCurrentPosition(period.id, radar.id)}>
          Usar posición actual
        </button>
        <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().placeRadar(period.id, radar.id, "not_installed", "manual")}>
          Sin instalar
        </button>
      </div>
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={suggest}>Sugerir ubicación</button>
      </div>
      {needView && <div className="plan-note" role="status">{TEXT.suggestNeedView}</div>}
      <div className="plan-figs">
        <Figure label="Cobertura útil" value={figure(fmtPct(coverage?.usefulPct ?? null))} />
        <Figure label="Visibilidad" value={figure(fmtPct(coverage?.visiblePct ?? null))} />
        <Figure label="Área útil" value={figure(fmtHa(coverage?.usefulAreaM2 ?? null))} />
        {hasArea && <Figure label="Cobertura del área" value={figure(fmtPct(coverage?.areaUsefulPct ?? null))} />}
        <Figure
          label="Cambio desde la instalación"
          value={!operational ? dash : view.usefulLossPts !== null ? fmtLoss(view.usefulLossPts) : "Sin calcular"}
        />
      </div>
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().replaceRadarParams(radar.id)}>
          Reemplazar con el radar actual
        </button>
        <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().removeRadar(radar.id)}>Quitar equipo</button>
      </div>
    </div>
  );
}

// ---- Detalle de un período ----
function PeriodDetail({ plan, period, terrains, onClose, onMessage }: {
  plan: Plan; period: PlanPeriod; terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>; onClose: () => void;
  onMessage: (message: string | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const terrainLoading = usePlanStore((s) => s.terrainLoading);
  const results = usePlanStore((s) => s.results);
  const secure = hasSecureContext();
  const { pending, busy, request, confirm, cancel } = useViewPeriodRequest();
  const terrain = terrains.get(period.id);
  const ref = terrain?.ref ?? period.terrainRef;
  const area = period.areas[0];
  const union = planPeriodUnion(period.id, { plan, terrains, results });
  const state = usePlanStore.getState();
  // Mismos formateadores y mismo criterio que el PDF (planReport.ts): el área solo si el período la tiene.
  const networkLine = union
    ? `Red (unión): cobertura útil ${formatPlanPct(union.usefulPct)} · área útil ${formatPlanHa(union.usefulAreaM2)}`
      + (area ? ` · cobertura del área ${formatPlanPct(union.areaUsefulPct)}` : "")
    : "Red (unión): Sin calcular";

  return (
    <div className="plan-detail">
      <div className="plan-detail-pair field-row">
        <DraftField label="Nombre" value={period.name} onCommit={(text) => state.renamePeriod(period.id, text)} />
        <label className="plan-field">
          <span className="plan-field-label">Fecha (opcional)</span>
          <input type="date" value={period.date ?? ""} onChange={(event) => usePlanStore.getState().setPeriodDate(period.id, event.target.value || null)} />
        </label>
      </div>
      <div className="plan-detail-line">
        <span className="plan-terrain">
          {terrain && ref ? `Terreno: malla ${ref.cols} × ${ref.rows} celdas de ${fmtPlain(ref.resolution)} m` : "Sin terreno"}
        </span>
      </div>
      <div className="plan-detail-actions field-row">
        <input
          ref={fileRef}
          type="file"
          accept=".dxf,.stl"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void usePlanStore.getState().loadPeriodTerrain(period.id, file);
          }}
        />
        <button
          type="button"
          className="btn-compact"
          disabled={terrainLoading !== null || !secure}
          title={secure ? undefined : TEXT.needsSecureContext}
          onClick={() => fileRef.current?.click()}
        >
          Cargar STL / DXF
        </button>
        <button type="button" className="btn-compact" disabled={!terrain || busy}
          onClick={(event) => request(period.id, event.currentTarget)}>
          Ver en el visor
        </button>
      </div>
      {pending !== null && <ViewConfirm periodId={pending} onConfirm={confirm} onCancel={cancel} />}
      <PlanAnalyzeInViewer periodId={period.id} />
      <div className="plan-detail-line plan-network-line">{networkLine}</div>
      {area && <div className="plan-detail-line">{`Área a monitorear: ${fmtFixed(polygonAreaHa(area.vertices), 2)} ha`}</div>}
      {area && union && union.areaUsefulPct === null && <div className="plan-note">El área no tiene datos en este período.</div>}
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={() => { onMessage(null); usePlanStore.getState().setPeriodArea(period.id, "drawn"); }}>
          Usar el área dibujada
        </button>
        {area && (
          <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().setPeriodArea(period.id, null)}>Quitar área</button>
        )}
      </div>
      <div className="plan-detail-actions field-row">
        <button
          type="button"
          className="btn-compact"
          disabled={plan.periods.length <= 1}
          onClick={() => { onClose(); usePlanStore.getState().removePeriod(period.id); }}
        >
          Quitar período
        </button>
      </div>
    </div>
  );
}

// ---- Panel ----
export function PlanningPanel() {
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const results = usePlanStore((s) => s.results);
  const selectedPeriodId = usePlanStore((s) => s.selectedPeriodId);
  const evaluation = usePlanStore((s) => s.evaluation);
  const storeError = usePlanStore((s) => s.error);
  const notice = usePlanStore((s) => s.notice);
  const terrainLoading = usePlanStore((s) => s.terrainLoading);
  const pendingTerrains = usePlanStore((s) => s.pendingTerrains);
  // La vigencia de las cifras depende de la política y de la métrica; se vuelve a leer cuando cambian.
  useQualityPolicyStore((s) => s.policy);
  useVectorStore((s) => s.visualizationMode);

  const fileRef = useRef<HTMLInputElement>(null);
  const [openPeriod, setOpenPeriod] = useState<PlanPeriodId | null>(null);
  const [openRadar, setOpenRadar] = useState<PlanRadarId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [replaceText, setReplaceText] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"pdf" | "csv" | null>(null);
  const expectedPeriods = useRef(0);
  const previousStatus = useRef(evaluation.status);
  const openPlanRef = useRef<HTMLButtonElement>(null);
  const replaceConfirmRef = useRef<HTMLButtonElement>(null);
  const markReplaceReturn = useReturnFocus(replaceText !== null, openPlanRef);
  const cancelReplace = useCallback(() => {
    markReplaceReturn();
    setReplaceText(null);
  }, [markReplaceReturn]);
  useConfirmKeys(replaceText !== null, replaceConfirmRef, cancelReplace);

  useEffect(() => {
    if (previousStatus.current === "running" && evaluation.status !== "running") expectedPeriods.current = 0;
    previousStatus.current = evaluation.status;
  }, [evaluation.status]);

  const secure = hasSecureContext();
  const saveLabel = secure ? "Guardar plan" : TEXT.secureContext;
  const running = evaluation.status === "running";
  const state = usePlanStore.getState;

  const save = (): void => {
    setMessage(null);
    const document = state().exportPlanDocument();
    if (document) downloadBlob(new Blob([document.text], { type: "application/json" }), document.filename);
  };
  const adopt = (text: string): void => {
    setReplaceText(null);
    setOpenPeriod(null);
    setOpenRadar(null);
    void state().openPlanDocument(text);
  };
  const onFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setMessage(null);
    if (file.size > MAX_PLAN_FILE_BYTES) {
      setMessage(TEXT.tooBig);
      return;
    }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      setMessage(TEXT.openFailed);
      return;
    }
    if (state().plan) setReplaceText(text);
    else adopt(text);
  };

  const runExport = async (kind: "pdf" | "csv"): Promise<void> => {
    setMessage(null);
    setExporting(kind);
    try {
      const prepared = kind === "pdf" ? await preparePlanReport() : await preparePlanCsv();
      downloadBlob(prepared.blob, prepared.filename);
    } catch (error) {
      const code = error instanceof PlanExportError ? error.code : "FAILED";
      setMessage(code === "STALE" ? TEXT.exportStale : code === "NOT_READY" ? TEXT.exportNotReady : TEXT.exportFailed);
    } finally {
      setExporting(null);
    }
  };

  const calculateAll = (): void => {
    setMessage(null);
    if (plan) {
      expectedPeriods.current = plan.periods.filter((p) => {
        if (!terrains.has(p.id)) return false;
        const key = planEvaluationKey(p.id, { plan, terrains });
        return key === null || results.get(p.id)?.evaluationKey !== key;
      }).length;
    }
    void state().evaluateAll();
  };

  const addRadar = (): void => {
    setMessage(null);
    if (!plan) return;
    if (plan.radars.length >= PLAN_MAX_RADARS) setMessage(TEXT.maxRadars);
    else if (useAnalysisStore.getState().selectedRadarId === null) setMessage(TEXT.noProfile);
    else state().addRadarFromCurrent();
  };

  const selectPeriod = (period: PlanPeriod): void => {
    setMessage(null);
    setOpenRadar(null);
    setOpenPeriod((open) => (open === period.id ? null : period.id));
    void state().selectPeriod(period.id);
  };

  const actions = (
    <>
      <span className="plan-icon-btn plan-info" role="img" tabIndex={0} aria-label={TEXT.honesty} title={TEXT.honesty}>
        <Icon><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></Icon>
      </span>
      <button
        type="button"
        className="plan-icon-btn"
        ref={openPlanRef}
        aria-label="Abrir plan"
        title={secure ? "Abrir plan" : TEXT.needsSecureContext}
        disabled={!secure}
        onClick={() => fileRef.current?.click()}
      >
        <Icon><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></Icon>
      </button>
      <button type="button" className="plan-icon-btn" aria-label={saveLabel} title={saveLabel} disabled={!plan || !secure} onClick={save}>
        <Icon><path d="M5 4h11l3 3v13H5Z" /><path d="M8 4v5h7V4" /><path d="M8 20v-6h8v6" /></Icon>
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void onFile(file);
        }}
      />
    </>
  );

  const shown = message ?? storeError;
  const selected = plan?.periods.find((p) => p.id === selectedPeriodId) ?? null;
  const selectedIndex = selected && plan ? plan.periods.indexOf(selected) : -1;
  const inViewerNumber = new Map(usePlanViewerRelations().map((relation) => [relation.radarId, relation.number]));
  const views = plan && selected ? planPeriodViews(selected.id, { plan, terrains, results }) : [];
  const several = expectedPeriods.current > 1;
  const progress = several
    ? `Calculando período ${Math.min(evaluation.done + 1, Math.max(evaluation.total, 1))} de ${Math.max(evaluation.total, 1)}…`
    : "Calculando período 1 de 1…";

  return (
    <Section
      id="planning"
      title="Planificación"
      summary={summaryText(plan, terrains)}
      defaultOpen={false}
      storageKey="geotradar-collapse-planning"
      actions={actions}
    >
      <div className="plan-panel">
        {!secure && <div className="plan-warning plan-secure-note">{TEXT.needsSecureContext}</div>}
        {replaceText !== null && (
          <div className="plan-confirm" role="group" aria-label="Confirmar apertura del plan">
            <span className="plan-confirm-text">{TEXT.openReplace}</span>
            <span className="plan-confirm-actions">
              <button type="button" className="btn-compact primary" ref={replaceConfirmRef} onClick={() => adopt(replaceText)}>
                Abrir
              </button>
              <button type="button" className="btn-compact" onClick={cancelReplace}>Cancelar</button>
            </span>
          </div>
        )}

        {!plan ? (
          <>
            <p className="plan-intro">{TEXT.intro}</p>
            <div className="plan-start field-row">
              <button type="button" className="btn-compact primary" disabled={terrainLoading !== null || !secure}
                title={secure ? undefined : TEXT.needsSecureContext}
                onClick={() => { setMessage(null); void state().loadExamplePlan(); }}>
                {terrainLoading !== null ? "Cargando…" : "Plan de ejemplo"}
              </button>
              <button type="button" className="btn-compact" disabled={terrainLoading !== null}
                onClick={() => { setMessage(null); state().newPlan(); }}>
                Nuevo plan
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="plan-list" role="group" aria-label="Períodos">
              {plan.periods.map((period) => {
                const counts = periodCounts(plan, terrains, period);
                const waiting = pendingTerrains.includes(period.id);
                const open = openPeriod === period.id;
                const union = planPeriodUnion(period.id, { plan, terrains, results });
                const network = union && union.usefulPct !== null && Number.isFinite(union.usefulPct) ? `red ${formatPlanPct(union.usefulPct)}` : "red —";
                const tone = !counts ? "none" : counts.relocate > 0 ? "warn" : "ok";
                const summary = waiting
                  ? "Falta el terreno: elegir archivo"
                  : counts ? `${counts.operational} operativos · ${counts.relocate} por reubicar` : "Sin terreno";
                return (
                  <div className="plan-item" key={period.id}>
                    <button type="button" className="plan-row plan-period-row" aria-expanded={open} onClick={() => selectPeriod(period)}>
                      <span className="plan-dot" data-tone={tone} aria-hidden="true" />
                      <span className="plan-name" title={period.name}>{period.name}</span>{" "}
                      {period.date && <><span className="plan-date">{fmtShortDate(period.date)}</span>{" "}</>}
                      <span className="plan-counts" title={`${summary} · ${network}`}>{summary}</span>{" "}
                      <span className="plan-sep" aria-hidden="true">·</span>{" "}
                      <span className="plan-network" title={NETWORK_TITLE}>{network}</span>
                    </button>
                    {waiting && <PendingTerrain period={period} />}
                    {open && <PeriodDetail plan={plan} period={period} terrains={terrains} onClose={() => setOpenPeriod(null)} onMessage={setMessage} />}
                  </div>
                );
              })}
            </div>

            {selected && plan.radars.length > 0 && (
              <div className="plan-list" role="group" aria-label="Equipos">
                {plan.radars.map((radar, index) => {
                  const view = views[index];
                  if (!view) return null;
                  const open = openRadar === radar.id;
                  const operational = view.status === "OPERATIONAL";
                  const status = view.status === "NO_DATA" && !terrains.has(selected.id) ? "Sin terreno" : STATUS_TEXT[view.status];
                  const figure = !operational ? "—" : view.coverage ? fmtPct(view.coverage.usefulPct) : "Sin calcular";
                  return (
                    <div className="plan-item" key={radar.id}>
                      <button type="button" className="plan-row plan-radar-row" aria-expanded={open}
                        title={inViewerNumber.has(radar.id) ? relationText(inViewerNumber.get(radar.id)!) : undefined}
                        onClick={() => { setMessage(null); setOpenRadar(open ? null : radar.id); }}>
                        <span className="plan-swatch" style={{ background: radar.color }} aria-hidden="true" />
                        <span className="plan-name">{`Equipo ${radar.number}`}</span>{" "}
                        <span className="plan-model" title={radar.params.modelName}>{radar.params.modelName}</span>{" "}
                        <span className="plan-status-text" title={status}>{status}</span>{" "}
                        <span className="plan-cover">{figure}</span>
                      </button>
                      {open && (
                        <RadarDetail plan={plan} period={selected} periodIndex={selectedIndex} radar={radar} radarIndex={index}
                          view={view} terrains={terrains} hasArea={selected.areas.length > 0} />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="plan-add field-row">
              <button type="button" className="btn-compact" onClick={() => { setMessage(null); state().addPeriod(); }}>Agregar período</button>
              <button type="button" className="btn-compact" onClick={addRadar}>Agregar equipo</button>
            </div>

            <div className="plan-threshold field-row">
              <DraftField
                label="Umbral de minado (m)"
                value={fmtPlain(plan.minedThresholdM)}
                title="Una posición queda minada si el terreno baja más que este valor respecto de la cota de instalación."
                inputMode="decimal"
                onCommit={(text) => { setMessage(null); state().setMinedThreshold(parseDecimal(text)); }}
              />
            </div>

            {notice && (
              <div className="plan-note plan-notice" role="status">
                <span className="plan-notice-text">{notice}</span>
                <button type="button" className="plan-icon-btn" aria-label="Cerrar aviso" title="Cerrar aviso"
                  onClick={() => state().dismissNotice()}>
                  <Icon><path d="M6 6l12 12" /><path d="M18 6L6 18" /></Icon>
                </button>
              </div>
            )}
          </>
        )}

        {shown && <div className="plan-error" role="alert">{shown}</div>}

        {plan && (
          <div className="plan-footer">
            {running && (
              <div className="plan-progress" role="status" aria-live="polite">
                <span className="plan-progress-text">{progress}</span>
                <button type="button" className="btn-compact" onClick={() => state().cancelEvaluation()}>Cancelar</button>
              </div>
            )}
            <div className="plan-footer-row field-row">
              <button type="button" className="btn-compact" disabled={running || terrains.size === 0 || exporting !== null} onClick={calculateAll}>
                Calcular todos
              </button>
              <button type="button" className="btn-compact" disabled={exporting !== null} onClick={() => void runExport("pdf")}>
                {exporting === "pdf" ? "Generando…" : "PDF del plan"}
              </button>
              <button type="button" className="btn-compact" disabled={exporting !== null} onClick={() => void runExport("csv")}>
                {exporting === "csv" ? "Generando…" : "CSV del plan"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

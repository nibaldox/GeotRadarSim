/**
 * PlanningPanel — panel del plan, dentro de la pestaña «Plan» de la consola (DESIGN §5; antes «Planificación»).
 *
 * Plan de monitoreo por períodos del rajo: el gráfico de cobertura, una fila por período y, del período seleccionado,
 * una fila por equipo; el detalle de cada fila se abre con un clic. El pie (alerta, progreso, «Calcular todos», PDF y
 * CSV) va por portal a la ranura fija del pie de la barra lateral; sin ranura, en línea al final del panel.
 * Todas las cifras salen de los selectores de `planStore`
 * (`planPeriodViews`, `planPeriodUnion`): si una cifra no está vigente se muestra «Sin calcular» o «—», nunca una
 * cifra vieja. El id interno del equipo (R#), el de los períodos y los nombres de archivo no aparecen en pantalla.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { PlanExportError, preparePlanReport } from "../report/planReportAction";
import { preparePlanCsv } from "../services/planCsvAction";
import { parsePlanDocument, PlanDocumentError } from "../services/planDocument";
import { cancelPlanAutoCoverage, showViewedPeriodCoverage } from "../services/planAutoCoverage";
import {
  NEEDS_SECURE_CONTEXT_TEXT, planEvaluationKey, planPeriodStatuses, planPeriodUnion, planPeriodViews, planRadarProfileNotice, planViewedPeriod,
  usePlanStore,
} from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { showSidebarTab } from "../store/sidebarTabStore";
import { useVectorStore } from "../store/vectorStore";
import { formatPlanHa, formatPlanPct, formatPlanPoints } from "../report/planReport";
import { PLAN_MAX_RADARS } from "../types/plan";
import type {
  Plan, PlanPeriod, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar, PlanRadarId, PlanRadarStatus,
  PlanRadarView,
} from "../types/plan";
import { planRadarStatus } from "../utils/planCalc";
import { PlanAnalyzeInViewer, relationText, usePlanViewerRelations } from "./PlanAnalyzeInViewer";
import { SECTION_HEADER, useConfirmKeys, useReturnFocus } from "./confirmFocus";
import { ViewConfirm, useViewPeriodRequest } from "./PlanPeriodBar";
import { PlanCoverageChart, planCoverageSummary } from "./PlanCoverageChart";
import { Section } from "./ui/Section";
import { SidebarFooterSlotContext } from "./ui/sidebarFooterSlot";
import "./PlanningPanel.css";

const MAX_PLAN_FILE_BYTES = 1024 * 1024;

const TEXT = {
  intro: "Planifica dónde va cada radar a medida que avanza la excavación.",
  honesty: "Ayuda geométrica: no simula señal ni detección, y la sugerencia no garantiza la mejor posición.",
  secureContext: "Guardar el plan necesita un contexto seguro (https o localhost).",
  needsSecureContext: NEEDS_SECURE_CONTEXT_TEXT,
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
const isNum = (value: number | null): value is number => value !== null && Number.isFinite(value);
const fmtPct = (value: number | null): string => (isNum(value) ? `${fmtFixed(value, 1)} %` : "—");
const fmtHa = (m2: number | null): string => (isNum(m2) ? `${fmtFixed(m2 / 10000, 2)} ha` : "—");
const fmtPlain = (value: number): string => comma(String(value));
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
/**
 * Lleva al usuario a la sección «Sugerir ubicación»: muestra la pestaña «Análisis», abre la sección si está plegada (en
 * el mismo clic: `click()` funciona aunque el panel siga oculto) y la deja a la vista. El desplazamiento y el foco
 * esperan un cuadro, hasta que la pestaña se muestre: App restaura el desplazamiento de cada pestaña al cambiar y lo
 * pisaría. El foco va al encabezado de «Sugerir» (el botón pulsado queda en el panel que se oculta); si queda bajo la
 * fila de pestañas o el pie fijos, App lo corrige al recibirlo.
 */
function openSuggestSection(): void {
  showSidebarTab("analisis");
  const host = document.querySelector<HTMLElement>('[data-section="suggest"]');
  const toggle = host?.querySelector<HTMLButtonElement>(".cs-section-toggle");
  if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
  requestAnimationFrame(() => {
    host?.scrollIntoView?.({ block: "nearest" });
    toggle?.focus({ preventScroll: true });
  });
}

// ---- Piezas pequeñas ----
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
  );
}

/** Campo de texto que edita un borrador y lo entrega al salir (o con Enter); si el valor no cambia, vuelve. */
interface DraftFieldProps {
  label: string;
  value: string;
  onCommit: (draft: string) => void;
  title?: string;
  inputMode?: "decimal" | "text";
}
function DraftField({ label, value, onCommit, title, inputMode }: DraftFieldProps) {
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
    planPeriodStatuses(period.id, { plan, terrains }).forEach((status, index) => {
      if (RELOCATE.has(status)) flagged.add(index);
    });
  }
  const n = plan.periods.length;
  const m = plan.radars.length;
  const periods = `${n} ${n === 1 ? "período" : "períodos"}`;
  return `${periods} · ${m} ${m === 1 ? "equipo" : "equipos"} · ${flagged.size} por reubicar`;
}

// ---- Período que espera su terreno guardado ----
/**
 * Adonde vuelve el foco al descartar la huella (el bloque «Usar otro terreno» se desmonta): lo más cercano al período,
 * en orden: primer botón habilitado de su bloque de terreno, primero de su detalle, su fila y, al final, el encabezado.
 */
function periodFocusFallback(periodId: PlanPeriodId): readonly string[] {
  const id = periodId.replace(/["\\]/g, "\\$&");
  return [
    `[data-period-terrain="${id}"] button:not(:disabled)`,
    `[data-period-detail="${id}"] button:not(:disabled)`,
    `[data-period-row="${id}"]`,
    SECTION_HEADER,
  ];
}

/** «Usar otro terreno»: salida del período pendiente, con confirmación en línea (sin `confirm()` nativo). */
function PendingTerrain({ period }: { period: PlanPeriod }) {
  const secure = hasSecureContext();
  const [asking, setAsking] = useState(false);
  const loading = usePlanStore((s) => s.terrainLoading !== null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const fallback = useMemo(() => periodFocusFallback(period.id), [period.id]);
  const markReturn = useReturnFocus(asking, openerRef, loading, fallback);
  const cancel = useCallback(() => {
    markReturn();
    setAsking(false);
  }, [markReturn]);
  useConfirmKeys(asking, confirmRef, cancel);
  if (!asking) {
    return (
      <div className="plan-pending field-row">
        <button type="button" className="btn-compact" ref={openerRef} disabled={loading || !secure}
          title={secure ? undefined : TEXT.needsSecureContext}
          onClick={() => setAsking(true)}>
          Usar otro terreno
        </button>
      </div>
    );
  }
  const discard = (): void => {
    markReturn();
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
        <button type="button" className="btn-compact primary" ref={confirmRef} onClick={discard}>
          Descartar huella
        </button>
        <button type="button" className="btn-compact" onClick={cancel}>Cancelar</button>
      </span>
    </div>
  );
}

// ---- Detalle de un equipo ----
/** Este y norte del equipo, y los botones que lo colocan. */
interface RadarPlacementProps {
  period: PlanPeriod;
  radar: PlanRadar;
  placement: PlanPlacement;
}
function RadarPlacement({ period, radar, placement }: RadarPlacementProps) {
  const place = (x: number, y: number): void => {
    usePlanStore.getState().placeRadar(period.id, radar.id, { x, y }, "manual");
  };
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
  const useCurrent = (): void => usePlanStore.getState().placeRadarAtCurrentPosition(period.id, radar.id);
  const notInstalled = (): void => usePlanStore.getState().placeRadar(period.id, radar.id, "not_installed", "manual");
  return (
    <>
      <div className="plan-detail-pair field-row">
        <DraftField label="Este (m)" value={currentEast} onCommit={moveEast} inputMode="decimal" />
        <DraftField label="Norte (m)" value={currentNorth} onCommit={moveNorth} inputMode="decimal" />
      </div>
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={useCurrent}>Usar posición actual</button>
        <button type="button" className="btn-compact" onClick={notInstalled}>Sin instalar</button>
      </div>
    </>
  );
}

/** «Sugerir ubicación»: solo con el período visto en el visor; si no, avisa qué falta. */
function SuggestButton({ period, radar }: { period: PlanPeriod; radar: PlanRadar }) {
  const viewed = usePlanStore((s) => planViewedPeriod(s));
  const [needView, setNeedView] = useState(false);
  useEffect(() => { setNeedView(false); }, [period.id, radar.id, viewed]);
  const suggest = (): void => {
    if (viewed?.periodId !== period.id) {
      setNeedView(true);
      return;
    }
    setNeedView(false);
    if (usePlanStore.getState().prepareSuggestionFor(radar.id)) openSuggestSection();
  };
  return (
    <>
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={suggest}>Sugerir ubicación</button>
      </div>
      {needView && <div className="plan-note" role="status">{TEXT.suggestNeedView}</div>}
    </>
  );
}

/** Cifras del equipo en el período: «Sin calcular» si falta el cálculo vigente y «—» si no está operativo. */
function RadarFigures({ view, hasArea }: { view: PlanRadarView; hasArea: boolean }) {
  const coverage = view.coverage;
  const operational = view.status === "OPERATIONAL";
  const pending = operational && coverage === null;
  const dash = "—";
  const figure = (value: string): string => (pending ? "Sin calcular" : operational ? value : dash);
  const loss = view.usefulLossPts !== null ? formatPlanPoints(view.usefulLossPts) : "Sin calcular";
  return (
    <div className="plan-figs">
      <Figure label="Cobertura útil" value={figure(fmtPct(coverage?.usefulPct ?? null))} />
      <Figure label="Visibilidad" value={figure(fmtPct(coverage?.visiblePct ?? null))} />
      <Figure label="Área útil" value={figure(fmtHa(coverage?.usefulAreaM2 ?? null))} />
      {hasArea && <Figure label="Cobertura del área" value={figure(fmtPct(coverage?.areaUsefulPct ?? null))} />}
      <Figure label="Cambio desde la instalación" value={!operational ? dash : loss} />
    </div>
  );
}

interface RadarDetailProps {
  plan: Plan;
  period: PlanPeriod;
  periodIndex: number;
  radar: PlanRadar;
  radarIndex: number;
  view: PlanRadarView;
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
  hasArea: boolean;
}
function RadarDetail({ plan, period, periodIndex, radar, radarIndex, view, terrains, hasArea }: RadarDetailProps) {
  const inViewer = usePlanViewerRelations().find((relation) => relation.radarId === radar.id);
  const placement = period.placements[radarIndex]!.placement;
  const profileNotice = planRadarProfileNotice(radar.id, plan);
  const warning = unusableNotice(plan, terrains, periodIndex, radarIndex, view);
  const noTerrain = view.status === "NO_DATA" && !terrains.has(period.id);
  const status = noTerrain ? "Sin terreno" : STATUS_TEXT[view.status];
  const store = usePlanStore.getState;
  return (
    <div className="plan-detail">
      <div className="plan-detail-line"><span className="plan-status" data-status={view.status}>{status}</span></div>
      {inViewer && <div className="plan-detail-line">{relationText(inViewer.number)}</div>}
      {warning && <div className="plan-warning">{warning}</div>}
      {profileNotice === "profile_changed" && (
        <div className="plan-note">El perfil cambió desde que se guardó el plan</div>
      )}
      {profileNotice === "profile_missing" && <div className="plan-note">Perfil no instalado en este equipo</div>}
      <RadarPlacement period={period} radar={radar} placement={placement} />
      <SuggestButton period={period} radar={radar} />
      <RadarFigures view={view} hasArea={hasArea} />
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={() => store().replaceRadarParams(radar.id)}>
          Reemplazar con el radar actual
        </button>
        <button type="button" className="btn-compact" onClick={() => store().removeRadar(radar.id)}>
          Quitar equipo
        </button>
      </div>
    </div>
  );
}

// ---- Detalle de un período ----
type TerrainRef = PlanPeriodTerrain["ref"];
const terrainText = (terrain: PlanPeriodTerrain | undefined, ref: TerrainRef | null | undefined): string =>
  terrain && ref ? `Terreno: malla ${ref.cols} × ${ref.rows} celdas de ${fmtPlain(ref.resolution)} m` : "Sin terreno";

/** Terreno del período: su malla, el archivo STL / DXF y «Ver en el visor» con su confirmación. */
function PeriodTerrain({ period, terrain }: { period: PlanPeriod; terrain: PlanPeriodTerrain | undefined }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const terrainLoading = usePlanStore((s) => s.terrainLoading);
  const secure = hasSecureContext();
  const { pending, busy, request, confirm, cancel } = useViewPeriodRequest();
  const ref = terrain?.ref ?? period.terrainRef;
  return (
    <>
      <div className="plan-detail-line">
        <span className="plan-terrain">{terrainText(terrain, ref)}</span>
      </div>
      <div className="plan-detail-actions field-row" data-period-terrain={period.id}>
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
      {pending !== null && <ViewConfirm key={pending} periodId={pending} onConfirm={confirm} onCancel={cancel} />}
    </>
  );
}

/** Cifras de la red (unión) y del área a monitorear del período. */
interface PeriodSummaryProps {
  plan: Plan;
  period: PlanPeriod;
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
}
function PeriodSummary({ plan, period, terrains }: PeriodSummaryProps) {
  const results = usePlanStore((s) => s.results);
  const area = period.areas[0];
  const union = planPeriodUnion(period.id, { plan, terrains, results });
  // Mismos formateadores y mismo criterio que el PDF (planReport.ts): el área solo si el período la tiene.
  const networkLine = union
    ? `Red (unión): cobertura útil ${formatPlanPct(union.usefulPct)} · área útil ${formatPlanHa(union.usefulAreaM2)}`
      + (area ? ` · cobertura del área ${formatPlanPct(union.areaUsefulPct)}` : "")
    : "Red (unión): Sin calcular";
  return (
    <>
      <div className="plan-detail-line plan-network-line">{networkLine}</div>
      {area && (
        <div className="plan-detail-line">{`Área a monitorear: ${fmtFixed(polygonAreaHa(area.vertices), 2)} ha`}</div>
      )}
      {area && union && union.areaUsefulPct === null && (
        <div className="plan-note">El área no tiene datos en este período.</div>
      )}
    </>
  );
}

interface PeriodDetailProps extends PeriodSummaryProps {
  onClose: () => void;
  onMessage: (message: string | null) => void;
}
function PeriodDetail({ plan, period, terrains, onClose, onMessage }: PeriodDetailProps) {
  const store = usePlanStore.getState;
  const area = period.areas[0];
  const useDrawnArea = (): void => {
    onMessage(null);
    store().setPeriodArea(period.id, "drawn");
  };
  const removePeriod = (): void => {
    onClose();
    store().removePeriod(period.id);
  };
  return (
    <div className="plan-detail" data-period-detail={period.id}>
      <div className="plan-detail-pair field-row">
        <DraftField label="Nombre" value={period.name} onCommit={(text) => store().renamePeriod(period.id, text)} />
        <label className="plan-field">
          <span className="plan-field-label">Fecha (opcional)</span>
          <input type="date" value={period.date ?? ""}
            onChange={(event) => store().setPeriodDate(period.id, event.target.value || null)} />
        </label>
      </div>
      <PeriodTerrain period={period} terrain={terrains.get(period.id)} />
      <PlanAnalyzeInViewer periodId={period.id} />
      <PeriodSummary plan={plan} period={period} terrains={terrains} />
      <div className="plan-detail-actions field-row">
        <button type="button" className="btn-compact" onClick={useDrawnArea}>Usar el área dibujada</button>
        {area && (
          <button type="button" className="btn-compact" onClick={() => store().setPeriodArea(period.id, null)}>
            Quitar área
          </button>
        )}
      </div>
      <div className="plan-detail-actions field-row">
        <button
          type="button"
          className="btn-compact"
          disabled={plan.periods.length <= 1}
          onClick={removePeriod}
        >
          Quitar período
        </button>
      </div>
    </div>
  );
}

// ---- Listas de períodos y de equipos ----
interface PeriodRowProps extends PeriodDetailProps {
  waiting: boolean;
  open: boolean;
  onSelect: (period: PlanPeriod) => void;
}
function PeriodRow({ plan, period, terrains, waiting, open, onSelect, onClose, onMessage }: PeriodRowProps) {
  const results = usePlanStore((s) => s.results);
  const counts = periodCounts(plan, terrains, period);
  const union = planPeriodUnion(period.id, { plan, terrains, results });
  const hasNetwork = union && union.usefulPct !== null && Number.isFinite(union.usefulPct);
  const network = hasNetwork ? `red ${formatPlanPct(union.usefulPct)}` : "red —";
  const tone = !counts ? "none" : counts.relocate > 0 ? "warn" : "ok";
  const summary = waiting
    ? "Falta el terreno: elegir archivo"
    : counts ? `${counts.operational} operativos · ${counts.relocate} por reubicar` : "Sin terreno";
  return (
    <div className="plan-item">
      <button type="button" className="plan-row plan-period-row" aria-expanded={open} data-period-row={period.id}
        onClick={() => onSelect(period)}>
        <span className="plan-dot" data-tone={tone} aria-hidden="true" />
        <span className="plan-name" title={period.name}>{period.name}</span>{" "}
        {period.date && <><span className="plan-date">{fmtShortDate(period.date)}</span>{" "}</>}
        <span className="plan-counts" title={`${summary} · ${network}`}>{summary}</span>{" "}
        <span className="plan-sep" aria-hidden="true">·</span>{" "}
        <span className="plan-network" title={NETWORK_TITLE}>{network}</span>
      </button>
      {waiting && <PendingTerrain period={period} />}
      {open && <PeriodDetail plan={plan} period={period} terrains={terrains} onClose={onClose} onMessage={onMessage} />}
    </div>
  );
}

interface PeriodListProps {
  plan: Plan;
  openPeriod: PlanPeriodId | null;
  onSelect: (period: PlanPeriod) => void;
  onClose: () => void;
  onMessage: (message: string | null) => void;
}
function PeriodList({ plan, openPeriod, onSelect, onClose, onMessage }: PeriodListProps) {
  const terrains = usePlanStore((s) => s.terrains);
  const pendingTerrains = usePlanStore((s) => s.pendingTerrains);
  return (
    <div className="plan-list" role="group" aria-label="Períodos">
      {plan.periods.map((period) => (
        <PeriodRow key={period.id} plan={plan} period={period} terrains={terrains}
          waiting={pendingTerrains.includes(period.id)} open={openPeriod === period.id}
          onSelect={onSelect} onClose={onClose} onMessage={onMessage} />
      ))}
    </div>
  );
}

interface RadarRowProps {
  radar: PlanRadar;
  view: PlanRadarView;
  terrains: ReadonlyMap<PlanPeriodId, PlanPeriodTerrain>;
  selected: PlanPeriod;
  inViewer: number | undefined;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}
function RadarRow({ radar, view, terrains, selected, inViewer, open, onToggle, children }: RadarRowProps) {
  const operational = view.status === "OPERATIONAL";
  const noTerrain = view.status === "NO_DATA" && !terrains.has(selected.id);
  const status = noTerrain ? "Sin terreno" : STATUS_TEXT[view.status];
  const figure = !operational ? "—" : view.coverage ? fmtPct(view.coverage.usefulPct) : "Sin calcular";
  return (
    <div className="plan-item">
      <button type="button" className="plan-row plan-radar-row" aria-expanded={open}
        title={inViewer !== undefined ? relationText(inViewer) : undefined} onClick={onToggle}>
        <span className="plan-swatch" style={{ background: radar.color }} aria-hidden="true" />
        <span className="plan-name">{`Equipo ${radar.number}`}</span>{" "}
        <span className="plan-model" title={radar.params.modelName}>{radar.params.modelName}</span>{" "}
        <span className="plan-status-text" title={status}>{status}</span>{" "}
        <span className="plan-cover">{figure}</span>
      </button>
      {open && children}
    </div>
  );
}

interface RadarListProps {
  plan: Plan;
  openRadar: PlanRadarId | null;
  setOpenRadar: (id: PlanRadarId | null) => void;
  setMessage: (message: string | null) => void;
}
function RadarList({ plan, openRadar, setOpenRadar, setMessage }: RadarListProps) {
  const terrains = usePlanStore((s) => s.terrains);
  const results = usePlanStore((s) => s.results);
  const selectedPeriodId = usePlanStore((s) => s.selectedPeriodId);
  const inViewerNumber = new Map(usePlanViewerRelations().map((relation) => [relation.radarId, relation.number]));
  const selected = plan.periods.find((p) => p.id === selectedPeriodId) ?? null;
  if (!selected || plan.radars.length === 0) return null;
  const selectedIndex = plan.periods.indexOf(selected);
  const views = planPeriodViews(selected.id, { plan, terrains, results });
  return (
    <div className="plan-list" role="group" aria-label="Equipos">
      {plan.radars.map((radar, index) => {
        const view = views[index];
        if (!view) return null;
        const open = openRadar === radar.id;
        const toggle = (): void => {
          setMessage(null);
          setOpenRadar(open ? null : radar.id);
        };
        return (
          <RadarRow key={radar.id} radar={radar} view={view} terrains={terrains} selected={selected}
            inViewer={inViewerNumber.get(radar.id)} open={open}
            onToggle={toggle}>
            <RadarDetail plan={plan} period={selected} periodIndex={selectedIndex} radar={radar} radarIndex={index}
              view={view} terrains={terrains} hasArea={selected.areas.length > 0} />
          </RadarRow>
        );
      })}
    </div>
  );
}

// ---- Contenido del panel ----
type SetMessage = (message: string | null) => void;

/** «Agregar período»: al final de la sección «Períodos». */
function AddPeriodRow({ setMessage }: { setMessage: SetMessage }) {
  const addPeriod = (): void => {
    setMessage(null);
    usePlanStore.getState().addPeriod();
  };
  return (
    <div className="plan-add field-row">
      <button type="button" className="btn-compact" onClick={addPeriod}>Agregar período</button>
    </div>
  );
}

/** «Agregar equipo»: al final de la sección «Equipos». */
function AddRadarRow({ plan, setMessage }: { plan: Plan; setMessage: SetMessage }) {
  const addRadar = (): void => {
    setMessage(null);
    if (plan.radars.length >= PLAN_MAX_RADARS) setMessage(TEXT.maxRadars);
    else if (useAnalysisStore.getState().selectedRadarId === null) setMessage(TEXT.noProfile);
    else usePlanStore.getState().addRadarFromCurrent();
  };
  return (
    <div className="plan-add field-row">
      <button type="button" className="btn-compact" onClick={addRadar}>Agregar equipo</button>
    </div>
  );
}

function PlanNotice() {
  const notice = usePlanStore((s) => s.notice);
  if (!notice) return null;
  return (
    <div className="plan-note plan-notice" role="status">
      <span className="plan-notice-text">{notice}</span>
      <button type="button" className="plan-icon-btn" aria-label="Cerrar aviso" title="Cerrar aviso"
        onClick={() => {
          usePlanStore.getState().dismissNotice();
          // El botón se desmonta con el aviso: el foco va al encabezado del plan (mismo patrón que `useReturnFocus`).
          document.querySelector<HTMLElement>(SECTION_HEADER)?.focus();
        }}>
        <Icon><path d="M6 6l12 12" /><path d="M18 6L6 18" /></Icon>
      </button>
    </div>
  );
}

interface PlanContentProps {
  plan: Plan;
  openPeriod: PlanPeriodId | null;
  openRadar: PlanRadarId | null;
  setOpenPeriod: (updater: (open: PlanPeriodId | null) => PlanPeriodId | null) => void;
  setOpenRadar: (id: PlanRadarId | null) => void;
  setMessage: SetMessage;
}

/** Resumen de «Equipos»: «{m} equipos · en {período seleccionado}» o «Sin equipos». */
function radarsSummary(plan: Plan, selectedId: PlanPeriodId | null): string {
  const m = plan.radars.length;
  if (m === 0) return "Sin equipos";
  const count = `${m} ${m === 1 ? "equipo" : "equipos"}`;
  const name = plan.periods.find((p) => p.id === selectedId)?.name;
  return name ? `${count} · en ${name}` : count;
}

/** Lo que muestra el panel con un plan abierto: gráfico, períodos, equipos del período seleccionado y ajustes. */
function PlanContent({ plan, openPeriod, openRadar, setOpenPeriod, setOpenRadar, setMessage }: PlanContentProps) {
  const terrains = usePlanStore((s) => s.terrains);
  const results = usePlanStore((s) => s.results);
  const selectedPeriodId = usePlanStore((s) => s.selectedPeriodId);
  const viewedId = usePlanStore((s) => planViewedPeriod(s)?.periodId ?? null);
  const viewedName = plan.periods.find((p) => p.id === viewedId)?.name;
  const selectPeriod = (period: PlanPeriod): void => {
    setMessage(null);
    setOpenRadar(null);
    setOpenPeriod((open) => (open === period.id ? null : period.id));
    void usePlanStore.getState().selectPeriod(period.id);
  };
  const setThreshold = (text: string): void => {
    setMessage(null);
    usePlanStore.getState().setMinedThreshold(parseDecimal(text));
  };
  return (
    <>
      <Section id="plan-chart" title="Cobertura por período" summary={planCoverageSummary(plan, terrains, results)}
        defaultOpen storageKey="geotradar-collapse-plan-chart">
        <PlanCoverageChart plan={plan} />
      </Section>
      <Section id="plan-periods" title="Períodos" summary={viewedName ? `visor: ${viewedName}` : undefined}
        defaultOpen storageKey="geotradar-collapse-plan-periods">
        <div className="plan-panel">
          <PeriodList plan={plan} openPeriod={openPeriod} onSelect={selectPeriod} onMessage={setMessage}
            onClose={() => setOpenPeriod(() => null)} />
          <AddPeriodRow setMessage={setMessage} />
        </div>
      </Section>
      <Section id="plan-radars" title="Equipos" summary={radarsSummary(plan, selectedPeriodId)}
        defaultOpen storageKey="geotradar-collapse-plan-radars">
        <div className="plan-panel">
          <RadarList plan={plan} openRadar={openRadar} setOpenRadar={setOpenRadar} setMessage={setMessage} />
          <AddRadarRow plan={plan} setMessage={setMessage} />
        </div>
      </Section>
      <Section id="plan-settings" title="Ajustes del plan" summary={`umbral ${fmtPlain(plan.minedThresholdM)} m`}
        defaultOpen={false} storageKey="geotradar-collapse-plan-settings">
        <div className="plan-threshold field-row">
          <DraftField
            label="Umbral de minado (m)"
            value={fmtPlain(plan.minedThresholdM)}
            title="Una posición queda minada si el terreno baja más que este valor respecto de la cota de instalación."
            inputMode="decimal"
            onCommit={setThreshold}
          />
        </div>
      </Section>
    </>
  );
}

function PlanStart({ secure, setMessage }: { secure: boolean; setMessage: SetMessage }) {
  const terrainLoading = usePlanStore((s) => s.terrainLoading);
  const store = usePlanStore.getState;
  const loadExample = (): void => {
    setMessage(null);
    const token = cancelPlanAutoCoverage();
    void (async () => {
      await store().loadExamplePlan();
      await showViewedPeriodCoverage("P1", token, usePlanStore.getState().plan);
    })();
  };
  const startEmpty = (): void => {
    setMessage(null);
    cancelPlanAutoCoverage();
    store().newPlan();
  };
  return (
    <>
      <p className="plan-intro">{TEXT.intro}</p>
      <div className="plan-start field-row">
        <button type="button" className="btn-compact primary" disabled={terrainLoading !== null || !secure}
          title={secure ? undefined : TEXT.needsSecureContext}
          onClick={loadExample}>
          {terrainLoading !== null ? "Cargando…" : "Plan de ejemplo"}
        </button>
        <button type="button" className="btn-compact" disabled={terrainLoading !== null} onClick={startEmpty}>
          Nuevo plan
        </button>
      </div>
    </>
  );
}

// ---- Exportar y calcular ----
/** PDF y CSV del plan: genera, descarga y traduce el error a un mensaje; `exporting` bloquea los botones. */
function usePlanExport(setMessage: (message: string | null) => void) {
  const [exporting, setExporting] = useState<"pdf" | "csv" | null>(null);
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
  return { exporting, runExport };
}

/**
 * «Calcular todos» y el texto de progreso: «Calculando período i de n…» con un lote de «Calcular todos»; fuera de un
 * lote, «Calculando la cifra de «{período}»…» (el período en curso cambia al pasar al siguiente de la cola).
 */
function useCalculateAll(plan: Plan, setMessage: (message: string | null) => void) {
  const terrains = usePlanStore((s) => s.terrains);
  const results = usePlanStore((s) => s.results);
  const evaluation = usePlanStore((s) => s.evaluation);
  const expectedPeriods = useRef(0);
  const previousStatus = useRef(evaluation.status);
  useEffect(() => {
    if (previousStatus.current === "running" && evaluation.status !== "running") expectedPeriods.current = 0;
    previousStatus.current = evaluation.status;
  }, [evaluation.status]);
  const calculateAll = (): void => {
    setMessage(null);
    expectedPeriods.current = plan.periods.filter((p) => {
      if (!terrains.has(p.id)) return false;
      const key = planEvaluationKey(p.id, { plan, terrains });
      return key === null || results.get(p.id)?.evaluationKey !== key;
    }).length;
    void usePlanStore.getState().evaluateAll();
  };
  const several = expectedPeriods.current > 1;
  const shown = Math.min(evaluation.done + 1, Math.max(evaluation.total, 1));
  const total = Math.max(evaluation.total, 1);
  const periodName = plan.periods.find((p) => p.id === evaluation.periodId)?.name;
  const single = periodName ? `Calculando la cifra de «${periodName}»…` : "Calculando la cifra…";
  const progress = several ? `Calculando período ${shown} de ${total}…` : single;
  return { running: evaluation.status === "running", progress, calculateAll };
}

function PlanFooter({ plan, setMessage }: { plan: Plan; setMessage: (message: string | null) => void }) {
  const terrains = usePlanStore((s) => s.terrains);
  const { exporting, runExport } = usePlanExport(setMessage);
  const { running, progress, calculateAll } = useCalculateAll(plan, setMessage);
  return (
    <div className="plan-footer">
      {running && (
        <div className="plan-progress" role="status" aria-live="polite">
          <span className="plan-progress-text" title={progress}>{progress}</span>
          <button type="button" className="btn-compact" onClick={() => usePlanStore.getState().cancelEvaluation()}>
            Cancelar
          </button>
        </div>
      )}
      <div className="plan-footer-row field-row">
        <button type="button" className="btn-compact" disabled={running || terrains.size === 0 || exporting !== null}
          onClick={calculateAll}>
          Calcular todos
        </button>
        <button type="button" className="btn-compact" disabled={exporting !== null}
          onClick={() => void runExport("pdf")}>
          {exporting === "pdf" ? "Generando…" : "PDF del plan"}
        </button>
        <button type="button" className="btn-compact" disabled={exporting !== null}
          onClick={() => void runExport("csv")}>
          {exporting === "csv" ? "Generando…" : "CSV del plan"}
        </button>
      </div>
    </div>
  );
}

// ---- Abrir y guardar el plan ----
/** Abrir un archivo de plan: sin plan se abre directo; con plan se pide confirmación en línea antes de reemplazarlo. */
function usePlanFile(setMessage: (message: string | null) => void, onAdopt: () => void) {
  const [replaceText, setReplaceText] = useState<string | null>(null);
  const adopt = (text: string): void => {
    setReplaceText(null);
    cancelPlanAutoCoverage();
    onAdopt();
    void (async () => {
      await usePlanStore.getState().openPlanDocument(text);
      // Una apertura que termina bien deja sin efecto el aviso de un intento anterior; si falla, el error es el del store.
      if (!usePlanStore.getState().error) setMessage(null);
    })();
  };
  /** Un archivo que no sirve muestra su motivo y cierra cualquier confirmación abierta: no queda nada que «Abrir». */
  const reject = (reason: string): void => {
    setMessage(reason);
    setReplaceText(null);
  };
  const onFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setMessage(null);
    if (file.size > MAX_PLAN_FILE_BYTES) {
      reject(TEXT.tooBig);
      return;
    }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      reject(TEXT.openFailed);
      return;
    }
    try {
      parsePlanDocument(text);
    } catch (error) {
      reject(error instanceof PlanDocumentError ? error.message : new PlanDocumentError().message);
      return;
    }
    if (usePlanStore.getState().plan) setReplaceText(text);
    else adopt(text);
  };
  return { replaceText, setReplaceText, adopt, onFile };
}

function ReplaceConfirm({ onAdopt, onCancel }: { onAdopt: () => void; onCancel: () => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useConfirmKeys(true, confirmRef, onCancel);
  return (
    <div className="plan-confirm" role="group" aria-label="Confirmar apertura del plan">
      <span className="plan-confirm-text">{TEXT.openReplace}</span>
      <span className="plan-confirm-actions">
        <button type="button" className="btn-compact primary" ref={confirmRef} onClick={onAdopt}>Abrir</button>
        <button type="button" className="btn-compact" onClick={onCancel}>Cancelar</button>
      </span>
    </div>
  );
}

/** Acciones del encabezado del plan: la nota de honestidad, «Abrir plan» y «Guardar plan». */
interface PlanActionsProps {
  plan: Plan | null;
  secure: boolean;
  openPlanRef: RefObject<HTMLButtonElement | null>;
  onFile: (file: File | undefined) => Promise<void>;
  setMessage: (message: string | null) => void;
}
function PlanActions({ plan, secure, openPlanRef, onFile, setMessage }: PlanActionsProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const saveLabel = secure ? "Guardar plan" : TEXT.secureContext;
  const save = (): void => {
    setMessage(null);
    const saved = usePlanStore.getState().exportPlanDocument();
    if (saved) downloadBlob(new Blob([saved.text], { type: "application/json" }), saved.filename);
  };
  return (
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
      <button type="button" className="plan-icon-btn" aria-label={saveLabel} title={saveLabel}
        disabled={!plan || !secure} onClick={save}>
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
}

// ---- Panel ----
/** Pie del plan: la alerta (`message ?? storeError`) sobre «PlanFooter»; sin plan solo puede haber alerta. */
interface PlanFootBlockProps {
  plan: Plan | null;
  shown: string | null;
  setMessage: SetMessage;
}
function PlanFootBlock({ plan, shown, setMessage }: PlanFootBlockProps) {
  if (!plan && !shown) return null;
  return (
    <>
      {shown && <div className="plan-error" role="alert">{shown}</div>}
      {plan && <PlanFooter plan={plan} setMessage={setMessage} />}
    </>
  );
}

export function PlanningPanel() {
  const plan = usePlanStore((s) => s.plan);
  const terrains = usePlanStore((s) => s.terrains);
  const storeError = usePlanStore((s) => s.error);
  const footerSlot = useContext(SidebarFooterSlotContext);
  // La vigencia de las cifras depende de la política y de la métrica; se vuelve a leer cuando cambian.
  useQualityPolicyStore((s) => s.policy);
  useVectorStore((s) => s.visualizationMode);

  const [openPeriod, setOpenPeriod] = useState<PlanPeriodId | null>(null);
  const [openRadar, setOpenRadar] = useState<PlanRadarId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const openPlanRef = useRef<HTMLButtonElement>(null);
  const { replaceText, setReplaceText, adopt, onFile } = usePlanFile(setMessage, () => {
    setOpenPeriod(null);
    setOpenRadar(null);
  });
  const markReturn = useReturnFocus(replaceText !== null, openPlanRef);
  const cancelReplace = useCallback(() => {
    markReturn();
    setReplaceText(null);
  }, [markReturn, setReplaceText]);

  const confirmReplace = (text: string): void => {
    markReturn();
    adopt(text);
  };

  const secure = hasSecureContext();
  const shown = message ?? storeError;
  const summary = summaryText(plan, terrains);
  const footer = <PlanFootBlock plan={plan} shown={shown} setMessage={setMessage} />;
  return (
    <section className="plan-root" data-section="planning" aria-label="Plan de monitoreo">
      <div className="plan-head" tabIndex={-1}>
        <span className="plan-head-summary" title={summary}>{summary}</span>
        <PlanActions plan={plan} secure={secure} openPlanRef={openPlanRef} onFile={onFile} setMessage={setMessage} />
      </div>
      <div className="plan-panel plan-top">
        {!secure && <div className="plan-warning plan-secure-note">{TEXT.needsSecureContext}</div>}
        {replaceText !== null && (
          <ReplaceConfirm onAdopt={() => confirmReplace(replaceText)} onCancel={cancelReplace} />
        )}
        <PlanNotice />
        {!plan && <PlanStart secure={secure} setMessage={setMessage} />}
      </div>
      {plan && (
        <PlanContent plan={plan} openPeriod={openPeriod} openRadar={openRadar} setOpenPeriod={setOpenPeriod}
          setOpenRadar={setOpenRadar} setMessage={setMessage} />
      )}
      {footerSlot ? createPortal(footer, footerSlot) : <div className="plan-panel plan-inline-foot">{footer}</div>}
    </section>
  );
}

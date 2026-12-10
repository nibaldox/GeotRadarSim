/**
 * P3 · el panel del plan vive en la pestaña «Plan» (DESIGN §5 y §6.2): sin encabezado plegable, `.plan-head`, las 4
 * secciones con sus aperturas y resúmenes, el pie por portal a la ranura (o en línea sin ella) y «Sugerir ubicación»
 * como salto a «Análisis». Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { PlanningPanel } from "./PlanningPanel";
import { SECTION_HEADER } from "./PlanPeriodBar";
import { SidebarFooterSlotContext } from "./ui/sidebarFooterSlot";
import { planEvaluationKey, usePlanStore } from "../store/planStore";
import { useSidebarTabStore } from "../store/sidebarTabStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import type { Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain, PlanRadar } from "../types/plan";

/** Texto de `PlanningPanel.tsx` (para afirmar lo que ya no contiene). */
async function readPlanningSource(): Promise<string> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string, encoding: string): string };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return fs.readFileSync(`${cwd}/src/components/PlanningPanel.tsx`, "utf8");
}
const planningSource = await readPlanningSource();

const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] },
};
const IDLE = { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null } as const;

const root = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(root());
const inner = (id: string): HTMLElement => root().querySelector(`[data-section="${id}"]`) as HTMLElement;
const toggleOf = (id: string): HTMLButtonElement => inner(id).querySelector(".cs-section-toggle") as HTMLButtonElement;
const summaryOf = (id: string): string => inner(id).querySelector(".cs-section-summary")?.textContent ?? "";

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64),
    fileBytes: 8, resolution: 10, rows: 30, cols: 30,
    bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 },
    gridSha256: (id === "P1" ? "b" : "c").repeat(64) }, { terrain_id: `plan-test-${id}`, epoch });
}

/** Dos períodos con terreno y `radars` equipos instalados en el primero. */
function seed(radars = 1): void {
  const ids: PlanPeriodId[] = ["P1", "P2"];
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>(ids.map((id, i) => [id, tiny(id, i + 1)]));
  const radarList: PlanRadar[] = Array.from({ length: radars }, (_, i) =>
    ({ id: `R${i + 1}` as PlanRadar["id"], number: i + 1, color: `#ff44${i}${i}`, params: PARAMS }));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2.5, radars: radarList, nextRadarNumber: radars + 1, nextPeriodNumber: 3,
    periods: ids.map((id, i) => ({ id, name: i === 0 ? "Actual" : "Año 1", date: null,
      terrainRef: terrains.get(id)!.ref, areas: [],
      placements: radarList.map((radar) => ({ radarId: radar.id, placement: { kind: "not_installed" as const } })) })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null, terrainLoading: null, evaluation: IDLE });
}

function newSlot(): HTMLElement {
  const slot = document.createElement("div");
  slot.className = "sidebar-footer-plan";
  document.body.append(slot);
  return slot;
}

beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  useSidebarTabStore.setState({ tab: "plan" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.querySelectorAll(".sidebar-footer-plan, [data-section=\"suggest\"]").forEach((node) => node.remove());
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  usePlanStore.getState().clearPlan();
});

describe("PlanningPanel en la pestaña Plan: raíz y encabezado", () => {
  it("la raíz es una región «Plan de monitoreo» sin encabezado plegable «Planificación»", () => {
    seed();
    render(<PlanningPanel />);
    expect(root().tagName).toBe("SECTION");
    expect(root()).toHaveAttribute("aria-label", "Plan de monitoreo");
    expect(root().classList.contains("cs-section")).toBe(false);
    expect(panel().queryByRole("button", { name: /Planificación/u })).toBeNull();
    expect(root().querySelector(":scope > .cs-section-header")).toBeNull();
    expect(root().textContent).not.toContain("Planificación");
  });

  it("`.plan-head` es enfocable por programa, lleva el resumen con elipsis y title, y las acciones", () => {
    seed(2);
    render(<PlanningPanel />);
    const head = root().querySelector<HTMLElement>(".plan-head")!;
    expect(head.getAttribute("tabindex")).toBe("-1");
    const summary = head.querySelector<HTMLElement>(".plan-head-summary")!;
    expect(summary).toHaveTextContent("2 períodos · 2 equipos · 0 por reubicar");
    expect(summary).toHaveAttribute("title", "2 períodos · 2 equipos · 0 por reubicar");
    for (const name of ["Abrir plan", "Guardar plan"]) {
      expect(within(head).getByRole("button", { name })).toHaveAttribute("title", name);
    }
    expect(within(head).getByRole("img", { name: /Ayuda geométrica/u })).toBeInTheDocument();
    expect(SECTION_HEADER).toBe('[data-section="planning"] .plan-head');
    expect(document.querySelector(SECTION_HEADER)).toBe(head);
  });

  it("sin plan: «Sin plan» en `.plan-head`, `PlanStart` y ninguna sección interna ni pie", () => {
    render(<PlanningPanel />);
    expect(root().querySelector(".plan-head-summary")).toHaveTextContent("Sin plan");
    expect(panel().getByRole("button", { name: "Plan de ejemplo" })).toBeEnabled();
    expect(panel().getByRole("button", { name: "Nuevo plan" })).toBeEnabled();
    expect(root().querySelector(".cs-section")).toBeNull();
    expect(panel().queryByRole("button", { name: "Calcular todos" })).toBeNull();
  });

  it("al cerrar el aviso con «×», el foco va a `.plan-head`", () => {
    seed();
    usePlanStore.setState({ notice: "Aviso sintético." });
    render(<PlanningPanel />);
    const close = panel().getByRole("button", { name: "Cerrar aviso" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(root().querySelector(".plan-head"));
  });

  it("el aviso va arriba, antes de las secciones", () => {
    seed();
    usePlanStore.setState({ notice: "Aviso sintético." });
    render(<PlanningPanel />);
    const notice = root().querySelector(".plan-notice")!;
    const firstSection = inner("plan-chart");
    expect(notice.compareDocumentPosition(firstSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("PlanningPanel en la pestaña Plan: las cuatro secciones", () => {
  it("con plan hay cuatro secciones en orden, con su título y su apertura por defecto", () => {
    seed();
    render(<PlanningPanel />);
    const ids = Array.from(root().querySelectorAll(".cs-section")).map((node) => node.getAttribute("data-section"));
    expect(ids).toEqual(["plan-chart", "plan-periods", "plan-radars", "plan-settings"]);
    const titles = ids.map((id) => toggleOf(id!).querySelector(".cs-section-title")!.textContent);
    expect(titles).toEqual(["Cobertura por período", "Períodos", "Equipos", "Ajustes del plan"]);
    const open = ids.map((id) => toggleOf(id!).getAttribute("aria-expanded"));
    expect(open).toEqual(["true", "true", "true", "false"]);
  });

  it("«Ajustes del plan» plegada deja el umbral fuera del árbol de accesibilidad hasta abrirla", () => {
    seed();
    render(<PlanningPanel />);
    expect(panel().queryByRole("textbox", { name: "Umbral de minado (m)" })).toBeNull();
    fireEvent.click(toggleOf("plan-settings"));
    expect(panel().getByRole("textbox", { name: "Umbral de minado (m)" })).toHaveValue("2,5");
  });

  it("la sección del gráfico contiene el gráfico de cobertura", () => {
    seed();
    render(<PlanningPanel />);
    const group = within(inner("plan-chart")).getByRole("group", { name: "Cobertura útil de la red por período" });
    expect(group).toBeInTheDocument();
    expect(inner("plan-periods").querySelector(".plan-cov")).toBeNull();
    expect(within(inner("plan-periods")).getByRole("group", { name: "Períodos" })).toBeInTheDocument();
  });

  it("«Agregar período» cierra «Períodos» y «Agregar equipo» cierra «Equipos»", () => {
    seed();
    render(<PlanningPanel />);
    expect(within(inner("plan-periods")).getByRole("button", { name: "Agregar período" })).toBeInTheDocument();
    expect(within(inner("plan-periods")).queryByRole("button", { name: "Agregar equipo" })).toBeNull();
    expect(within(inner("plan-radars")).getByRole("button", { name: "Agregar equipo" })).toBeInTheDocument();
    expect(within(inner("plan-radars")).queryByRole("button", { name: "Agregar período" })).toBeNull();
  });

  it("los resúmenes: gráfico, períodos, equipos y ajustes", () => {
    seed(2);
    render(<PlanningPanel />);
    expect(summaryOf("plan-chart")).toBe("Sin calcular");
    expect(summaryOf("plan-periods")).toBe("");
    expect(summaryOf("plan-radars")).toBe("2 equipos · en Actual");
    expect(summaryOf("plan-settings")).toBe("umbral 2,5 m");
    act(() => { usePlanStore.setState({ viewed: { periodId: "P2", terrainKey: { terrain_id: "plan-test-P2", epoch: 2 },
      revision: 2 } }); });
    expect(summaryOf("plan-periods")).toBe("visor: Año 1");
    act(() => { usePlanStore.setState({ selectedPeriodId: "P2" }); });
    expect(summaryOf("plan-radars")).toBe("2 equipos · en Año 1");
  });

  it("«Equipos» dice «Sin equipos» sin equipos y «1 equipo» en singular", () => {
    seed(0);
    render(<PlanningPanel />);
    expect(summaryOf("plan-radars")).toBe("Sin equipos");
    act(() => { seed(1); });
    expect(summaryOf("plan-radars")).toBe("1 equipo · en Actual");
  });

  it("las claves de plegado son las nuevas; `geotradar-collapse-planning` ya no se usa", () => {
    seed();
    render(<PlanningPanel />);
    fireEvent.click(toggleOf("plan-chart"));
    fireEvent.click(toggleOf("plan-periods"));
    fireEvent.click(toggleOf("plan-radars"));
    fireEvent.click(toggleOf("plan-settings"));
    expect(localStorage.getItem("geotradar-collapse-plan-chart")).toBe("true");
    expect(localStorage.getItem("geotradar-collapse-plan-periods")).toBe("true");
    expect(localStorage.getItem("geotradar-collapse-plan-radars")).toBe("true");
    expect(localStorage.getItem("geotradar-collapse-plan-settings")).toBe("false");
    expect(localStorage.getItem("geotradar-collapse-planning")).toBeNull();
  });
});

/** Publica resultados con la clave de evaluación vigente (como haría «Calcular todos»). */
function publish(usefulPcts: Partial<Record<PlanPeriodId, number>>): void {
  const state = usePlanStore.getState();
  const results = new Map<PlanPeriodId, PlanPeriodResult>();
  for (const [id, usefulPct] of Object.entries(usefulPcts) as Array<[PlanPeriodId, number]>) {
    const union: PlanCoverage = { visiblePct: 50, usefulPct, usefulAreaM2: 12345, areaUsefulPct: null };
    results.set(id, { periodId: id, evaluationKey: planEvaluationKey(id, state)!, radars: [], union,
      operationalCount: 1 });
  }
  usePlanStore.setState({ results });
}

describe("PlanningPanel en la pestaña Plan: resumen del gráfico con cifras (C7)", () => {
  it("con todos los períodos calculados, el encabezado dice «red {mín} – {máx}» con las cifras reales", () => {
    seed();
    publish({ P1: 12.25, P2: 40 });
    render(<PlanningPanel />);
    expect(summaryOf("plan-chart")).toBe("red 12,3 % – 40,0 %");
    expect(inner("plan-chart").querySelector(".cs-section-summary")).toHaveAttribute("title", "red 12,3 % – 40,0 %");
  });

  it("con un solo valor, «red {x}»; con parte calculada, «{k} de {n} calculados»", () => {
    seed();
    publish({ P1: 12.25, P2: 12.25 });
    render(<PlanningPanel />);
    expect(summaryOf("plan-chart")).toBe("red 12,3 %");
    act(() => { publish({ P1: 12.25 }); });
    expect(summaryOf("plan-chart")).toBe("1 de 2 calculados");
  });

  it("el resumen sigue a los resultados: sin resultados vigentes vuelve a «Sin calcular»", () => {
    seed();
    publish({ P1: 12.25, P2: 40 });
    render(<PlanningPanel />);
    act(() => { usePlanStore.setState({ results: new Map() }); });
    expect(summaryOf("plan-chart")).toBe("Sin calcular");
  });
});

describe("PlanningPanel en la pestaña Plan: pie", () => {
  const FOOTER_BUTTONS = ["Calcular todos", "PDF del plan", "CSV del plan"];

  it("con ranura, el pie y la alerta van por portal a la ranura y no quedan dentro del panel", () => {
    seed();
    usePlanStore.setState({ error: "Error sintético del plan." });
    const slot = newSlot();
    render(<SidebarFooterSlotContext.Provider value={slot}><PlanningPanel /></SidebarFooterSlotContext.Provider>);
    for (const name of FOOTER_BUTTONS) {
      expect(within(slot).getByRole("button", { name })).toBeInTheDocument();
      expect(panel().queryByRole("button", { name })).toBeNull();
    }
    expect(within(slot).getByRole("alert")).toHaveTextContent("Error sintético del plan.");
    expect(panel().queryByRole("alert")).toBeNull();
  });

  it("la alerta queda sobre los botones del pie", () => {
    seed();
    usePlanStore.setState({ error: "Error sintético del plan." });
    const slot = newSlot();
    render(<SidebarFooterSlotContext.Provider value={slot}><PlanningPanel /></SidebarFooterSlotContext.Provider>);
    const alert = within(slot).getByRole("alert");
    const calc = within(slot).getByRole("button", { name: "Calcular todos" });
    expect(alert.compareDocumentPosition(calc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sin ranura, el pie va en línea al final del panel, después de las secciones", () => {
    seed();
    render(<PlanningPanel />);
    for (const name of FOOTER_BUTTONS) expect(panel().getByRole("button", { name })).toBeInTheDocument();
    const footer = root().querySelector(".plan-footer")!;
    expect(footer.compareDocumentPosition(inner("plan-settings")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("sin plan y sin error, la ranura queda vacía (sin franja)", () => {
    const slot = newSlot();
    render(<SidebarFooterSlotContext.Provider value={slot}><PlanningPanel /></SidebarFooterSlotContext.Provider>);
    expect(slot.childElementCount).toBe(0);
    expect(slot.matches(":empty")).toBe(true);
  });

  it("el pie sigue al plan: al borrarlo se va de la ranura", () => {
    seed();
    const slot = newSlot();
    render(<SidebarFooterSlotContext.Provider value={slot}><PlanningPanel /></SidebarFooterSlotContext.Provider>);
    expect(within(slot).getByRole("button", { name: "Calcular todos" })).toBeInTheDocument();
    act(() => { usePlanStore.getState().clearPlan(); });
    expect(slot.childElementCount).toBe(0);
  });
});

describe("PlanningPanel en la pestaña Plan: «Sugerir ubicación»", () => {
  function suggestHost(): HTMLButtonElement {
    const host = document.createElement("section");
    host.setAttribute("data-section", "suggest");
    const toggle = document.createElement("button");
    toggle.className = "cs-section-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.addEventListener("click", () => {
      expect(useSidebarTabStore.getState().tab).toBe("analisis");
      toggle.setAttribute("aria-expanded", "true");
    });
    host.append(toggle);
    document.body.append(host);
    return toggle;
  }

  function seedWithRadar(): void {
    seed();
    const terrainKey = { terrain_id: "plan-test-P1", epoch: 1 };
    const viewed = { periodId: "P1" as PlanPeriodId, terrainKey, revision: 1 };
    usePlanStore.setState({ viewed, prepareSuggestionFor: () => true,
      selectPeriod: async (id) => { usePlanStore.setState({ selectedPeriodId: id }); } });
    const plan = usePlanStore.getState().plan!;
    const placement = { kind: "installed" as const, x: 150, y: 150, heightAboveGroundM: 2, installGroundZ: 100,
      installedInPeriodId: "P1" as PlanPeriodId, azCenterDeg: null, source: "manual" as const };
    usePlanStore.setState({ plan: { ...plan, periods: plan.periods.map((p) =>
      ({ ...p, placements: p.placements.map((e) => ({ ...e, placement })) })) } });
  }

  it("cambia a «Análisis» y abre «Sugerir» en el mismo clic; el desplazamiento llega después, en un cuadro", () => {
    seedWithRadar();
    const toggle = suggestHost();
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    render(<PlanningPanel />);
    fireEvent.click(panel().getByRole("button", { name: /^Equipo 1\b/u }));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(scroll).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    frames.forEach((frame) => frame(0));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(scroll.mock.contexts[0]).toBe(document.querySelector('[data-section="suggest"]'));
  });

  it("C5: el foco llega al encabezado de «Sugerir» en el cuadro siguiente, sin desplazar otra vez", () => {
    seedWithRadar();
    const toggle = suggestHost();
    const focus = vi.spyOn(toggle, "focus");
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    render(<PlanningPanel />);
    const origin = panel().getByRole("button", { name: /^Equipo 1\b/u });
    fireEvent.click(origin);
    const opener = panel().getByRole("button", { name: "Sugerir ubicación" });
    opener.focus();
    fireEvent.click(opener);
    expect(focus).not.toHaveBeenCalled();
    frames.forEach((frame) => frame(0));
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(toggle).toHaveFocus();
  });

  it("C5: el desplazamiento del propio panel ya no corrige el pie (lo hace la barra con el foco)", () => {
    expect(planningSource).not.toContain("revealBelowStickyBars");
  });

  it("si el store rechaza la preparación, no cambia de pestaña ni abre la sección", () => {
    seedWithRadar();
    usePlanStore.setState({ prepareSuggestionFor: () => false });
    const toggle = suggestHost();
    render(<PlanningPanel />);
    fireEvent.click(panel().getByRole("button", { name: /^Equipo 1\b/u }));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(useSidebarTabStore.getState().tab).toBe("plan");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("sin el período a la vista avisa y se queda en «Plan»", () => {
    seedWithRadar();
    usePlanStore.setState({ viewed: null });
    suggestHost();
    render(<PlanningPanel />);
    fireEvent.click(panel().getByRole("button", { name: /^Equipo 1\b/u }));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(panel().getByText("Para sugerir, primero ve este período en el visor.")).toBeInTheDocument();
    expect(useSidebarTabStore.getState().tab).toBe("plan");
  });
});

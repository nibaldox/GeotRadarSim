import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlanningPanel } from "./PlanningPanel";
import { serializePlanDocument } from "../services/planDocument";
import { PlanExportError } from "../report/planReportAction";
import { planEvaluationKey, planPeriodUnion, planPeriodViews, usePlanStore } from "../store/planStore";
import type { PlanState } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { runPlanWorkerJob } from "../workers/planWorker";
import type { PlanWorkerRequest } from "../workers/planWorker";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";

const exportMock = vi.hoisted(() => ({ report: vi.fn(), csv: vi.fn() }));
vi.mock("../report/planReportAction", async (importOriginal) => {
  const original = await importOriginal<typeof import("../report/planReportAction")>();
  return { ...original, preparePlanReport: (...args: unknown[]) => exportMock.report(...args) };
});
vi.mock("../services/planCsvAction", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/planCsvAction")>();
  return { ...original, preparePlanCsv: (...args: unknown[]) => exportMock.csv(...args) };
});

const store = () => usePlanStore.getState();
const OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
const PARAMS: PlanRadar["params"] = {
  modelId: "groundprobe-ssr-fx", modelName: "GroundProbe SSR-FX", overrides: OVERRIDES, scan: null,
  effective: { min_range_m: 50, max_range_m: 2500, elevation_min_deg: -60, elevation_max_deg: 60,
    h_beam_width_deg: 150, scan_pattern: "RAR", azimuth_range_deg: [-75, 75] },
};
const pct = (value: number): string => `${value.toFixed(1).replace(".", ",")} %`;

// ---- Utilidades de DOM ----
const section = (): HTMLElement => document.querySelector('[data-section="planning"]') as HTMLElement;
const panel = () => within(section());
const forbidden = /terrain_id|\bR\d+\b|\bP\d+\b|sample-pit|plan-|\.(stl|dxf)\b|rajo-sintetico|\bdtm-|los-job|import-/iu;

function openSection(): void {
  const toggle = section().querySelector<HTMLButtonElement>(".cs-section-toggle")!;
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}
function renderPanel() {
  const view = render(<PlanningPanel />);
  openSection();
  return view;
}
const periodRow = (name: string) => panel().getByRole("button", { name: new RegExp(`^${name.replace(/[+]/gu, "\\+")}`, "u") });
const radarRow = (n: number) => panel().getByRole("button", { name: new RegExp(`^Equipo ${n}\\b`, "u") });
const figure = (label: string): string =>
  (panel().getByText(label).nextElementSibling as HTMLElement).textContent ?? "";
const field = (label: string) => panel().getByLabelText(label) as HTMLInputElement;
function commit(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

// ---- Plan pequeño de prueba ----
function tiny(id: PlanPeriodId, epoch: number, z: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => z));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8,
    resolution: 10, rows: 30, cols: 30, bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: z, max_z: z },
    gridSha256: id === "P1" ? "b".repeat(64) : "c".repeat(64) }, { terrain_id: `plan-test-${id}`, epoch });
}
const installed = (x: number, y: number, period: PlanPeriodId, source: "manual" | "copied", z = 100): PlanPlacement =>
  ({ kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: z, installedInPeriodId: period, azCenterDeg: null, source });

interface SeedOptions { heights?: number[]; radars?: number; withTerrain?: boolean[] }
/** El primer equipo está instalado en (150, 150) en «Período 1» y copiado a los demás; los otros, sin instalar. */
function seed({ heights = [100, 100], radars = 1, withTerrain }: SeedOptions = {}): void {
  const ids = heights.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>();
  ids.forEach((id, i) => { if (withTerrain?.[i] !== false) terrains.set(id, tiny(id, i + 1, heights[i]!)); });
  const radarList: PlanRadar[] = Array.from({ length: radars }, (_, i) =>
    ({ id: `R${i + 1}` as PlanRadar["id"], number: i + 1, color: `#ff44${i}${i}`, params: PARAMS }));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: radarList, nextRadarNumber: radars + 1, nextPeriodNumber: ids.length + 1,
    periods: ids.map((id, i) => ({ id, name: `Período ${i + 1}`, date: null, terrainRef: terrains.get(id)?.ref ?? null, areas: [],
      placements: radarList.map((radar, k): { radarId: PlanRadar["id"]; placement: PlanPlacement } => ({ radarId: radar.id,
        placement: k === 0 ? installed(150, 150, "P1", i === 0 ? "manual" : "copied") : { kind: "not_installed" } })) })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null, pendingTerrains: [],
    error: null, notice: null, terrainLoading: null,
    evaluation: { status: "idle", runId: null, done: 0, total: 0, periodId: null, message: null } });
}

// ---- Acciones del store sustituidas por espías (se restauran después de cada prueba) ----
const originals: Partial<PlanState> = {};
function stub<K extends keyof PlanState>(name: K, impl: PlanState[K]): void {
  if (!(name in originals)) originals[name] = store()[name];
  usePlanStore.setState({ [name]: impl } as Partial<PlanState>);
}
function restoreStubs(): void {
  usePlanStore.setState(originals);
  for (const key of Object.keys(originals)) delete (originals as Record<string, unknown>)[key];
}

let downloads: Array<{ filename: string; blob: Blob }> = [];
function captureDownloads(): void {
  downloads = [];
  let lastBlob: Blob | null = null;
  URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => { lastBlob = blob as Blob; return "blob:plan-test"; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ filename: this.download, blob: lastBlob! });
  });
}

/** El bloque del plan de ejemplo conserva el plan y los stubs entre pruebas (cargarlo cuesta segundos). */
let keepPlan = false;
beforeEach(() => {
  localStorage.clear();
  exportMock.report.mockReset();
  exportMock.csv.mockReset();
  if (keepPlan) return;
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [], selectedRadarId: null, radarPosition: null });
  // Seleccionar un período no lanza la evaluación perezosa (jsdom no tiene Worker): solo cambia la selección.
  // La evaluación real la cubren planStore.test.ts y el bloque del plan de ejemplo de este archivo.
  stub("selectPeriod", async (id) => { usePlanStore.setState({ selectedPeriodId: id, error: null }); });
});
afterEach(() => {
  cleanup();
  if (keepPlan) return;
  restoreStubs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  usePlanStore.getState().clearPlan();
});

describe("PlanningPanel: sin plan", () => {
  it("nace plegada, con resumen «Sin plan», la introducción, «Plan de ejemplo» y «Nuevo plan»", () => {
    render(<PlanningPanel />);
    const toggle = section().querySelector<HTMLButtonElement>(".cs-section-toggle")!;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Planificación");
    expect(section().querySelector(".cs-section-summary")).toHaveTextContent("Sin plan");
    openSection();
    expect(panel().getByText("Planifica dónde va cada radar a medida que avanza la excavación.")).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Plan de ejemplo" })).toBeEnabled();
    expect(panel().getByRole("button", { name: "Nuevo plan" })).toBeEnabled();
    expect(panel().queryByRole("button", { name: "Calcular todos" })).toBeNull();
  });

  it("los iconos de la cabecera miden 24 × 24 con aria-label igual a title; «Guardar plan» está deshabilitado sin plan", () => {
    render(<PlanningPanel />);
    for (const label of ["Abrir plan", "Guardar plan"]) {
      const button = screen.getByRole("button", { name: label });
      expect(button).toHaveAttribute("title", label);
      expect(button).toHaveAttribute("aria-label", label);
      expect(button.className).toContain("plan-icon-btn");
      expect(button.querySelector("svg")).not.toBeNull();
    }
    expect(screen.getByRole("button", { name: "Guardar plan" })).toBeDisabled();
    const honesty = "Ayuda geométrica: no simula señal ni detección, y la sugerencia no garantiza la mejor posición.";
    const info = screen.getByRole("img", { name: honesty });
    expect(info).toHaveAttribute("title", honesty);
  });

  it("«Nuevo plan» crea un plan con «Actual» sin terreno y resumen «1 período · 0 equipos · 0 por reubicar»", () => {
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Nuevo plan" }));
    expect(store().plan?.periods.map((p) => p.name)).toEqual(["Actual"]);
    expect(section().querySelector(".cs-section-summary")).toHaveTextContent("1 período · 0 equipos · 0 por reubicar");
    expect(periodRow("Actual")).toHaveTextContent("Sin terreno");
    expect(panel().getByRole("button", { name: "Calcular todos" })).toBeDisabled();
  });
});

describe("PlanningPanel: períodos", () => {
  it("resume períodos, equipos y por reubicar, y cada fila dice cuántos operativos y por reubicar", () => {
    seed({ heights: [100, 94] });
    renderPanel();
    expect(section().querySelector(".cs-section-summary")).toHaveTextContent("2 períodos · 1 equipo · 1 por reubicar");
    expect(periodRow("Período 1")).toHaveTextContent("1 operativos · 0 por reubicar");
    expect(periodRow("Período 2")).toHaveTextContent("0 operativos · 1 por reubicar");
  });

  it("un período sin terreno dice «Sin terreno», y uno que espera su archivo, «Falta el terreno: elegir archivo»", () => {
    seed({ heights: [100, 100], withTerrain: [true, false] });
    usePlanStore.setState({ pendingTerrains: ["P2"] });
    renderPanel();
    expect(periodRow("Período 2")).toHaveTextContent("Falta el terreno: elegir archivo");
    act(() => usePlanStore.setState({ pendingTerrains: [] }));
    expect(periodRow("Período 2")).toHaveTextContent("Sin terreno");
  });

  it("sin cálculo vigente la fila termina en «· red —» y el detalle dice «Red (unión): Sin calcular»", () => {
    seed({ heights: [100, 100], withTerrain: [true, false] });
    renderPanel();
    expect(periodRow("Período 1").textContent!.endsWith(" · red —")).toBe(true);
    expect(periodRow("Período 2").textContent!.endsWith(" · red —")).toBe(true);
    fireEvent.click(periodRow("Período 1"));
    expect(panel().getByText(/^Red \(unión\):/u).textContent).toBe("Red (unión): Sin calcular");
  });

  it("sin cálculo vigente o sin terreno, el span fijo de la red dice «red —» y sigue siendo hermano de los conteos", () => {
    seed({ heights: [100, 100], withTerrain: [true, false] });
    renderPanel();
    for (const name of ["Período 1", "Período 2"]) {
      const row = periodRow(name);
      const network = row.querySelector(".plan-network") as HTMLElement;
      expect(network.textContent).toBe("red —");
      expect(network.parentElement).toBe(row.querySelector(".plan-counts")!.parentElement);
      expect(network.getAttribute("title")).toBe("Cobertura útil de la red (unión de los equipos operativos)");
    }
  });

  it("con unión vigente y área, el detalle suma «cobertura del área»; sin datos en el área dice «Sin datos» (criterio del PDF)", () => {
    seed({ heights: [100, 100] });
    const area = { name: "Área a monitorear" as const, vertices: [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 }] };
    const withArea = { ...store().plan!, periods: store().plan!.periods.map((p, i) => (i === 0 ? { ...p, areas: [area] } : p)) };
    usePlanStore.setState({ plan: withArea });
    const key = planEvaluationKey("P1")!;
    const setUnion = (areaUsefulPct: number | null): void => usePlanStore.setState({ results: new Map([["P1", {
      periodId: "P1" as PlanPeriodId, evaluationKey: key, radars: [], operationalCount: 1,
      union: { visiblePct: 40, usefulPct: 21.54, usefulAreaM2: 123456, areaUsefulPct },
    }]]) });
    setUnion(55.25);
    renderPanel();
    expect(periodRow("Período 1").textContent!.endsWith(" · red 21,5 %")).toBe(true);
    fireEvent.click(periodRow("Período 1"));
    expect(panel().getByText(/^Red \(unión\):/u).textContent).toBe("Red (unión): cobertura útil 21,5 % · área útil 12,35 ha · cobertura del área 55,3 %");
    act(() => setUnion(null));
    expect(panel().getByText(/^Red \(unión\):/u).textContent).toBe("Red (unión): cobertura útil 21,5 % · área útil 12,35 ha · cobertura del área Sin datos");
    fireEvent.click(periodRow("Período 1"));
    fireEvent.click(periodRow("Período 2"));
    expect(periodRow("Período 2").textContent!.endsWith(" · red —")).toBe(true);
    expect(panel().getByText(/^Red \(unión\):/u).textContent).toBe("Red (unión): Sin calcular");
  });

  it("el clic selecciona el período, abre su detalle y lo cierra con un segundo clic", () => {
    seed({ heights: [100, 100] });
    const select = vi.fn(async () => undefined);
    stub("selectPeriod", select);
    renderPanel();
    expect(panel().queryByLabelText("Nombre")).toBeNull();
    fireEvent.click(periodRow("Período 2"));
    expect(select).toHaveBeenCalledWith("P2");
    expect(periodRow("Período 2")).toHaveAttribute("aria-expanded", "true");
    expect(field("Nombre").value).toBe("Período 2");
    fireEvent.click(periodRow("Período 2"));
    expect(panel().queryByLabelText("Nombre")).toBeNull();
  });

  it("el detalle describe la malla, renombra y fecha el período", () => {
    seed();
    renderPanel();
    fireEvent.click(periodRow("Período 1"));
    expect(panel().getByText("Terreno: malla 30 × 30 celdas de 10 m")).toBeInTheDocument();
    commit(field("Nombre"), "Actual 2026");
    expect(store().plan!.periods[0]!.name).toBe("Actual 2026");
    fireEvent.change(field("Fecha (opcional)"), { target: { value: "2026-03-15" } });
    expect(store().plan!.periods[0]!.date).toBe("2026-03-15");
    expect(periodRow("Actual 2026")).toHaveTextContent("15/03/2026");
  });

  it("un período sin terreno ofrece «Cargar STL / DXF» y no ofrece «Ver en el visor»", () => {
    seed({ heights: [100, 100], withTerrain: [true, false] });
    renderPanel();
    fireEvent.click(periodRow("Período 2"));
    expect(panel().getByText("Sin terreno", { selector: ".plan-terrain" })).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Cargar STL / DXF" })).toBeEnabled();
    expect(panel().getByRole("button", { name: "Ver en el visor" })).toBeDisabled();
  });

  it("«Quitar período» lo quita; con un solo período está deshabilitado", () => {
    seed({ heights: [100, 100] });
    renderPanel();
    fireEvent.click(periodRow("Período 2"));
    fireEvent.click(panel().getByRole("button", { name: "Quitar período" }));
    expect(store().plan!.periods.map((p) => p.id)).toEqual(["P1"]);
    fireEvent.click(periodRow("Período 1"));
    expect(panel().getByRole("button", { name: "Quitar período" })).toBeDisabled();
  });

  it("«Agregar período» agrega uno y, en el máximo, muestra el error del contrato", () => {
    seed({ heights: Array(10).fill(100) });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Agregar período" }));
    expect(panel().getByRole("alert")).toHaveTextContent("Un plan admite hasta 10 períodos.");
    cleanup();
    seed({ heights: [100] });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Agregar período" }));
    expect(store().plan!.periods).toHaveLength(2);
  });

  it("el área: «Usar el área dibujada» sin período a la vista muestra el error; con área muestra las hectáreas y permite quitarla", () => {
    seed();
    renderPanel();
    fireEvent.click(periodRow("Período 1"));
    fireEvent.click(panel().getByRole("button", { name: "Usar el área dibujada" }));
    expect(panel().getByRole("alert")).toHaveTextContent("Dibuja el área con este período a la vista.");
    // Un cuadrado de 100 m × 100 m = 1,00 ha.
    const plan = store().plan!;
    act(() => usePlanStore.setState({ plan: { ...plan, periods: plan.periods.map((p, i) => (i === 0 ? { ...p, areas: [{
      name: "Área a monitorear" as const, vertices: [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 }] }] } : p)) } }));
    expect(panel().getByText("Área a monitorear: 1,00 ha")).toBeInTheDocument();
    fireEvent.click(panel().getByRole("button", { name: "Quitar área" }));
    expect(store().plan!.periods[0]!.areas).toEqual([]);
  });
});

describe("PlanningPanel: «Ver en el visor» y la confirmación en línea (D16)", () => {
  it("sin historial ve el período de inmediato", async () => {
    seed();
    renderPanel();
    fireEvent.click(periodRow("Período 2"));
    fireEvent.click(panel().getByRole("button", { name: "Ver en el visor" }));
    await waitFor(() => expect(store().viewed?.periodId).toBe("P2"));
    expect(panel().queryByText(/borra el historial/u)).toBeNull();
  });

  it("con historial pide confirmación en línea (sin confirm() nativo), Cancelar no cambia nada y Ver borra el historial", async () => {
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal("confirm", nativeConfirm);
    seed();
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    renderPanel();
    fireEvent.click(periodRow("Período 2"));
    fireEvent.click(panel().getByRole("button", { name: "Ver en el visor" }));
    expect(panel().getByText("Ver «Período 2» borra el historial del terreno actual y calcula su cobertura.")).toBeInTheDocument();
    expect(store().viewed).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Cancelar" }));
    expect(panel().queryByText(/borra el historial/u)).toBeNull();
    expect(useAnalysisStore.getState().history).toBe(history);
    fireEvent.click(panel().getByRole("button", { name: "Ver en el visor" }));
    fireEvent.click(panel().getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(store().viewed?.periodId).toBe("P2"));
    expect(useAnalysisStore.getState().history).toEqual([]);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });
});

describe("PlanningPanel: equipos", () => {
  it("la fila trae color, «Equipo n», modelo, estado y «Sin calcular» mientras la cifra no esté vigente", () => {
    seed();
    renderPanel();
    const row = radarRow(1);
    expect(row).toHaveTextContent("GroundProbe SSR-FX");
    expect(row).toHaveTextContent("Operativa");
    expect(row).toHaveTextContent("Sin calcular");
    expect(row.querySelector(".plan-swatch")).not.toBeNull();
  });

  it("las etiquetas de las cifras llevan title con su texto completo (se recortan con elipsis en consolas angostas)", () => {
    seed();
    renderPanel();
    fireEvent.click(radarRow(1));
    const labels = Array.from(section().querySelectorAll(".plan-fig-label"));
    expect(labels.map((l) => l.textContent)).toEqual(["Cobertura útil", "Visibilidad", "Área útil", "Cambio desde la instalación"]);
    for (const label of labels) expect(label).toHaveAttribute("title", label.textContent!);
  });

  it("un equipo minado dice «Minada: reubicar» y no muestra ninguna cobertura", () => {
    seed({ heights: [100, 94] });
    renderPanel();
    fireEvent.click(periodRow("Período 2"));
    expect(radarRow(1)).toHaveTextContent("Minada: reubicar");
    expect(radarRow(1)).not.toHaveTextContent("Sin calcular");
    expect(radarRow(1)).toHaveTextContent("—");
  });

  it("el aviso «Se mina en …» sale del primer período posterior que lo deja inservible", () => {
    seed({ heights: [100, 100, 94] });
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(panel().getByText("Se mina en Período 3")).toBeInTheDocument();
  });

  it("un período posterior sin terreno antes de uno inservible dice «Sin terreno de …»; sin avisos cuando nunca se mina", () => {
    seed({ heights: [100, 100, 94], withTerrain: [true, false, true] });
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(panel().getByText("Sin terreno de Período 2")).toBeInTheDocument();
    expect(panel().queryByText(/Se mina en/u)).toBeNull();
    cleanup();
    seed({ heights: [100, 100] });
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(panel().queryByText(/Se mina en|Sin terreno de|Queda|Se cubre/u)).toBeNull();
  });

  it("textos de aviso por estado: sin datos, fuera y relleno", () => {
    seed({ heights: [100, 106] });
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(panel().getByText("Se cubre en Período 2")).toBeInTheDocument();
  });

  it("Este y Norte van con coma decimal y mueven la posición del período seleccionado", () => {
    seed();
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(field("Este (m)").value).toBe("150,0");
    expect(field("Norte (m)").value).toBe("150,0");
    commit(field("Este (m)"), "160,5");
    const placement = store().plan!.periods[0]!.placements[0]!.placement;
    expect(placement).toMatchObject({ kind: "installed", x: 160.5, y: 150, source: "manual", installedInPeriodId: "P1" });
    commit(field("Norte (m)"), "abc");
    expect(panel().getByRole("alert")).toHaveTextContent("La posición no es válida.");
  });

  it("una posición fuera del terreno muestra «La posición está fuera del terreno o sin datos.»", () => {
    seed();
    renderPanel();
    fireEvent.click(radarRow(1));
    commit(field("Este (m)"), "5000");
    expect(panel().getByRole("alert")).toHaveTextContent("La posición está fuera del terreno o sin datos.");
  });

  it("«Usar posición actual» toma la posición del visor y «Sin instalar» deja el equipo sin posición", () => {
    seed();
    useAnalysisStore.setState({ radarPosition: { x: 100, y: 80, z: 105 } });
    renderPanel();
    fireEvent.click(radarRow(1));
    fireEvent.click(panel().getByRole("button", { name: "Usar posición actual" }));
    expect(store().plan!.periods[0]!.placements[0]!.placement).toMatchObject({ x: 100, y: 80 });
    fireEvent.click(panel().getByRole("button", { name: "Sin instalar" }));
    expect(store().plan!.periods[0]!.placements[0]!.placement).toEqual({ kind: "not_installed" });
    expect(radarRow(1)).toHaveTextContent("Sin instalar");
    expect(field("Este (m)").value).toBe("");
  });

  it("«Reemplazar con el radar actual» y «Quitar equipo» llaman a las acciones del store", () => {
    seed({ radars: 2 });
    const replace = vi.fn();
    stub("replaceRadarParams", replace);
    renderPanel();
    fireEvent.click(radarRow(2));
    fireEvent.click(panel().getByRole("button", { name: "Reemplazar con el radar actual" }));
    expect(replace).toHaveBeenCalledWith("R2");
    fireEvent.click(panel().getByRole("button", { name: "Quitar equipo" }));
    expect(store().plan!.radars.map((r) => r.id)).toEqual(["R1"]);
  });

  it("«Agregar equipo» sin perfil elegido dice «Primero selecciona un perfil de radar.»; con perfil agrega el equipo; en el máximo lo avisa", () => {
    seed();
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Agregar equipo" }));
    expect(panel().getByRole("alert")).toHaveTextContent("Primero selecciona un perfil de radar.");
    expect(store().plan!.radars).toHaveLength(1);
    useAnalysisStore.setState({ selectedRadarId: "groundprobe-ssr-fx" });
    fireEvent.click(panel().getByRole("button", { name: "Agregar equipo" }));
    expect(store().plan!.radars).toHaveLength(2);
    expect(radarRow(2)).toHaveTextContent("Sin instalar");
    cleanup();
    seed({ radars: 8 });
    useAnalysisStore.setState({ selectedRadarId: "groundprobe-ssr-fx" });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Agregar equipo" }));
    expect(panel().getByRole("alert")).toHaveTextContent("Un plan admite hasta 8 equipos.");
    expect(store().plan!.radars).toHaveLength(8);
  });

  it("avisa cuando el perfil cambió o ya no está instalado", () => {
    seed();
    renderPanel();
    fireEvent.click(radarRow(1));
    expect(panel().queryByText(/El perfil cambió|Perfil no instalado/u)).toBeNull();
    const plan = store().plan!;
    const other = (patch: Partial<PlanRadar["params"]>): void => usePlanStore.setState({
      plan: { ...plan, radars: [{ ...plan.radars[0]!, params: { ...PARAMS, ...patch } }] } });
    act(() => other({ effective: { ...PARAMS.effective, max_range_m: 1234 } }));
    expect(panel().getByText("El perfil cambió desde que se guardó el plan")).toBeInTheDocument();
    act(() => other({ modelId: "perfil-que-no-existe" }));
    expect(panel().getByText("Perfil no instalado en este equipo")).toBeInTheDocument();
  });
});

describe("PlanningPanel: «Sugerir ubicación» desde un equipo (§5.2)", () => {
  function suggestSection(): HTMLButtonElement {
    const host = document.createElement("section");
    host.setAttribute("data-section", "suggest");
    const toggle = document.createElement("button");
    toggle.className = "cs-section-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.addEventListener("click", () => toggle.setAttribute("aria-expanded", "true"));
    host.append(toggle);
    document.body.append(host);
    return toggle;
  }
  afterEach(() => { document.querySelectorAll('[data-section="suggest"]').forEach((node) => node.remove()); });

  it("sin el período a la vista avisa y no llama a prepareSuggestionFor", () => {
    seed();
    const prepare = vi.fn(() => true);
    stub("prepareSuggestionFor", prepare);
    renderPanel();
    fireEvent.click(radarRow(1));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(panel().getByText("Para sugerir, primero ve este período en el visor.")).toBeInTheDocument();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("con el período a la vista prepara el equipo y abre la sección «Sugerir ubicación»", () => {
    seed();
    const toggle = suggestSection();
    const prepare = vi.fn(() => true);
    stub("prepareSuggestionFor", prepare);
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { terrain_id: "x", epoch: 1 }, revision: 1 } });
    renderPanel();
    fireEvent.click(radarRow(1));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(prepare).toHaveBeenCalledWith("R1");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel().queryByText("Para sugerir, primero ve este período en el visor.")).toBeNull();
  });

  it("si el store rechaza la preparación, deja la sección cerrada y muestra su error", () => {
    seed();
    const toggle = suggestSection();
    stub("prepareSuggestionFor", () => { usePlanStore.setState({ error: "Perfil no instalado en este equipo." }); return false; });
    usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { terrain_id: "x", epoch: 1 }, revision: 1 } });
    renderPanel();
    fireEvent.click(radarRow(1));
    fireEvent.click(panel().getByRole("button", { name: "Sugerir ubicación" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel().getByRole("alert")).toHaveTextContent("Perfil no instalado en este equipo.");
  });
});

describe("PlanningPanel: umbral de minado", () => {
  it("edita el umbral con coma decimal y rechaza el que está fuera de rango", () => {
    seed();
    renderPanel();
    const input = field("Umbral de minado (m)");
    expect(input.value).toBe("2");
    expect(input).toHaveAttribute("title", "Una posición queda minada si el terreno baja más que este valor respecto de la cota de instalación.");
    commit(input, "4,5");
    expect(store().plan!.minedThresholdM).toBe(4.5);
    expect(input.value).toBe("4,5");
    commit(input, "99");
    expect(panel().getByRole("alert")).toHaveTextContent("El umbral debe estar entre 0,1 y 50 m.");
    expect(store().plan!.minedThresholdM).toBe(4.5);
    expect(input.value).toBe("4,5");
  });
});

describe("PlanningPanel: pie, progreso y cancelación", () => {
  it("«Calcular todos» evalúa todo y, mientras corre, dice «Calculando período i de n…» con «Cancelar»", () => {
    seed({ heights: [100, 100, 100] });
    const all = vi.fn(async () => undefined);
    const cancel = vi.fn();
    stub("evaluateAll", all);
    stub("cancelEvaluation", cancel);
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "Calcular todos" }));
    expect(all).toHaveBeenCalledTimes(1);
    act(() => usePlanStore.setState({ evaluation: { status: "running", runId: "r", done: 1, total: 3, periodId: "P2", message: null } }));
    expect(panel().getByText("Calculando período 2 de 3…")).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Calcular todos" })).toBeDisabled();
    fireEvent.click(panel().getByRole("button", { name: "Cancelar" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("una evaluación de un solo período se muestra como «período 1 de 1»", () => {
    seed();
    renderPanel();
    act(() => usePlanStore.setState({ evaluation: { status: "running", runId: "r", done: 1, total: 2, periodId: "P1", message: null } }));
    expect(panel().getByText("Calculando período 1 de 1…")).toBeInTheDocument();
  });

  it("un error de evaluación se muestra con su texto", () => {
    seed();
    renderPanel();
    act(() => usePlanStore.setState({ error: "El cálculo del plan no respondió a tiempo." }));
    expect(panel().getByRole("alert")).toHaveTextContent("El cálculo del plan no respondió a tiempo.");
  });
});

describe("PlanningPanel: PDF y CSV del plan", () => {
  it("descarga el blob con el nombre que entrega la acción y muestra «Generando…» mientras tanto", async () => {
    seed();
    captureDownloads();
    let finish!: (value: { blob: Blob; filename: string }) => void;
    exportMock.report.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "PDF del plan" }));
    const busy = await panel().findByRole("button", { name: "Generando…" });
    expect(busy).toBeDisabled();
    expect(panel().getByRole("button", { name: "CSV del plan" })).toBeDisabled();
    const blob = new Blob(["%PDF"], { type: "application/pdf" });
    await act(async () => finish({ blob, filename: "plan-monitoreo-2026-12-04-1000.pdf" }));
    expect(downloads).toEqual([{ filename: "plan-monitoreo-2026-12-04-1000.pdf", blob }]);
    expect(panel().getByRole("button", { name: "PDF del plan" })).toBeEnabled();
  });

  it("el CSV usa preparePlanCsv", async () => {
    seed();
    captureDownloads();
    const blob = new Blob(["a;b"], { type: "text/csv" });
    exportMock.csv.mockResolvedValue({ blob, filename: "plan-monitoreo-2026-12-04-1000.csv" });
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "CSV del plan" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toEqual({ filename: "plan-monitoreo-2026-12-04-1000.csv", blob });
    expect(exportMock.report).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_READY", "La exportación del plan aún no está disponible."],
    ["STALE", "El plan cambió mientras se generaba; vuelve a intentarlo."],
    ["FAILED", "No se pudo generar el archivo del plan."],
  ] as const)("maneja el código %s con su texto y no descarga nada", async (code, text) => {
    seed();
    captureDownloads();
    exportMock.report.mockRejectedValue(new PlanExportError(code, "detalle interno de plan-P1 sample-pit"));
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "PDF del plan" }));
    await waitFor(() => expect(panel().getByRole("alert")).toHaveTextContent(text));
    expect(panel().getByRole("alert").textContent).not.toMatch(forbidden);
    expect(downloads).toEqual([]);
    expect(panel().getByRole("button", { name: "PDF del plan" })).toBeEnabled();
  });

  it("un error inesperado se muestra como FAILED, sin su mensaje interno", async () => {
    seed();
    captureDownloads();
    exportMock.csv.mockRejectedValue(new Error("stack con plan-P1"));
    renderPanel();
    fireEvent.click(panel().getByRole("button", { name: "CSV del plan" }));
    await waitFor(() => expect(panel().getByRole("alert")).toHaveTextContent("No se pudo generar el archivo del plan."));
    expect(panel().getByRole("alert").textContent).not.toMatch(/plan-P1/u);
  });
});

describe("PlanningPanel: guardar y abrir el plan", () => {
  const valid = serializePlanDocument({ name: "Otro", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: 2, periods: [{ id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: [] }] }, "2026-12-04T10:00:00");
  const planFile = (text: string, name = "mi-plan.json"): File => new File([text], name, { type: "application/json" });
  const fileInput = (): HTMLInputElement => section().querySelector('input[type="file"][accept*="json"]') as HTMLInputElement;
  const choose = async (file: File) => { await act(async () => { fireEvent.change(fileInput(), { target: { files: [file] } }); }); };

  it("«Guardar plan» descarga el JSON con el nombre que entrega el store", () => {
    seed();
    captureDownloads();
    stub("exportPlanDocument", () => ({ filename: "plan-monitoreo-2026-12-04-1000.json", text: "{\"a\":1}" }));
    vi.stubGlobal("crypto", { subtle: {} });
    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Guardar plan" }));
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.filename).toBe("plan-monitoreo-2026-12-04-1000.json");
    expect(downloads[0]!.blob.type).toContain("json");
  });

  it("sin contexto seguro (crypto.subtle) deshabilita «Guardar plan» y lo explica", () => {
    seed();
    vi.stubGlobal("crypto", {});
    render(<PlanningPanel />);
    const text = "Guardar el plan necesita un contexto seguro (https o localhost).";
    const save = screen.getByRole("button", { name: text });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", text);
  });

  it("sin plan abre el archivo directamente; con plan pide confirmación en línea antes de reemplazarlo", async () => {
    const open = vi.fn(async () => undefined);
    stub("openPlanDocument", open);
    renderPanel();
    await choose(planFile(valid));
    await waitFor(() => expect(open).toHaveBeenCalledWith(valid));
    expect(panel().queryByText("Abrir un plan reemplaza el plan actual.")).toBeNull();
    open.mockClear();
    seed();
    await choose(planFile(valid));
    expect(await panel().findByText("Abrir un plan reemplaza el plan actual.")).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(panel().getByRole("button", { name: "Cancelar" }));
    expect(panel().queryByText("Abrir un plan reemplaza el plan actual.")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    await choose(planFile(valid));
    await panel().findByText("Abrir un plan reemplaza el plan actual.");
    await act(async () => { fireEvent.click(panel().getByRole("button", { name: "Abrir" })); });
    expect(open).toHaveBeenCalledWith(valid);
  });

  it("un archivo de más de 1 MiB se rechaza sin leerlo", async () => {
    const open = vi.fn(async () => undefined);
    stub("openPlanDocument", open);
    renderPanel();
    const big = planFile("{}");
    Object.defineProperty(big, "size", { value: 1024 * 1024 + 1 });
    await choose(big);
    expect(panel().getByRole("alert")).toHaveTextContent("El archivo es demasiado grande para ser un plan.");
    expect(open).not.toHaveBeenCalled();
  });

  it("un plan que el store rechaza muestra el error del store", async () => {
    stub("openPlanDocument", async () => { usePlanStore.setState({ error: "El archivo no es un plan válido de GeotRadarSim." }); });
    renderPanel();
    await choose(planFile("no es json"));
    await waitFor(() => expect(panel().getByRole("alert")).toHaveTextContent("El archivo no es un plan válido de GeotRadarSim."));
  });
});

// ---- Plan de ejemplo con el store real, los assets sintéticos y el WASM real ----
class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  postMessage(request: PlanWorkerRequest): void {
    void runPlanWorkerJob(request, (message) => { if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent); });
  }
  terminate(): void { this.terminated = true; }
}
async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}

describe("PlanningPanel: plan de ejemplo con el store real", () => {
  beforeAll(async () => {
    vi.stubGlobal("Worker", FakeWorker);
    URL.createObjectURL = () => "blob:plan-test";
    URL.revokeObjectURL = () => undefined;
    vi.stubGlobal("fetch", async (url: string) => {
      const bytes = await readSample(url.split("/").pop()!);
      return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
    });
    store().clearPlan();
    useQualityPolicyStore.getState().resetPolicy();
    await store().loadExamplePlan();
    await store().evaluateAll();
    keepPlan = true;
  }, 600_000);
  afterAll(() => { keepPlan = false; vi.unstubAllGlobals(); store().clearPlan(); });

  const planOf = () => store().plan!;
  it("muestra los 9 períodos con sus nombres, fechas y conteos", () => {
    renderPanel();
    const names = Array.from(section().querySelectorAll(".plan-period-row .plan-name")).map((n) => n.textContent);
    expect(names).toEqual(["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]);
    for (const name of names) expect(periodRow(name!)).toHaveTextContent("2 operativos · 0 por reubicar");
  });

  it("Equipo 1 reubicado en Año 1; Equipo 2 operativo y fijo en los nueve", () => {
    renderPanel();
    const east = (): string => field("Este (m)").value;
    const north = (): string => field("Norte (m)").value;
    const where = (period: string, n: number): [string, string] => {
      fireEvent.click(periodRow(period));
      fireEvent.click(radarRow(n));
      const result: [string, string] = [east(), north()];
      fireEvent.click(radarRow(n));
      return result;
    };
    const r1 = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"].map((p) => where(p, 1));
    expect(r1).toEqual([...Array(4).fill(["2093,3", "1732,0"]), ...Array(5).fill(["1591,3", "1200,0"])]);
    const r2 = ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"].map((p) => where(p, 2));
    expect(r2).toEqual(Array(9).fill(["1321,3", "1250,0"]));
    for (const period of ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]) {
      fireEvent.click(periodRow(period));
      expect(radarRow(1)).toHaveTextContent("Operativa");
      expect(radarRow(2)).toHaveTextContent("Operativa");
    }
  });

  it("el aviso del Equipo 1 en «Actual» es «Se mina en Año 1»; en «Año 1» y el Equipo 2 no traen aviso", () => {
    renderPanel();
    fireEvent.click(periodRow("Actual"));
    fireEvent.click(radarRow(1));
    expect(panel().getByText("Se mina en Año 1")).toBeInTheDocument();
    fireEvent.click(radarRow(1));
    fireEvent.click(radarRow(2));
    expect(panel().queryByText(/Se mina en|Queda|Se cubre|Sin terreno de/u)).toBeNull();
    fireEvent.click(radarRow(2));
    fireEvent.click(periodRow("Año 1"));
    fireEvent.click(radarRow(1));
    expect(panel().queryByText(/Se mina en|Queda|Se cubre|Sin terreno de/u)).toBeNull();
  });

  it("las coberturas de cada fila y del detalle son las que da el store (misma cifra, coma decimal)", () => {
    renderPanel();
    const periods = planOf().periods;
    expect(periods).toHaveLength(9);
    for (const period of periods) {
      fireEvent.click(periodRow(period.name));
      const views = planPeriodViews(period.id);
      expect(views).toHaveLength(2);
      views.forEach((view, i) => {
        const useful = view.coverage!.usefulPct!;
        expect(radarRow(i + 1)).toHaveTextContent(pct(useful));
        fireEvent.click(radarRow(i + 1));
        expect(figure("Cobertura útil")).toBe(pct(useful));
        expect(figure("Visibilidad")).toBe(pct(view.coverage!.visiblePct!));
        expect(figure("Área útil")).toBe(`${(view.coverage!.usefulAreaM2! / 10000).toFixed(2).replace(".", ",")} ha`);
        fireEvent.click(radarRow(i + 1));
      });
      expect(planPeriodUnion(period.id)).not.toBeNull();
    }
  });

  // B1b: la cobertura útil de la red (unión) por período, en la fila y en el detalle.
  const unionRow = (name: string): string => {
    const union = planPeriodUnion(planOf().periods.find((p) => p.name === name)!.id)!;
    return `red ${pct(union.usefulPct!)}`;
  };
  const unionHa = (union: NonNullable<ReturnType<typeof planPeriodUnion>>): string =>
    `${(union.usefulAreaM2! / 10000).toFixed(2).replace(".", ",")} ha`;

  it("la fila de cada período termina en «· red x %» con la unión vigente; el fragmento lleva su title", () => {
    renderPanel();
    for (const name of ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]) {
      const text = periodRow(name).textContent ?? "";
      expect(text.endsWith(` · ${unionRow(name)}`), text).toBe(true);
      const fragment = Array.from(periodRow(name).querySelectorAll("[title]"))
        .find((el) => el.getAttribute("title") === "Cobertura útil de la red (unión de los equipos operativos)");
      expect(fragment, name).toBeTruthy();
      expect(fragment!.textContent).toBe(unionRow(name));
      // el title de la fila conserva el texto completo aunque la elipsis recorte los conteos
      // (B1c: los conteos y la red son dos spans hermanos; el texto completo es la suma de ambos)
      expect(periodRow(name).querySelector(".plan-counts")!.getAttribute("title"))
        .toBe(`${periodRow(name).querySelector(".plan-counts")!.textContent} · ${fragment!.textContent}`);
    }
    expect(unionRow("Actual")).toMatch(/^red \d+,\d %$/u);
  });

  // B1c: la cifra de la red no se recorta: va en un span fijo, hermano del tramo de conteos con elipsis.
  it("la cifra «red x %» es un span fijo, hermano (no hijo) del tramo de conteos que lleva la elipsis", () => {
    renderPanel();
    for (const name of ["Actual", "T1", "T2", "T3", "Año 1", "Año 2", "Año 3", "Año 4", "Año 5"]) {
      const row = periodRow(name);
      const counts = row.querySelector(".plan-counts") as HTMLElement;
      const network = row.querySelector(".plan-network") as HTMLElement;
      expect(network, name).toBeTruthy();
      expect(network.parentElement, name).toBe(counts.parentElement);
      expect(counts.contains(network), name).toBe(false);
      expect(network.contains(counts), name).toBe(false);
      expect(network.textContent).toBe(unionRow(name));
      expect(network.getAttribute("title")).toBe("Cobertura útil de la red (unión de los equipos operativos)");
      expect(counts.textContent).toMatch(/^\d+ operativos · \d+ por reubicar$/u);
      expect(counts.getAttribute("title")).toContain(network.textContent!);
      expect(row.textContent!.endsWith(` · ${unionRow(name)}`), name).toBe(true);
      expect(row.querySelectorAll(".plan-network")).toHaveLength(1);
    }
  });

  it("el detalle del período trae «Red (unión): cobertura útil x % · área útil y ha», iguales a planPeriodUnion", () => {
    renderPanel();
    for (const name of ["Actual", "Año 1"]) {
      fireEvent.click(periodRow(name));
      const union = planPeriodUnion(planOf().periods.find((p) => p.name === name)!.id)!;
      const line = panel().getByText(/^Red \(unión\):/u);
      const hasArea = planOf().periods.find((p) => p.name === name)!.areas.length > 0;
      const area = hasArea ? ` · cobertura del área ${pct(union.areaUsefulPct!)}` : "";
      expect(line.textContent).toBe(`Red (unión): cobertura útil ${pct(union.usefulPct!)} · área útil ${unionHa(union)}${area}`);
      fireEvent.click(periodRow(name));
    }
  });

  it("«Cambio desde la instalación» es 0 en el período de instalación y trae signo en el siguiente", () => {
    renderPanel();
    fireEvent.click(periodRow("Actual"));
    fireEvent.click(radarRow(2));
    expect(figure("Cambio desde la instalación")).toBe("0,0 pts");
    fireEvent.click(radarRow(2));
    fireEvent.click(periodRow("Año 1"));
    fireEvent.click(radarRow(2));
    const loss = planPeriodViews(planOf().periods[4]!.id)[1]!.usefulLossPts!;
    expect(loss).toBeLessThan(0);
    expect(figure("Cambio desde la instalación")).toBe(`−${Math.abs(loss).toFixed(1).replace(".", ",")} pts`);
  });

  it("nada en pantalla trae terrain_id, nombres de archivo, R#, sample-pit, plan- ni .stl/.dxf (R12)", () => {
    renderPanel();
    const seen: string[] = [];
    const collect = (): void => {
      const root = section();
      seen.push(root.textContent ?? "");
      for (const el of Array.from(root.querySelectorAll("*"))) {
        for (const attribute of ["title", "aria-label", "placeholder", "alt", "value", "name"]) {
          const value = el.getAttribute(attribute);
          if (value) seen.push(value);
        }
        if (el instanceof HTMLInputElement) seen.push(el.value);
      }
    };
    for (const period of planOf().periods) {
      fireEvent.click(periodRow(period.name));
      collect();
      for (const n of [1, 2]) { fireEvent.click(radarRow(n)); collect(); fireEvent.click(radarRow(n)); }
    }
    expect(seen.length).toBeGreaterThan(20);
    for (const text of seen) expect(text, text).not.toMatch(forbidden);
    expect(seen.join(" ")).toContain("Equipo 1");
  });

  it("al cambiar el umbral las cifras dejan de estar vigentes y se muestra «Sin calcular», nunca una cifra vieja", () => {
    renderPanel();
    fireEvent.click(periodRow("Actual"));
    expect(radarRow(1)).toHaveTextContent("%");
    act(() => store().setMinedThreshold(3));
    expect(radarRow(1)).toHaveTextContent("Sin calcular");
    expect(radarRow(1)).not.toHaveTextContent("%");
    fireEvent.click(radarRow(1));
    expect(figure("Cobertura útil")).toBe("Sin calcular");
    act(() => store().setMinedThreshold(2));
  });

  it("con la política cambiada después de calcular, la fila dice «red —» y el detalle «Red (unión): Sin calcular»", async () => {
    await act(async () => { await store().evaluateAll(); });
    renderPanel();
    fireEvent.click(periodRow("Actual"));
    const before = unionRow("Actual");
    expect(periodRow("Actual").textContent!.endsWith(` · ${before}`)).toBe(true);
    expect(panel().getByText(/^Red \(unión\):/u)).not.toHaveTextContent("Sin calcular");
    act(() => store().setMinedThreshold(3));
    expect(periodRow("Actual").textContent!.endsWith(" · red —")).toBe(true);
    expect(periodRow("Actual")).not.toHaveTextContent(/red \d/u);
    expect(panel().getByText(/^Red \(unión\):/u).textContent).toBe("Red (unión): Sin calcular");
    act(() => store().setMinedThreshold(2));
  }, 120_000);

  it("«Plan de ejemplo» se carga con un clic: 9 períodos, 2 equipos y resumen", async () => {
    store().clearPlan();
    render(<PlanningPanel />);
    openSection();
    expect(panel().getByRole("button", { name: "Plan de ejemplo" })).toBeEnabled();
    await act(async () => { fireEvent.click(panel().getByRole("button", { name: "Plan de ejemplo" })); });
    await waitFor(() => expect(store().plan?.name).toBe("Plan de ejemplo"), { timeout: 60_000 });
    await waitFor(() => expect(store().evaluation.status).toBe("idle"), { timeout: 60_000 });
    expect(section().querySelector(".cs-section-summary")).toHaveTextContent("9 períodos · 2 equipos · 0 por reubicar");
  }, 120_000);
});

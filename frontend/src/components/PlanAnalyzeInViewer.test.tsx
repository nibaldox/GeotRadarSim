/**
 * Paquete V · componente «Analizar en el visor» (DESIGN §14.8): estados del botón, confirmación en línea, progreso, cancelación,
 * desmontaje, y los montajes que declara el paquete (detalle del período, relación «En el visor: R n» en `PlanningPanel` y
 * pines ocultos en `PlanMarkers`, §14.6). Los tests de B1 no cambian: estos montajes se prueban aquí.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../services/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/api")>();
  return { ...original, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});
// Mismo recorte del lienzo que PlanMarkers.test: solo importa `radarMarkerRadii` de TerrainViewer.
vi.mock("@react-three/fiber", () => ({ Canvas: () => null, useThree: () => ({}) }));
vi.mock("@react-three/drei", () => ({ OrbitControls: () => null, GizmoHelper: () => null, GizmoViewport: () => null }));

import * as api from "../services/api";
import { resolveRadar } from "../services/api";
import { retainedPlanLos } from "../services/planEvaluation";
import { usePlanViewerRun } from "../services/planViewerAnalysis";
import { acquirePlacementRunLock, effectiveRadar, isSuggestionRunning } from "../placement/suggestPositions";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { LOSCellState } from "../types/api";
import type { JobResponse, LOSRequest, LOSResponse } from "../types/api";
import type { Plan, PlanPeriodTerrain, PlanPlacement, PlanRadar } from "../types/plan";
import { createPlanPeriodTerrain, planGroundZ } from "../utils/planCalc";
import { losResponseFromWasm } from "../utils/planLos";
import type { PlanWasmLos } from "../utils/planLos";
import { PlanAnalyzeInViewer, usePlanViewerRelations } from "./PlanAnalyzeInViewer";
import { PlanMarkers } from "./PlanMarkers";
import { PlanningPanel } from "./PlanningPanel";

// ---- Terreno y LOS falsos (deterministas, por posición) ----
const N = 30;
const RES = 10;
const BOUNDS = { min_x: 1000, min_y: 2000, max_x: 1290, max_y: 2290, min_z: 95, max_z: 110 };
const KEY = { terrain_id: "viewer-activo", epoch: 5 };
const GRID: number[][] = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) =>
  (r >= N - 2 && c >= N - 2 ? Number.NaN : 100 + 4 * Math.sin(r / 3) * Math.cos(c / 4))));

type FakeRadar = { min_range_m: number; max_range_m: number; scan_pattern: "RAR" | "SAR360"; azimuth_range_deg: readonly [number, number] | null };
function fakeOut(x: number, y: number, z: number, radar: FakeRadar): PlanWasmLos {
  const size = N * N;
  const cell_states = new Uint8Array(size);
  const quality = new Float32Array(size).fill(-1);
  const projection = new Float32Array(size).fill(Number.NaN);
  let visible = 0;
  let shadow = 0;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      if (!Number.isFinite(GRID[r]![c]!)) { cell_states[i] = LOSCellState.NODATA; continue; }
      const dx = BOUNDS.min_x + c * RES - x;
      const dy = BOUNDS.min_y + r * RES - y;
      const d = Math.hypot(dx, dy);
      if (d < radar.min_range_m || d > radar.max_range_m) { cell_states[i] = LOSCellState.OUT_OF_RANGE; continue; }
      if (radar.scan_pattern !== "SAR360" && radar.azimuth_range_deg) {
        const bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
        const [lo, hi] = radar.azimuth_range_deg;
        if (lo <= hi ? bearing < lo || bearing > hi : bearing < lo && bearing > hi) { cell_states[i] = LOSCellState.OUTSIDE_FOV; continue; }
      }
      if ((r * 7 + c * 3 + Math.round(x + y + z)) % 5 === 0) { cell_states[i] = LOSCellState.SHADOW; shadow++; continue; }
      cell_states[i] = LOSCellState.VISIBLE;
      visible++;
      quality[i] = Math.fround(((r * 13 + c * 7 + Math.round(x)) % 97) / 100);
      projection[i] = Math.fround(((r * 5 + c * 11 + Math.round(y)) % 89) / 100);
    }
  }
  return { cell_states, quality, projection, visible_count: visible, shadow_count: shadow, unknown_ray_count: 0 };
}
/** El radar efectivo que arma `services/api.ts` para una petición LOS (perfil + overrides). */
function radarOfRequest(req: LOSRequest): FakeRadar {
  const profile = resolveRadar(req.radar_model_id)!;
  return effectiveRadar(profile, {
    rangeMin: req.range_min_m ?? null, rangeMax: req.range_max_m ?? null, elMin: req.el_min_deg ?? null, elMax: req.el_max_deg ?? null,
    azCenter: req.az_center_deg ?? null, azWidth: req.az_width_deg ?? null,
  });
}
const responseOf = (out: PlanWasmLos): LOSResponse => losResponseFromWasm(out, N, N, RES);

// ---- API falsa del análisis normal ----
const jobs = new Map<string, LOSRequest>();
const requests: LOSRequest[] = [];
let nextJob = 0;
const behavior = { hang: false, failAt: null as number | null, onFirstPoll: null as (() => void) | null };
function installApi(): void {
  jobs.clear();
  requests.length = 0;
  nextJob = 0;
  Object.assign(behavior, { hang: false, failAt: null, onFirstPoll: null });
  vi.mocked(api.runLOSAnalysis).mockImplementation(async (req: LOSRequest) => {
    const job_id = `los-job-${++nextJob}`;
    jobs.set(job_id, { ...req, radar_position: { ...req.radar_position } });
    requests.push(jobs.get(job_id)!);
    return { job_id, status: "PENDING", created_at: "now" } as JobResponse;
  });
  vi.mocked(api.getLOSJob).mockImplementation((async (id: string) => {
    const req = jobs.get(id)!;
    const hook = behavior.onFirstPoll;
    if (hook) { behavior.onFirstPoll = null; hook(); }
    if (behavior.hang) return { job_id: id, status: "PENDING", created_at: "now" };
    if (behavior.failAt !== null && Number(id.split("-").pop()) === behavior.failAt) {
      return { job_id: id, status: "FAILED", created_at: "now", error: "falló el LOS" };
    }
    const { x, y, z } = req.radar_position;
    return { job_id: id, status: "COMPLETED", created_at: "now", result: responseOf(fakeOut(x, y, z, radarOfRequest(req))) };
  }) as unknown as typeof api.getLOSJob);
}

/** Avanza los temporizadores falsos (sondeo de 1 s del store) dentro de `act`. */
async function tick(ms = 1100): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function settleAll(): Promise<void> {
  for (let i = 0; i < 40 && usePlanViewerRun.getState().running; i++) await tick(1000);
}

// ---- Plan de prueba ----
type Overrides = { rangeMin: number | null; rangeMax: number | null; elMin: number | null; elMax: number | null; azCenter: number | null; azWidth: number | null };
const NO_OVERRIDES: Overrides = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };
interface TeamSpec { model: string; overrides?: Partial<Overrides>; at: readonly [number, number]; azCenterDeg?: number | null; scan?: number | null; dz?: number }
const SPECS: readonly TeamSpec[] = [
  { model: "groundprobe-ssr-fx", overrides: { rangeMax: 190 }, at: [1100, 2100] },
  { model: "ibis-arcsar360", at: [1200, 2150], scan: 7 },
  { model: "groundprobe-ssr-fx", at: [1150, 2200], azCenterDeg: 30, overrides: { rangeMax: 260 } },
];
let terrain: PlanPeriodTerrain;
function params(spec: TeamSpec): PlanRadar["params"] {
  const profile = resolveRadar(spec.model)!;
  const overrides = { ...NO_OVERRIDES, ...spec.overrides };
  return {
    modelId: profile.model_id, modelName: profile.display_name, overrides,
    scan: spec.scan == null ? { timeMin: 4, overridden: false, factorySweepDeg: 150 } : { timeMin: spec.scan, overridden: true, factorySweepDeg: 360 },
    effective: effectiveRadar(profile, overrides),
  };
}
function seed(specs: readonly TeamSpec[] = SPECS): Plan {
  terrain = createPlanPeriodTerrain(GRID, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES,
    rows: N, cols: N, bounds: BOUNDS, gridSha256: "b".repeat(64) }, { terrain_id: "plan-test-P1", epoch: 1 });
  const radars: PlanRadar[] = specs.map((spec, i) => ({ id: `R${i + 1}` as PlanRadar["id"], number: i + 1,
    color: ["#ff4444", "#44aaff", "#44ff88", "#ffaa00"][i]!, params: params(spec) }));
  const placementOf = (spec: TeamSpec): PlanPlacement => {
    const ground = planGroundZ(terrain, spec.at[0], spec.at[1]);
    if (ground.kind !== "ok") throw new Error("posición sin datos");
    return { kind: "installed", x: spec.at[0], y: spec.at[1], heightAboveGroundM: 2, installGroundZ: ground.z + (spec.dz ?? 0),
      installedInPeriodId: "P1", azCenterDeg: spec.azCenterDeg ?? null, source: "manual" };
  };
  const plan: Plan = { name: "Plan de prueba", minedThresholdM: 2, radars, nextRadarNumber: specs.length + 1, nextPeriodNumber: 2,
    periods: [{ id: "P1", name: "Actual", date: null, terrainRef: terrain.ref, areas: [],
      placements: radars.map((radar, i) => ({ radarId: radar.id, placement: placementOf(specs[i]!) })) }] };
  useTerrainStore.setState({ metadata: { terrain_id: KEY.terrain_id, bounds: BOUNDS, resolution: RES, grid_rows: N, grid_cols: N },
    grid: terrain.grid as number[][], terrainKey: { ...KEY }, terrainEpoch: KEY.epoch, loading: false });
  useAnalysisStore.getState().activateTerrain({ ...KEY });
  usePlanStore.setState({ plan, terrains: new Map([["P1" as const, terrain]]), results: new Map(), selectedPeriodId: "P1",
    viewed: { periodId: "P1", terrainKey: { ...KEY }, revision: 1 }, pendingTerrains: [], error: null, notice: null });
  return plan;
}

const initialTerrain = useTerrainStore.getState();
const initialAnalysis = useAnalysisStore.getState();
const initialPolicy = useQualityPolicyStore.getState();
function resetStores(): void {
  useAnalysisStore.getState().cancelAnalysis();
  usePlanStore.getState().clearPlan();
  useVectorStore.getState().reset();
  useTerrainStore.setState(initialTerrain, true);
  useAnalysisStore.setState(initialAnalysis, true);
  useQualityPolicyStore.setState(initialPolicy, true);
  usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0 });
  retainedPlanLos.clear();
  localStorage.clear();
}
function userEntry(n: number): HistoryEntry {
  const position = { x: 1050 + n, y: 2050, z: 101 };
  const result = responseOf(fakeOut(position.x, position.y, position.z, { min_range_m: 0, max_range_m: 500, scan_pattern: "SAR360", azimuth_range_deg: null }));
  return {
    origin: "user", position, coveragePct: result.coverage_pct, timestamp: "00:00", result, radarId: "ibis-arcsar360", selected: false,
    terrain_id: KEY.terrain_id, terrain_epoch: KEY.epoch,
    snapshot: { terrainKey: { ...KEY }, analysisId: `user-${n}`, sourceAnalysisIds: [`user-${n}`], generation: 0,
      radars: [{ radarId: "ibis-arcsar360", radarModelId: "ibis-arcsar360", position, overrides: { ...NO_OVERRIDES },
        identity: { number: n, color: ["#ff4444", "#44aaff", "#44ff88", "#ffaa00", "#cc44ff", "#ff88cc", "#00ffcc", "#ffff44", "#008877", "#777700"][n - 1]! } }] },
  };
}

const analysis = () => useAnalysisStore.getState();
const section = (): HTMLElement => document.querySelector(".plan-analyze") as HTMLElement;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const startButton = () => button("Analizar en el visor") as HTMLButtonElement;
function mount(periodId: "P1" | "P2" = "P1") {
  return render(<PlanAnalyzeInViewer periodId={periodId} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  installApi();
});
afterEach(() => {
  cleanup();
  resetStores();
  vi.useRealTimers();
});

describe("estados del botón", () => {
  it("habilitado cuando el período es el visto y hay equipos operativos", () => {
    seed();
    mount();
    expect(startButton()).toBeEnabled();
    expect(startButton()).not.toHaveAttribute("title");
  });

  it("deshabilitado si el período no es el visto, con el texto en `title`", () => {
    seed();
    usePlanStore.setState({ viewed: null });
    mount();
    expect(startButton()).toBeDisabled();
    expect(startButton()).toHaveAttribute("title", "Primero ve este período en el visor.");
  });

  it("deshabilitado sin equipos operativos, con el texto en `title`", () => {
    seed([{ ...SPECS[0]!, dz: 5 }]);
    mount();
    expect(startButton()).toBeDisabled();
    expect(startButton()).toHaveAttribute("title", "No hay equipos operativos en este período.");
  });

  it("se vuelve a deshabilitar si cambia el período visto (la vista vence)", () => {
    seed();
    mount();
    act(() => { usePlanStore.setState({ viewed: null }); });
    expect(startButton()).toBeDisabled();
  });
});

describe("confirmación en línea", () => {
  it("muestra los equipos, la sección Radar, los omitidos y los descartados con los textos de §14.8; sin confirm()", () => {
    seed([{ ...SPECS[0]!, dz: 5 }, { ...SPECS[1]! }, { ...SPECS[2]! }]);
    useAnalysisStore.setState({ history: Array.from({ length: 9 }, (_, i) => userEntry(i + 1)) });
    const confirm = vi.spyOn(window, "confirm");
    mount();
    fireEvent.click(startButton());
    const group = screen.getByRole("group", { name: "Confirmar análisis del período" });
    expect(group).toHaveTextContent("Se calcularán 2 equipos con el análisis normal; quedarán en el historial y la sección Radar quedará con el Equipo 2.");
    const skipped = within(group).getByText(/^No se analiza:/u);
    expect(skipped).toHaveTextContent("No se analiza: Equipo 1: Minada: reubicar");
    expect(skipped).toHaveAttribute("title", "No se analiza: Equipo 1: Minada: reubicar");
    expect(group).toHaveTextContent("Se descartarán 1 análisis antiguos del historial.".replace("descartarán 1 análisis antiguos", "descartará 1 análisis antiguo"));
    expect(within(group).getByRole("button", { name: "Analizar" })).toBeEnabled();
    expect(within(group).getByRole("button", { name: "Cancelar" })).toBeEnabled();
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0); // nada corre hasta confirmar
    expect(analysis().history).toHaveLength(9);
  });

  it("con los tres equipos operativos y un historial que cabe, no hay línea de omitidos ni de descartados", () => {
    seed();
    mount();
    fireEvent.click(startButton());
    const group = screen.getByRole("group", { name: "Confirmar análisis del período" });
    expect(group).toHaveTextContent("Se calcularán 3 equipos con el análisis normal; quedarán en el historial y la sección Radar quedará con el Equipo 1.");
    expect(group).not.toHaveTextContent("No se analiza");
    expect(group).not.toHaveTextContent("descart");
  });

  it("Cancelar cierra la confirmación sin correr nada", () => {
    seed();
    mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Cancelar"));
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    expect(requests).toHaveLength(0);
    expect(isSuggestionRunning()).toBe(false);
  });

  it("las filas usan `.field-row` y no hay tarjetas", () => {
    seed();
    const { container } = mount();
    expect(container.querySelectorAll(".field-row").length).toBeGreaterThanOrEqual(1);
    expect(container.querySelector(".card, .plan-card")).toBeNull();
  });
});

describe("corrida: progreso, aviso final y cancelación", () => {
  it("Analizar muestra «Analizando Equipo n (i de k)…» y, al terminar, el aviso con el nombre del período", async () => {
    seed();
    mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    expect(screen.getByRole("status")).toHaveTextContent("Analizando Equipo 3 (1 de 3)…");
    expect(startButton()).toBeDisabled();
    await tick(1100);
    expect(screen.getByRole("status")).toHaveTextContent("Analizando Equipo 2 (2 de 3)…");
    await settleAll();
    expect(screen.getByRole("status")).toHaveTextContent("Cobertura de «Actual» en el visor: 3 equipos.");
    expect(startButton()).toBeEnabled();
    expect(analysis().history.filter((e) => e.selected)).toHaveLength(3);
    expect(isSuggestionRunning()).toBe(false);
  });

  it("Cancelar a mitad aborta la corrida: aviso de cancelada y de lo que quedó en el historial", async () => {
    seed();
    mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    await tick(1100); // Equipo 3 publicado, Equipo 2 en vuelo
    fireEvent.click(within(section()).getByRole("button", { name: "Cancelar" }));
    await tick(50);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Análisis del período cancelado. Quedaron en el historial los análisis de Equipo 3; el análisis del período quedó incompleto.");
    expect(analysis().history.filter((e) => e.selected)).toHaveLength(0);
    expect(isSuggestionRunning()).toBe(false);
    expect(startButton()).toBeEnabled();
  });

  it("«Ya está en el visor.» cuando las entradas ya están, sin confirmación y sin correr de nuevo", async () => {
    seed();
    const view = mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    await settleAll();
    const total = requests.length;
    act(() => { analysis().toggleHistoryEntrySelection(0); });
    view.rerender(<PlanAnalyzeInViewer periodId="P1" />);
    fireEvent.click(startButton());
    await tick(50);
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Ya está en el visor.");
    expect(requests).toHaveLength(total);
    expect(analysis().history.every((e) => e.selected)).toBe(true);
  });

  it("un fallo muestra «El análisis del Equipo n falló.» como alerta", async () => {
    seed();
    mount();
    behavior.failAt = 1;
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    await settleAll();
    expect(screen.getByRole("alert")).toHaveTextContent("El análisis del Equipo 3 falló.");
  });
});

describe("errores de precondición (alerta, sin cambios)", () => {
  it("sugerencia en curso", () => {
    seed();
    const release = acquirePlacementRunLock("suggestion")!;
    mount();
    fireEvent.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Ya hay una sugerencia de ubicación en curso.");
    expect(screen.queryByRole("group", { name: "Confirmar análisis del período" })).toBeNull();
    release();
  });

  it("cálculo en curso", () => {
    seed();
    useAnalysisStore.setState({ loading: true });
    mount();
    fireEvent.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Espera a que termine el cálculo en curso.");
  });

  it("perfil cambiado", () => {
    seed();
    const stale = usePlanStore.getState().plan!;
    const radars = stale.radars.map((r, i) => (i === 0 ? { ...r, params: { ...r.params, effective: { ...r.params.effective, max_range_m: 1 } } } : r));
    usePlanStore.setState({ plan: { ...stale, radars } });
    mount();
    fireEvent.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("El perfil del Equipo 1 cambió o no está instalado; reemplázalo con el radar actual.");
  });
});

describe("desmontaje", () => {
  it("aborta la corrida, suelta el candado y no deja setState ni errores de consola", async () => {
    seed();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    behavior.hang = true;
    const view = mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    await tick(2_000);
    expect(usePlanViewerRun.getState().running).toBe(true);
    expect(isSuggestionRunning()).toBe(true);
    view.unmount();
    await tick(50);
    expect(usePlanViewerRun.getState().running).toBe(false);
    expect(isSuggestionRunning()).toBe(false);
    expect(api.cancelLOSAnalysis).toHaveBeenCalled();
    expect(analysis().history.filter((e) => e.selected)).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("§14.6 · relación «Equipo n» ↔ «R n» y pines", () => {
  async function runIt(): Promise<void> {
    const view = mount();
    fireEvent.click(startButton());
    fireEvent.click(button("Analizar"));
    await settleAll();
    view.unmount();
  }

  it("usePlanViewerRelations entrega el «R n» del historial por equipo mientras la corrida es completa y vigente", async () => {
    seed();
    function Probe() {
      return <span data-testid="rel">{usePlanViewerRelations().map((r) => `${r.radarId}=${r.number}${r.shown ? "*" : ""}`).join(",")}</span>;
    }
    render(<Probe />);
    expect(screen.getByTestId("rel")).toHaveTextContent("");
    await runIt();
    expect(screen.getByTestId("rel")).toHaveTextContent("R1=3*,R2=2*,R3=1*");
    act(() => { analysis().toggleHistoryEntrySelection(0); }); // el usuario deselecciona la de arriba (Equipo 1)
    expect(screen.getByTestId("rel")).toHaveTextContent("R1=3,R2=2*,R3=1*");
    act(() => { usePlanStore.getState().setMinedThreshold(3); }); // el plan cambia: la relación ya no vale
    expect(screen.getByTestId("rel")).toHaveTextContent("");
  });

  it("PlanningPanel: monta el botón en el detalle del período y marca la fila y el detalle del equipo con «En el visor: R n»", async () => {
    seed();
    const originalSelect = usePlanStore.getState().selectPeriod;
    usePlanStore.setState({ selectPeriod: async () => undefined }); // sin lanzar el Worker del canal del plan
    render(<PlanningPanel />);
    const toggle = document.querySelector<HTMLButtonElement>('[data-section="planning"] .cs-section-toggle')!;
    if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
    const panel = within(document.querySelector('[data-section="planning"]') as HTMLElement);
    fireEvent.click(panel.getByRole("button", { name: /^Actual/u })); // abre el detalle del período
    expect(panel.getByRole("button", { name: "Analizar en el visor" })).toBeEnabled();
    fireEvent.click(panel.getByRole("button", { name: "Analizar en el visor" }));
    fireEvent.click(panel.getByRole("button", { name: "Analizar" }));
    await settleAll();
    expect(panel.getByRole("status")).toHaveTextContent("Cobertura de «Actual» en el visor: 3 equipos.");
    const row1 = panel.getByRole("button", { name: /^Equipo 1\b/u });
    expect(row1).toHaveAttribute("title", "En el visor: R 3");
    expect(panel.getByRole("button", { name: /^Equipo 3\b/u })).toHaveAttribute("title", "En el visor: R 1");
    fireEvent.click(row1);
    expect(row1.parentElement).toHaveTextContent("En el visor: R 3");
    // el panel no filtra identificadores internos: «R 3» lleva espacio; nada de «R3»
    expect(document.querySelector('[data-section="planning"]')!.textContent).not.toMatch(/\bR\d+\b/u);
    usePlanStore.setState({ selectPeriod: originalSelect });
  });

  it("PlanMarkers oculta el pin de los equipos cuyas entradas están seleccionadas y lo devuelve al deseleccionar", async () => {
    seed();
    const { container } = render(<PlanMarkers />);
    const names = () => Array.from(container.querySelectorAll("group")).map((g) => g.getAttribute("name"));
    expect(names()).toEqual(["plan-radar-R1", "plan-radar-R2", "plan-radar-R3"]);
    await runIt();
    expect(names()).toEqual([]); // el visor ya muestra el marcador del análisis
    act(() => { analysis().toggleHistoryEntrySelection(1); }); // deselecciona la entrada del Equipo 2
    expect(names()).toEqual(["plan-radar-R2"]);
    act(() => { analysis().toggleHistoryEntrySelection(1); });
    expect(names()).toEqual([]);
    // una corrida incompleta no oculta nada
    act(() => { usePlanViewerRun.setState({ run: { ...usePlanViewerRun.getState().run!, complete: false } }); });
    expect(names()).toEqual(["plan-radar-R1", "plan-radar-R2", "plan-radar-R3"]);
  });

  it("sin corrida, PlanMarkers sigue poniendo todos los pines", () => {
    seed();
    const { container } = render(<PlanMarkers />);
    expect(container.querySelectorAll("group")).toHaveLength(3);
  });
});

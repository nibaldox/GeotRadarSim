/**
 * Paquete C · «Sugerir ubicación» con la exclusión del plan (DESIGN §5.2, §10): la casilla «No usar
 * posiciones que se minan después» aparece solo con un período a la vista (`planStore.viewed` vigente) y
 * períodos siguientes con terreno; sin plan visto, el panel queda idéntico (los demás tests del panel no
 * cambian). Datos sintéticos: terrenos generados aquí y los assets públicos del «Plan de ejemplo».
 *
 * La LOS a resolución completa se simula (como en los demás tests del panel): solo se sustituyen
 * `runLOSAnalysis`/`getLOSJob`; el terreno, el plan y el optimizador (WASM real) son los de la app.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const losJobs = vi.hoisted(() => ({ requests: new Map<string, unknown>(), next: 0 }));
vi.mock("../services/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/api")>();
  return { ...real, runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});

import * as api from "../services/api";
import { useAnalysisStore } from "../store/analysisStore";
import { useAoiStore } from "../store/aoiStore";
import { usePlanStore } from "../store/planStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { LOSCellState } from "../types/api";
import type { LOSRequest, LOSResponse } from "../types/api";
import type { Plan, PlanPeriodId, PlanPeriodTerrain, PlanPlacement, PlanTerrainRef } from "../types/plan";
import { aoiMaskFingerprint } from "../utils/aoi/aoiMask";
import { createPlanPeriodTerrain, planExclusionMask, planGroundZ, planRadarStatus } from "../utils/planCalc";
import { loadRadarWasm } from "../wasm/loader";
import { runOptimizerJob, type OptimizerJobRequest, type OptimizerWasm } from "../workers/optimizerWorker";
import {
  PLAN_VIEWER_BUSY_MESSAGE,
  SUGGESTION_BUSY_MESSAGE,
  acquirePlacementRunLock,
  setOptimizerRunnerForTests,
  type OptimizerRunner,
} from "../placement/suggestPositions";
import { SuggestPositionsPanel, errorText } from "./SuggestPositionsPanel";

const CHECKBOX = "No usar posiciones que se minan después";
const NOTE = /^Se excluyen? (\d+) posici(?:ón|ones) que se (?:mina|minan) en los períodos siguientes\.$/u;

let wasm: OptimizerWasm;
let requests: OptimizerJobRequest[] = [];
const realRunner: OptimizerRunner = async (request, { signal }) => {
  requests.push(request);
  if (signal.aborted) return { status: "cancelled" };
  return { status: "result", result: runOptimizerJob(request, { wasm, now: () => 0 }) };
};

/** LOS simulada: todo nodo con dato es visible; calidad determinista. */
function fakeLosResponse(): LOSResponse {
  const { grid, metadata } = useTerrainStore.getState();
  const rows = metadata!.grid_rows;
  const cols = metadata!.grid_cols;
  const states = new Uint8Array(rows * cols);
  const quality = new Float32Array(rows * cols).fill(-1);
  const projection = new Float32Array(rows * cols).fill(Number.NaN);
  let visible = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!Number.isFinite(grid![r]![c]!)) { states[i] = LOSCellState.NODATA; continue; }
      states[i] = LOSCellState.VISIBLE;
      visible++;
      quality[i] = ((r * 13 + c * 7) % 100) / 100;
      projection[i] = ((r * 5 + c * 11) % 100) / 100;
    }
  }
  return {
    shadow_grid: [], cell_states: states, grid_rows: rows, grid_cols: cols, resolution: metadata!.resolution, coverage_polygon: [],
    coverage_pct: 100, completeness_pct: 100, visible_area_m2: visible * metadata!.resolution ** 2, shadow_zones: [],
    flat_quality_grid: quality, quality_model: "geometric-v2", flat_projection_grid: projection, engine_used: "ts",
  };
}
function installFakeLos(): void {
  losJobs.requests.clear();
  const m = vi.mocked(api);
  m.runLOSAnalysis.mockImplementation(async (request: LOSRequest) => {
    losJobs.next += 1;
    const job_id = `los-job-${losJobs.next}`;
    losJobs.requests.set(job_id, request);
    return { job_id, status: "PENDING", created_at: "now" } as Awaited<ReturnType<typeof api.runLOSAnalysis>>;
  });
  m.getLOSJob.mockImplementation((async (id: string) => ({
    job_id: id, status: "COMPLETED", created_at: "now", result: fakeLosResponse(),
  })) as unknown as typeof api.getLOSJob);
}

const initialTerrain = useTerrainStore.getState();
const initialAnalysis = useAnalysisStore.getState();
const initialPlan = usePlanStore.getState();
function resetAll(): void {
  useAnalysisStore.getState().cancelAnalysis();
  usePlanStore.getState().clearPlan();
  useTerrainStore.setState(initialTerrain, true);
  useAnalysisStore.setState(initialAnalysis, true);
  usePlanStore.setState(initialPlan, true);
  useAoiStore.getState().clear();
  useQualityPolicyStore.getState().resetPolicy();
}

// ---------------------------------------------------------------------------
// Fixture sintético: cuenco de 200 × 120 m a 2 m; en los períodos siguientes, la mitad oeste baja 10 m.

const RES = 2;
const ROWS = 61;
const COLS = 101;
const HALF = 50; // columnas c < HALF se minan
const BOUNDS = { min_x: 1000, min_y: 2000, max_x: 1000 + (COLS - 1) * RES, max_y: 2000 + (ROWS - 1) * RES, min_z: 90, max_z: 130 };
const metadataOf = () => ({ resolution: RES, grid_rows: ROWS, grid_cols: COLS, bounds: BOUNDS });
const bowl = (drop = 0): number[][] => Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) =>
  100 + 0.004 * ((c - 50) ** 2 + (r - 30) ** 2) - (c < HALF ? drop : 0)));
const refOf = (sha: string): PlanTerrainRef => ({
  format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64), fileBytes: 8, resolution: RES, rows: ROWS, cols: COLS,
  bounds: BOUNDS, gridSha256: sha.repeat(64),
});

async function activateSynthetic(): Promise<void> {
  const outcome = await useTerrainStore.getState().activatePlanPeriodTerrain({ grid: bowl(), metadata: metadataOf() });
  expect(outcome.outcome).toBe("activated");
}

interface SeedOptions { later?: ReadonlyArray<boolean>; viewed?: boolean; threshold?: number; sameGrid?: boolean }
/** Planes con P1 = el terreno activo (misma grilla) y `later` períodos siguientes (true = con terreno). */
function seedPlan(options: SeedOptions = {}): { plan: Plan; terrains: Map<PlanPeriodId, PlanPeriodTerrain> } {
  const { later = [true, true], viewed = true, threshold = 2, sameGrid = true } = options;
  const active = useTerrainStore.getState();
  const terrains = new Map<PlanPeriodId, PlanPeriodTerrain>();
  terrains.set("P1", createPlanPeriodTerrain(sameGrid ? active.grid! : bowl(), refOf("b"), { terrain_id: "plan-test-P1", epoch: 1 }));
  const periods: Plan["periods"][number][] = [{ id: "P1", name: "Actual", date: null, terrainRef: terrains.get("P1")!.ref, areas: [], placements: [] }];
  later.forEach((hasTerrain, i) => {
    const id = `P${i + 2}` as PlanPeriodId;
    if (hasTerrain) terrains.set(id, createPlanPeriodTerrain(bowl(10), refOf("c"), { terrain_id: `plan-test-${id}`, epoch: i + 2 }));
    periods.push({ id, name: `Período ${i + 2}`, date: null, terrainRef: hasTerrain ? terrains.get(id)!.ref : null, areas: [], placements: [] });
  });
  const plan: Plan = { name: "Plan sintético", minedThresholdM: threshold, radars: [], nextRadarNumber: 1, nextPeriodNumber: periods.length + 1, periods };
  usePlanStore.setState({
    plan, terrains, results: new Map(), selectedPeriodId: "P1", pendingTerrains: [], error: null, notice: null,
    viewed: viewed ? { periodId: "P1", terrainKey: { ...useTerrainStore.getState().terrainKey! }, revision: terrains.get("P1")!.key.epoch } : null,
  });
  return { plan, terrains };
}
const expectedMask = (terrains: Map<PlanPeriodId, PlanPeriodTerrain>, threshold = 2): Uint8Array =>
  planExclusionMask(terrains.get("P1")!, [terrains.get("P2")!, terrains.get("P3")!], threshold);

async function selectRadar(): Promise<void> {
  await useAnalysisStore.getState().loadRadars();
  useAnalysisStore.getState().selectRadar("groundprobe-ssr-fx");
}
/** «Área visible» da cifras sin depender de la incidencia sobre un cuenco casi plano. */
function renderPanel(): void {
  render(<SuggestPositionsPanel />);
  fireEvent.change(screen.getByLabelText("Objetivo"), { target: { value: "VISIBLE_AREA" } });
}
const button = () => screen.getByRole("button", { name: "Calcular sugerencia" });
const checkbox = () => screen.getByLabelText(CHECKBOX) as HTMLInputElement;
const columnsOfHistory = (): number[] =>
  useAnalysisStore.getState().history.map((e) => Math.round((e.position.x - BOUNDS.min_x) / RES));
async function settle(ms = 30_000) {
  for (let t = 0; t < ms; t += 250) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
}
async function calculate() {
  await act(async () => { fireEvent.click(button()); });
  await settle();
}
async function drive<T>(promise: Promise<T>, maxMs = 60_000): Promise<T> {
  let done = false;
  const tracked = promise.finally(() => { done = true; });
  for (let t = 0; t < maxMs && !done; t += 250) await vi.advanceTimersByTimeAsync(250);
  return tracked;
}
async function fillHistory(n: number): Promise<void> {
  const key = useTerrainStore.getState().terrainKey!;
  for (let i = 0; i < n; i++) {
    useAnalysisStore.getState().setRadarPosition({ x: BOUNDS.min_x + 120 + 5 * i, y: BOUNDS.min_y + 60, z: 105 });
    await drive(useAnalysisStore.getState().runAnalysisAndWait(key.terrain_id));
  }
}

beforeAll(async () => {
  wasm = (await loadRadarWasm()) as unknown as OptimizerWasm;
});

describe("la casilla de exclusión (panel con terreno sintético)", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetAll();
    installFakeLos();
    localStorage.setItem("geotradar-collapse-suggest", "false");
    requests = [];
    setOptimizerRunnerForTests({ runner: realRunner, available: () => true });
    await drive(activateSynthetic());
    await drive(selectRadar());
  });
  afterEach(() => {
    cleanup();
    setOptimizerRunnerForTests(null);
    resetAll();
    vi.useRealTimers();
  });

  describe("sin plan visto el panel queda idéntico", () => {
    const only2Checks = () => {
      expect(screen.queryByLabelText(CHECKBOX)).toBeNull();
      expect(document.querySelector(".suggest-exclusion")).toBeNull();
      expect(screen.getAllByRole("checkbox")).toHaveLength(2); // «Usar el área…» y «Conservar los radares…»
      expect(screen.getByLabelText("Usar el área a monitorear")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Calcular sugerencia" })).toBeTruthy();
    };

    it("sin plan", () => {
      renderPanel();
      only2Checks();
    });
    it("con plan pero sin período a la vista", () => {
      seedPlan({ viewed: false });
      renderPanel();
      only2Checks();
    });
    it("con la vista de otro terreno (clave que no es la activa)", () => {
      seedPlan();
      usePlanStore.setState({ viewed: { periodId: "P1", terrainKey: { terrain_id: "plan-otro", epoch: 99 }, revision: 1 } });
      renderPanel();
      only2Checks();
    });
    it("con la vista de un período cuya grilla no es la que muestra el visor", () => {
      seedPlan({ sameGrid: false });
      renderPanel();
      only2Checks();
    });
    it("sin períodos siguientes", () => {
      seedPlan({ later: [] });
      renderPanel();
      only2Checks();
    });
    it("con períodos siguientes que aún no tienen terreno", () => {
      seedPlan({ later: [false, false] });
      renderPanel();
      only2Checks();
    });
    it("al perder la vista la casilla desaparece", () => {
      seedPlan();
      renderPanel();
      expect(checkbox()).toBeTruthy();
      act(() => usePlanStore.setState({ viewed: null }));
      expect(screen.queryByLabelText(CHECKBOX)).toBeNull();
    });
  });

  describe("con un período a la vista", () => {
    it("aparece marcada, en una fila «suggest-exclusion field-row», y dice cuántas posiciones excluye", () => {
      const { terrains } = seedPlan();
      renderPanel();
      const box = checkbox();
      expect(box.checked).toBe(true);
      const row = box.closest(".suggest-exclusion")!;
      expect(row).toBeTruthy();
      expect(row.classList.contains("field-row")).toBe(true);
      const count = expectedMask(terrains).reduce((a, v) => a + v, 0);
      expect(count).toBe(HALF * ROWS);
      const note = screen.getAllByText(NOTE).map((n) => n.textContent!);
      expect(note).toHaveLength(1);
      expect(note[0]).toBe(`Se excluyen ${count} posiciones que se minan en los períodos siguientes.`);
    });

    it("al desmarcarla, la nota de la cifra desaparece", () => {
      seedPlan();
      renderPanel();
      fireEvent.click(checkbox());
      expect(checkbox().checked).toBe(false);
      expect(screen.queryByText(NOTE)).toBeNull();
    });

    it("marcada: el optimizador recibe la máscara del plan y las posiciones quedan donde no se mina", async () => {
      const { terrains } = seedPlan();
      renderPanel();
      await calculate();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(requests).toHaveLength(1);
      const sent = requests[0]!.excludedNodes!;
      expect(sent).toBeInstanceOf(Uint8Array);
      expect(Array.from(sent)).toEqual(Array.from(expectedMask(terrains)));
      expect(aoiMaskFingerprint(sent)).toBe(aoiMaskFingerprint(expectedMask(terrains)));
      const columns = columnsOfHistory();
      expect(columns.length).toBeGreaterThan(0);
      for (const col of columns) expect(col).toBeGreaterThanOrEqual(HALF);
      expect(screen.getByTestId("suggest-results")).toBeTruthy();
    });

    it("desmarcada: la petición no lleva la máscara", async () => {
      seedPlan();
      renderPanel();
      fireEvent.click(checkbox());
      await calculate();
      expect(requests).toHaveLength(1);
      expect("excludedNodes" in requests[0]!).toBe(false);
      expect(screen.getByTestId("suggest-results")).toBeTruthy();
    });

    it("la máscara usa el umbral del plan: con un umbral mayor que la caída no se excluye nada", async () => {
      seedPlan({ threshold: 12 });
      renderPanel();
      expect(screen.getByText("Se excluyen 0 posiciones que se minan en los períodos siguientes.")).toBeTruthy();
      await calculate();
      expect(requests[0]!.excludedNodes!.every((v) => v === 0)).toBe(true);
    });

    it("la tarjeta de confirmación (historial lleno) agrega «Se excluyen N posiciones…» y la corrida usa esa máscara", async () => {
      seedPlan();
      await drive(fillHistory(10));
      seedPlan(); // el historial no cambia el terreno; se reafirma la vista
      renderPanel();
      await act(async () => { fireEvent.click(button()); });
      const dialog = screen.getByRole("alertdialog");
      expect(dialog.textContent).toMatch(/Se excluyen 3050 posiciones que se minan en los períodos siguientes\./u);
      expect(requests).toHaveLength(0);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continuar" })); });
      await settle();
      expect(requests).toHaveLength(1);
      expect(requests[0]!.excludedNodes).toBeDefined();
    });

    it("si el plan cambia con la tarjeta abierta, «Continuar» no corre y avisa", async () => {
      seedPlan();
      await drive(fillHistory(10));
      const { plan } = seedPlan();
      renderPanel();
      await act(async () => { fireEvent.click(button()); });
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      act(() => usePlanStore.setState({ plan: { ...plan, minedThresholdM: 12 } }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continuar" })); });
      await settle(1000);
      expect(screen.getByRole("alert").textContent).toBe("El plan cambió; revisa las opciones y vuelve a calcular.");
      expect(requests).toHaveLength(0);
      expect(useAnalysisStore.getState().history).toHaveLength(10);
    });

    it("desmarcada, la tarjeta no menciona la exclusión", async () => {
      seedPlan();
      await drive(fillHistory(10));
      seedPlan();
      renderPanel();
      fireEvent.click(checkbox());
      await act(async () => { fireEvent.click(button()); });
      expect(screen.getByRole("alertdialog").textContent).not.toMatch(/se minan/u);
    });
  });

  describe("SUPERSEDED (R9): el plan o el terreno cambian durante la sugerencia", () => {
    const superseded = () => {
      expect(screen.getByRole("alert").textContent).toMatch(/^La búsqueda se descartó porque cambió/u);
      expect(screen.queryByTestId("suggest-results")).toBeNull();
      expect(useAnalysisStore.getState().history).toHaveLength(0);
    };
    const during = (change: () => void | Promise<void>): void => {
      setOptimizerRunnerForTests({
        available: () => true,
        runner: async (request, options) => {
          const out = await realRunner(request, options);
          await change();
          return out;
        },
      });
    };

    it("el plan cambia (otro umbral, otra máscara) mientras el optimizador trabaja", async () => {
      const { plan } = seedPlan();
      during(() => { usePlanStore.setState({ plan: { ...plan, minedThresholdM: 12 } }); });
      renderPanel();
      await calculate();
      superseded();
    });

    it("quitar un período siguiente que no cambia la máscara no anula la corrida", async () => {
      const { plan, terrains } = seedPlan({ later: [true, true] });
      during(() => {
        const rest = new Map(terrains);
        rest.delete("P3");
        usePlanStore.setState({ plan: { ...plan, periods: plan.periods.slice(0, 2) }, terrains: rest });
      });
      renderPanel();
      await calculate();
      // Ambos períodos siguientes bajan igual: con uno solo la máscara es la misma.
      expect(screen.queryByTestId("suggest-results")).not.toBeNull();
    });

    it("el período deja de estar a la vista", async () => {
      seedPlan();
      during(() => { usePlanStore.setState({ viewed: null }); });
      renderPanel();
      await calculate();
      superseded();
    });

    it("cambia el terreno activo", async () => {
      seedPlan();
      during(async () => {
        await useTerrainStore.getState().activatePlanPeriodTerrain({ grid: bowl(1), metadata: metadataOf() });
      });
      renderPanel();
      await calculate();
      superseded();
    });

    it("un cambio del plan que no altera la máscara (renombrar) no anula la corrida", async () => {
      const { plan } = seedPlan();
      during(() => { usePlanStore.setState({ plan: { ...plan, name: "Otro nombre" } }); });
      renderPanel();
      await calculate();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByTestId("suggest-results")).toBeTruthy();
    });

    it("el plan cambia entre dos verificaciones: la corrida se descarta y lo que ya entró se informa como «Sugerencia n»", async () => {
      const { plan } = seedPlan();
      fireEventK(2);
      const unsubscribe = useAnalysisStore.subscribe((state) => {
        if (state.history.length >= 1) usePlanStore.setState({ plan: { ...plan, minedThresholdM: 12 } });
      });
      await calculate();
      unsubscribe();
      expect(screen.getByRole("alert").textContent).toMatch(/Quedaron en el historial: Sugerencia 1/u);
      expect(useAnalysisStore.getState().history).toHaveLength(1);
    });

    function fireEventK(k: number): void {
      renderPanel();
      fireEvent.change(screen.getByLabelText("Cantidad de radares"), { target: { value: String(k) } });
    }
  });

  describe("candado compartido en el panel", () => {
    it("con «Analizar en el visor» en curso, el panel dice que hay un análisis del plan y deshabilita «Calcular sugerencia»", () => {
      renderPanel();
      expect(screen.queryByText(SUGGESTION_BUSY_MESSAGE)).toBeNull();
      let release: (() => void) | null = null;
      act(() => { release = acquirePlacementRunLock("plan-viewer"); });
      expect(screen.getByText(PLAN_VIEWER_BUSY_MESSAGE)).toBeTruthy();
      expect(screen.queryByText(SUGGESTION_BUSY_MESSAGE)).toBeNull();
      expect((button() as HTMLButtonElement).disabled).toBe(true);
      act(() => release!());
      expect(screen.queryByText(PLAN_VIEWER_BUSY_MESSAGE)).toBeNull();
      expect((button() as HTMLButtonElement).disabled).toBe(false);
    });

    it("el texto del panel para BUSY distingue al dueño", () => {
      expect(errorText("BUSY", SUGGESTION_BUSY_MESSAGE)).toBe("Ya hay una sugerencia de ubicación en curso; espera a que termine.");
      expect(errorText("BUSY", PLAN_VIEWER_BUSY_MESSAGE)).toBe("Hay un análisis del plan en curso; espera a que termine y vuelve a intentarlo.");
    });
  });
});

// ---------------------------------------------------------------------------
// De punta a punta con los assets sintéticos públicos y el «Plan de ejemplo».

async function readSample(name: string): Promise<Uint8Array> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string): Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
function stubSampleFetch(): void {
  vi.stubGlobal("fetch", async (url: string) => {
    const bytes = await readSample(url.split("/").pop()!);
    return { ok: true, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.buffer };
  });
}

describe("de punta a punta: «Plan de ejemplo», «Actual», prepareSuggestionFor(\"R1\")", () => {
  const E2E_MS = 900_000;
  const report: Record<string, unknown> = {};
  let withMask: Array<{ x: number; y: number; statuses: string[] }> = [];
  let without: Array<{ x: number; y: number; statuses: string[] }> = [];
  let maskCount = 0;
  let maskRequest: Uint8Array | null = null;

  /** Estado en cada período siguiente de lo que se instalaría en la posición sugerida (misma regla del plan). */
  function statusesAt(x: number, y: number): string[] {
    const { plan, terrains } = usePlanStore.getState();
    const first = planGroundZ(terrains.get("P1")!, x, y);
    if (first.kind !== "ok") return ["SIN_DATOS_EN_ACTUAL"];
    const placement: PlanPlacement = { kind: "installed", x, y, heightAboveGroundM: 2, installGroundZ: first.z, installedInPeriodId: "P1", azCenterDeg: null, source: "suggested" };
    return ["P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].map((id) => planRadarStatus(placement, terrains.get(id as PlanPeriodId)!, plan!.minedThresholdM).status);
  }
  const suggested = () => useAnalysisStore.getState().history.map((e) => ({ x: e.position.x, y: e.position.y, statuses: statusesAt(e.position.x, e.position.y) }));

  async function runPanel(useExclusion: boolean): Promise<void> {
    render(<SuggestPositionsPanel />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Calcular sugerencia" })).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cantidad de radares"), { target: { value: "2" } }); // k = 2: con k = 1 el ejemplo no se mina
    if (useExclusion) expect(checkbox().checked).toBe(true);
    else fireEvent.click(checkbox());
    fireEvent.click(button());
    await waitFor(() => expect(screen.queryByTestId("suggest-results") ?? screen.queryByRole("alert")).toBeTruthy(), { timeout: E2E_MS, interval: 500 });
    expect(screen.queryByRole("alert")).toBeNull();
  }

  beforeAll(async () => {
    resetAll();
    installFakeLos();
    localStorage.setItem("geotradar-collapse-suggest", "false");
    stubSampleFetch();
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        requests.push(request);
        if (options.signal.aborted) return { status: "cancelled" };
        return { status: "result", result: runOptimizerJob(request, { wasm, now: () => 0 }) };
      },
    });
    requests = [];
    const store = usePlanStore.getState();
    await store.loadExamplePlan();
    await usePlanStore.getState().viewPeriod("P1");
    await useAnalysisStore.getState().loadRadars();
    expect(usePlanStore.getState().prepareSuggestionFor("R1")).toBe(true);
    const t0 = performance.now();
    await runPanel(true);
    report.withMaskMs = Math.round(performance.now() - t0);
    maskRequest = requests[0]!.excludedNodes ?? null;
    maskCount = maskRequest ? maskRequest.reduce((a, v) => a + v, 0) : -1;
    withMask = suggested();
    cleanup();
    // Mismo caso sin exclusión: se vuelve a ver «Actual» (limpia el historial) y se prepara el equipo.
    await usePlanStore.getState().viewPeriod("P1");
    expect(usePlanStore.getState().prepareSuggestionFor("R1")).toBe(true);
    requests = [];
    const t1 = performance.now();
    await runPanel(false);
    report.withoutMaskMs = Math.round(performance.now() - t1);
    without = suggested();
    expect("excludedNodes" in requests[0]!).toBe(false);
    cleanup();
  }, E2E_MS);

  afterAll(() => {
    console.info(`[C e2e] ${JSON.stringify({ ...report, maskCount, withMask, without })}`);
    cleanup();
    setOptimizerRunnerForTests(null);
    vi.unstubAllGlobals();
    resetAll();
  });

  it("el período visto es «Actual», con 9 períodos y R1 preparado con el perfil del plan", () => {
    const state = usePlanStore.getState();
    expect(state.plan!.name).toBe("Plan de ejemplo");
    expect(state.viewed!.periodId).toBe("P1");
    expect(useAnalysisStore.getState().selectedRadarId).toBe("groundprobe-ssr-fx");
  });

  it("la petición lleva la máscara de planExclusionMask del núcleo con el umbral del plan", () => {
    const { plan, terrains } = usePlanStore.getState();
    const mask = planExclusionMask(terrains.get("P1")!, ["P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"].map((id) => terrains.get(id as PlanPeriodId)!), plan!.minedThresholdM);
    expect(maskRequest).not.toBeNull();
    expect(aoiMaskFingerprint(maskRequest!)).toBe(aoiMaskFingerprint(mask));
    expect(maskCount).toBeGreaterThan(0);
    expect(maskCount).toBe(mask.reduce((a, v) => a + v, 0));
  });

  it("con la exclusión activa, ninguna posición sugerida queda MINED ni FILLED en los períodos siguientes", () => {
    expect(withMask.length).toBe(2);
    for (const entry of withMask) expect(entry.statuses, `(${entry.x}, ${entry.y})`).toEqual(Array(8).fill("OPERATIONAL"));
  });

  it("el mismo caso sin exclusión propone al menos una posición que se mina o se rellena en los períodos siguientes", () => {
    expect(without.length).toBe(2);
    const bad = without.filter((entry) => entry.statuses.some((s) => s === "MINED" || s === "FILLED"));
    expect(bad.length).toBeGreaterThanOrEqual(1);
    // La exclusión cambia lo propuesto: lo que se minaba ya no está entre las posiciones con exclusión.
    const withKeys = new Set(withMask.map((e) => `${e.x},${e.y}`));
    for (const entry of bad) expect(withKeys.has(`${entry.x},${entry.y}`)).toBe(false);
  });
});

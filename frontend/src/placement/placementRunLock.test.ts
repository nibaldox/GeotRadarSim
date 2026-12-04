/**
 * Paquete C · candado compartido de la sugerencia (DESIGN §14.4, R16): `acquirePlacementRunLock` /
 * `placementRunOwner`. Un dueño que no suelta bloquea a los dos llamadores («Sugerir ubicación» y
 * «Analizar en el visor»), así que cada salida y cada par de llamadores tiene su prueba.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/api", () => ({
  listRadars: vi.fn(), runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn(),
  runSensitivityAnalysis: vi.fn(), cancelSensitivityAnalysis: vi.fn(), releaseSensitivityJob: vi.fn(),
  generateSynthetic: vi.fn(), getTerrainGrid: vi.fn(), activateTerrain: vi.fn(), releaseTerrain: vi.fn(),
  uploadDXF: vi.fn(), uploadSTL: vi.fn(), previewTerrainBounds: vi.fn(), exportPDF: vi.fn(), exportCSV: vi.fn(),
}));

import { useAnalysisStore } from "../store/analysisStore";
import { useAoiStore } from "../store/aoiStore";
import { loadRadarWasm } from "../wasm/loader";
import { runOptimizerJob, type OptimizerWasm } from "../workers/optimizerWorker";
import type { ToolEnvelope } from "./toolEnvelope";
import {
  PLAN_VIEWER_BUSY_MESSAGE,
  SUGGESTION_BUSY_MESSAGE,
  acquirePlacementRunLock,
  isSuggestionRunning,
  placementRunOwner,
  setOptimizerRunnerForTests,
  subscribeSuggestionLock,
  type OptimizerRunner,
} from "./suggestPositions";
import { createSuggestionToolkit, ctxFor, drive, installFakeApi, loadProfiles, loadTerrain, resetStores } from "./placement.testSupport";

let wasm: OptimizerWasm;
let runnerCalls = 0;
const realRunner: OptimizerRunner = async (request, { signal }) => {
  runnerCalls++;
  if (signal.aborted) return { status: "cancelled" };
  return { status: "result", result: runOptimizerJob(request, { wasm, now: () => 0 }) };
};

const ARGS = { k: 1, candidate_set: "regular_grid", min_separation_m: 5, height_above_ground_m: 2, time_budget_s: 90, objective: "USEFUL_INCIDENCE", keep_analysis_refs: [] };
const tool = () => createSuggestionToolkit().tools[0]!;
const code = (env: ToolEnvelope): string => (env.ok ? "OK" : env.error.code);

beforeEach(async () => {
  wasm = (await loadRadarWasm()) as unknown as OptimizerWasm;
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  useAoiStore.getState().clear();
  installFakeApi();
  runnerCalls = 0;
  setOptimizerRunnerForTests({ runner: realRunner, available: () => true });
});
afterEach(() => {
  setOptimizerRunnerForTests(null);
  resetStores();
  vi.useRealTimers();
});

async function ready(): Promise<void> {
  await drive(loadTerrain(30, 20, 1));
  await loadProfiles();
  useAnalysisStore.getState().selectRadar("perfil-a");
}

describe("acquirePlacementRunLock · el candado en sí", () => {
  it("toma, informa al dueño y suelta; un segundo intento mientras está tomado da null", () => {
    expect(isSuggestionRunning()).toBe(false);
    expect(placementRunOwner()).toBeNull();
    const release = acquirePlacementRunLock("plan-viewer");
    expect(release).toBeTypeOf("function");
    expect(isSuggestionRunning()).toBe(true);
    expect(placementRunOwner()).toBe("plan-viewer");
    expect(acquirePlacementRunLock("plan-viewer")).toBeNull();
    expect(acquirePlacementRunLock("suggestion")).toBeNull();
    expect(placementRunOwner()).toBe("plan-viewer"); // el intento fallido no cambia al dueño
    release!();
    expect(isSuggestionRunning()).toBe(false);
    expect(placementRunOwner()).toBeNull();
    const again = acquirePlacementRunLock("suggestion");
    expect(placementRunOwner()).toBe("suggestion");
    again!();
  });

  it("soltar dos veces no libera el candado de un dueño posterior", () => {
    const first = acquirePlacementRunLock("suggestion")!;
    first();
    const second = acquirePlacementRunLock("plan-viewer")!;
    first(); // suelta tardía y repetida del primer dueño
    expect(isSuggestionRunning()).toBe(true);
    expect(placementRunOwner()).toBe("plan-viewer");
    second();
    expect(isSuggestionRunning()).toBe(false);
  });

  it("avisa a los suscriptores al tomar y al soltar (una vez cada uno) y tolera a uno que falla", () => {
    const seen: Array<string | null> = [];
    const broken = vi.fn(() => { throw new Error("listener roto"); });
    const stopBroken = subscribeSuggestionLock(broken);
    const stop = subscribeSuggestionLock(() => seen.push(placementRunOwner()));
    const release = acquirePlacementRunLock("plan-viewer")!;
    release();
    release();
    expect(seen).toEqual(["plan-viewer", null]);
    expect(broken).toHaveBeenCalledTimes(2);
    stop();
    stopBroken();
    acquirePlacementRunLock("suggestion")!();
    expect(seen).toHaveLength(2); // dado de baja: ya no escucha
  });

  it("un dueño que suelta en un finally libera aunque el cuerpo lance", () => {
    expect(() => {
      const release = acquirePlacementRunLock("plan-viewer")!;
      try {
        throw new Error("falla a mitad de «Analizar en el visor»");
      } finally {
        release();
      }
    }).toThrow("falla a mitad");
    expect(isSuggestionRunning()).toBe(false);
  });
});

describe("la sugerencia toma el candado como «suggestion» y lo suelta en toda salida", () => {
  it("mientras corre, el dueño es «suggestion»", async () => {
    await ready();
    let ownerInside: string | null = null;
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        ownerInside = placementRunOwner();
        return realRunner(request, options);
      },
    });
    const pending = tool().execute(ARGS, ctxFor());
    expect(placementRunOwner()).toBe("suggestion");
    expect(isSuggestionRunning()).toBe(true);
    await drive(pending);
    expect(ownerInside).toBe("suggestion");
  });

  const exits: ReadonlyArray<readonly [string, string, () => OptimizerRunner | null, (() => AbortSignal) | null]> = [
    ["éxito", "OK", () => realRunner, null],
    ["error del optimizador", "ANALYSIS_FAILED", () => async () => ({ status: "error", code: "OPTIMIZER_FAILED", message: "x" }), null],
    ["excepción del runner", "THROW", () => async () => { throw new Error("boom"); }, null],
    ["cancelación durante el cálculo", "CANCELLED_BY_USER", () => async () => ({ status: "cancelled" }), null],
    ["cancelación antes de empezar", "CANCELLED_BY_USER", () => realRunner, () => { const c = new AbortController(); c.abort(); return c.signal; }],
    ["SUPERSEDED por cambio de configuración", "SUPERSEDED", () => async (request, options) => {
      const out = await realRunner(request, options);
      useAnalysisStore.getState().setOverrides({ rangeMax: 7 });
      return out;
    }, null],
    ["rechazo temprano (argumentos no válidos)", "INVALID_ARGUMENT", () => realRunner, null],
  ];

  it.each(exits)("salida: %s", async (label, expected, runner, signal) => {
    await ready();
    setOptimizerRunnerForTests({ available: () => true, runner: runner()! });
    const args = label.startsWith("rechazo") ? { ...ARGS, k: 9 } : ARGS;
    const pending = tool().execute(args, ctxFor(signal ? signal() : undefined));
    expect(isSuggestionRunning()).toBe(true);
    const outcome = await drive(pending.then((env) => code(env), () => "THROW"));
    expect(outcome).toBe(expected);
    expect(isSuggestionRunning()).toBe(false);
    expect(placementRunOwner()).toBeNull();
    const next = acquirePlacementRunLock("plan-viewer");
    expect(next).not.toBeNull(); // el siguiente llamador puede tomarlo
    next!();
  });

  it("sin terreno (NO_TERRAIN) también suelta el candado", async () => {
    const env = await drive(tool().execute(ARGS, ctxFor()));
    expect(code(env)).not.toBe("OK");
    expect(isSuggestionRunning()).toBe(false);
  });

  it("NOT_AVAILABLE (sin Workers) también suelta el candado", async () => {
    await ready();
    setOptimizerRunnerForTests({ runner: realRunner, available: () => false });
    expect(code(await drive(tool().execute(ARGS, ctxFor())))).toBe("NOT_AVAILABLE");
    expect(isSuggestionRunning()).toBe(false);
  });
});

describe("pares de llamadores", () => {
  it("sugerencia ↔ sugerencia: la segunda es BUSY con el texto de la sugerencia y no corre el optimizador", async () => {
    await ready();
    const first = tool().execute(ARGS, ctxFor());
    const second = await tool().execute(ARGS, ctxFor());
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.code).toBe("BUSY");
      expect(second.error.message).toBe(SUGGESTION_BUSY_MESSAGE);
    }
    expect(placementRunOwner()).toBe("suggestion"); // la segunda no le quitó el candado a la primera
    expect(code(await drive(first))).toBe("OK");
    expect(runnerCalls).toBe(1);
    expect(isSuggestionRunning()).toBe(false);
  });

  it("plan-viewer → sugerencia: la sugerencia es BUSY con «Ya hay un análisis del plan en curso.», sin optimizador y sin cambiar nada", async () => {
    await ready();
    const release = acquirePlacementRunLock("plan-viewer")!;
    const history = useAnalysisStore.getState().history;
    const env = await tool().execute(ARGS, ctxFor());
    expect(env.ok).toBe(false);
    if (!env.ok) {
      expect(env.error.code).toBe("BUSY");
      expect(env.error.message).toBe("Ya hay un análisis del plan en curso.");
      expect(env.error.message).toBe(PLAN_VIEWER_BUSY_MESSAGE);
      expect(env.error.retryable).toBe(true);
    }
    expect(runnerCalls).toBe(0);
    expect(useAnalysisStore.getState().history).toBe(history);
    expect(placementRunOwner()).toBe("plan-viewer"); // el rechazo no soltó el candado ajeno
    release();
    expect(code(await drive(tool().execute(ARGS, ctxFor())))).toBe("OK");
  });

  it("sugerencia → plan-viewer: «Analizar en el visor» no puede tomarlo y ve a la sugerencia como dueña", async () => {
    await ready();
    const pending = tool().execute(ARGS, ctxFor());
    expect(acquirePlacementRunLock("plan-viewer")).toBeNull();
    expect(placementRunOwner()).toBe("suggestion");
    await drive(pending);
    const release = acquirePlacementRunLock("plan-viewer");
    expect(release).not.toBeNull();
    release!();
  });

  it("plan-viewer ↔ plan-viewer: el segundo no lo toma; al soltar el primero, sí", () => {
    const first = acquirePlacementRunLock("plan-viewer")!;
    expect(acquirePlacementRunLock("plan-viewer")).toBeNull();
    first();
    const second = acquirePlacementRunLock("plan-viewer");
    expect(second).not.toBeNull();
    second!();
  });

  it("isSuggestionRunning y la suscripción significan «el candado está tomado», sea quien sea el dueño", () => {
    let notified = 0;
    const stop = subscribeSuggestionLock(() => { notified++; });
    const release = acquirePlacementRunLock("plan-viewer")!;
    expect(isSuggestionRunning()).toBe(true); // el botón «Calcular sugerencia» se deshabilita también por el plan
    release();
    expect(isSuggestionRunning()).toBe(false);
    expect(notified).toBe(2);
    stop();
  });
});

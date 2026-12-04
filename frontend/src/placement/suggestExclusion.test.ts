/**
 * Paquete C · la sugerencia con exclusión del plan (DESIGN §5.2, R9): `SuggestRadarPositionsOptions.exclusion`.
 * Solo datos sintéticos (terreno generado por la API simulada de `placement.testSupport`).
 *
 * Cubre: la petición lleva `excludedNodes` solo con exclusión; la exclusión se lee una vez y se congela;
 * `STALE_REF` si es de otro terreno o de otro tamaño; `SUPERSEDED` si el plan o el terreno cambian (una
 * prueba por cada vía: durante el cálculo grueso, durante las verificaciones, al perder la vista, al
 * cambiar de terreno); y que las posiciones sugeridas respetan la máscara.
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
import { useTerrainStore } from "../store/terrainStore";
import { aoiMaskFingerprint } from "../utils/aoi/aoiMask";
import type { PlanExclusion } from "../utils/planCalc";
import { loadRadarWasm } from "../wasm/loader";
import { runOptimizerJob, type OptimizerJobRequest, type OptimizerWasm } from "../workers/optimizerWorker";
import { candidateSignature } from "./candidateSignature";
import { currentTerrainKey, historyFor } from "./appState";
import { PlacementRefMap } from "./refs";
import type { ToolEnvelope } from "./toolEnvelope";
import {
  createSuggestRadarPositions,
  isSuggestionRunning,
  setOptimizerRunnerForTests,
  type OptimizerRunner,
} from "./suggestPositions";
import { ctxFor, drive, installFakeApi, loadProfiles, loadTerrain, resetStores } from "./placement.testSupport";

const STALE_MESSAGE = "La exclusión del plan pertenece a otro terreno; vuelve a ver el período.";
const ALL_GONE = "Todas las posiciones candidatas se minan o quedan sin datos en los períodos siguientes.";
const ARGS = { k: 2, candidate_set: "regular_grid", min_separation_m: 5, height_above_ground_m: 2, time_budget_s: 90, objective: "USEFUL_INCIDENCE", keep_analysis_refs: [] };

let wasm: OptimizerWasm;
let requests: OptimizerJobRequest[] = [];
let runnerCalls = 0;
const realRunner: OptimizerRunner = async (request, { signal }) => {
  runnerCalls++;
  requests.push(request);
  if (signal.aborted) return { status: "cancelled" };
  return { status: "result", result: runOptimizerJob(request, { wasm, now: () => 0 }) };
};

beforeEach(async () => {
  wasm = (await loadRadarWasm()) as unknown as OptimizerWasm;
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  useAoiStore.getState().clear();
  installFakeApi();
  runnerCalls = 0;
  requests = [];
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

const grid = () => {
  const { metadata } = useTerrainStore.getState();
  return { rows: metadata!.grid_rows, cols: metadata!.grid_cols, minX: metadata!.bounds.min_x, minY: metadata!.bounds.min_y, res: metadata!.resolution };
};
const activeKey = () => ({ ...useTerrainStore.getState().terrainKey! });

function exclusionOf(mask: Uint8Array, over: Partial<PlanExclusion> = {}): PlanExclusion {
  let count = 0;
  for (const v of mask) count += v;
  return { mask, terrainKey: activeKey(), hash: aoiMaskFingerprint(mask), count, ...over };
}
/** Excluye las columnas c < cut (la mitad oeste del terreno). */
function westMask(cut: number): Uint8Array {
  const { rows, cols } = grid();
  const mask = new Uint8Array(rows * cols);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols && c < cut; c++) mask[r * cols + c] = 1;
  return mask;
}

function makeTool(exclusion?: () => PlanExclusion | null) {
  const refs = new PlacementRefMap({
    currentKey: currentTerrainKey,
    candidateSignature,
    isLiveAnalysis: (key, analysisId) => historyFor(key).some((entry) => entry.snapshot?.analysisId === analysisId),
  });
  return createSuggestRadarPositions(refs, candidateSignature, exclusion ? { exclusion } : {});
}
const run = (tool: ReturnType<typeof makeTool>, args: Record<string, unknown> = ARGS, signal?: AbortSignal): Promise<ToolEnvelope> =>
  drive(tool.execute(args, ctxFor(signal)));
const code = (env: ToolEnvelope): string => (env.ok ? "OK" : env.error.code);
const message = (env: ToolEnvelope): string => (env.ok ? "" : env.error.message);
const columnsOfHistory = (): number[] => {
  const { minX, res } = grid();
  return useAnalysisStore.getState().history.map((e) => Math.round((e.position.x - minX) / res));
};

describe("la petición lleva excludedNodes solo si hay exclusión", () => {
  it("con exclusión: la máscara viaja al optimizador, igual en contenido", async () => {
    await ready();
    const mask = westMask(10);
    const env = await run(makeTool(() => exclusionOf(mask)));
    expect(code(env)).toBe("OK");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.excludedNodes).toBeInstanceOf(Uint8Array);
    expect(Array.from(requests[0]!.excludedNodes!)).toEqual(Array.from(mask));
  });

  it("sin la opción, o con una exclusión que devuelve null: la petición no trae el campo y la salida es idéntica", async () => {
    await ready();
    const plain = await run(makeTool());
    const plainData = JSON.stringify(plain.ok ? plain.data : null);
    expect("excludedNodes" in requests[0]!).toBe(false);
    resetStores();
    installFakeApi();
    requests = [];
    await ready();
    const withNull = await run(makeTool(() => null));
    expect("excludedNodes" in requests[0]!).toBe(false);
    expect(JSON.stringify(withNull.ok ? withNull.data : null)).toBe(plainData);
    expect(plain.ok).toBe(true);
  });

  it("la máscara se lee una vez al empezar y se congela: una lectura posterior con el mismo hash no cambia la petición ni anula la corrida", async () => {
    await ready();
    const first = westMask(8);
    const later = westMask(8);
    later[later.length - 1] = 1; // contenido distinto, mismo hash declarado
    const hash = aoiMaskFingerprint(first);
    let reads = 0;
    const env = await run(makeTool(() => {
      reads++;
      return exclusionOf(reads === 1 ? first : later, { hash });
    }));
    expect(code(env)).toBe("OK");
    expect(reads).toBeGreaterThan(1); // la firma viva vuelve a consultarla
    expect(requests[0]!.excludedNodes![requests[0]!.excludedNodes!.length - 1]).toBe(0);
    expect(Array.from(requests[0]!.excludedNodes!)).toEqual(Array.from(first));
  });
});

describe("STALE_REF: la exclusión no es de este terreno", () => {
  it.each([
    ["otro epoch", () => ({ ...activeKey(), epoch: activeKey().epoch + 1 }), null],
    ["otro terreno", () => ({ terrain_id: "plan-otro-terreno", epoch: activeKey().epoch }), null],
    ["otro tamaño de grilla", () => activeKey(), () => new Uint8Array(7)],
  ])("%s", async (_label, keyOf, maskOf) => {
    await ready();
    const mask = maskOf ? maskOf() : westMask(8);
    const env = await run(makeTool(() => exclusionOf(mask, { terrainKey: keyOf() })));
    expect(code(env)).toBe("STALE_REF");
    expect(message(env)).toBe(STALE_MESSAGE);
    expect(runnerCalls).toBe(0);
    expect(useAnalysisStore.getState().history).toHaveLength(0);
    expect(isSuggestionRunning()).toBe(false);
  });
});

describe("SUPERSEDED (R9): el plan o el terreno cambian durante la sugerencia", () => {
  it("vía 1 · el plan cambia durante el cálculo grueso (otro hash)", async () => {
    await ready();
    const a = westMask(8);
    const b = westMask(9);
    let current = a;
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        const out = await realRunner(request, options);
        current = b; // el usuario edita el plan mientras el Worker trabajaba
        return out;
      },
    });
    const env = await run(makeTool(() => exclusionOf(current)));
    expect(code(env)).toBe("SUPERSEDED");
    expect(useAnalysisStore.getState().history).toHaveLength(0);
    expect(isSuggestionRunning()).toBe(false);
  });

  it("vía 2 · el período deja de estar a la vista (la exclusión pasa a null)", async () => {
    await ready();
    let viewed = true;
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        const out = await realRunner(request, options);
        viewed = false;
        return out;
      },
    });
    const env = await run(makeTool(() => (viewed ? exclusionOf(westMask(8)) : null)));
    expect(code(env)).toBe("SUPERSEDED");
    expect(useAnalysisStore.getState().history).toHaveLength(0);
  });

  it("vía 3 · cambia el terreno activo durante el cálculo", async () => {
    await ready();
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        const out = await realRunner(request, options);
        await useTerrainStore.getState().generateSynthetic({ size_x: 30, size_y: 20, depth: 5, resolution: 1 });
        return out;
      },
    });
    const env = await run(makeTool(() => exclusionOf(westMask(8))));
    expect(code(env)).toBe("SUPERSEDED");
    expect(useAnalysisStore.getState().history).toHaveLength(0);
  });

  it("vía 4 · la clave del terreno de la exclusión cambia con el mismo hash", async () => {
    await ready();
    const mask = westMask(8);
    let key = activeKey();
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request, options) => {
        const out = await realRunner(request, options);
        key = { ...key, terrain_id: "plan-otro-terreno" };
        return out;
      },
    });
    const env = await run(makeTool(() => exclusionOf(mask, { terrainKey: key })));
    expect(code(env)).toBe("SUPERSEDED");
    expect(useAnalysisStore.getState().history).toHaveLength(0);
  });

  it("vía 5 · el plan cambia entre dos verificaciones: la segunda no corre y lo que ya entró se informa", async () => {
    await ready();
    const a = westMask(8);
    const b = westMask(9);
    const env = await run(makeTool(() => exclusionOf(useAnalysisStore.getState().history.length >= 1 ? b : a)));
    expect(code(env)).toBe("SUPERSEDED");
    expect(useAnalysisStore.getState().history).toHaveLength(1); // solo la primera verificación entró
    expect(env.ok ? "" : env.error.hint).toMatch(/^left_in_history: \[A\d+\]$/u);
    expect(isSuggestionRunning()).toBe(false);
  });

  it("sin cambios durante la corrida, la misma exclusión da OK con las dos verificaciones", async () => {
    await ready();
    const env = await run(makeTool(() => exclusionOf(westMask(8))));
    expect(code(env)).toBe("OK");
    expect(useAnalysisStore.getState().history).toHaveLength(2);
  });
});

describe("las posiciones sugeridas respetan la máscara", () => {
  it("con la mitad oeste excluida, ninguna posición verificada cae al oeste del corte", async () => {
    await ready();
    const cut = 14;
    expect(code(await run(makeTool(() => exclusionOf(westMask(cut)))))).toBe("OK");
    expect(columnsOfHistory().length).toBe(2);
    for (const col of columnsOfHistory()) expect(col).toBeGreaterThanOrEqual(cut);
  });

  it("la exclusión cambia lo que se propone: excluir el lugar elegido sin ella mueve la sugerencia", async () => {
    await ready();
    expect(code(await run(makeTool(), { ...ARGS, k: 1 }))).toBe("OK");
    const { rows, cols, minX, minY, res } = grid();
    const baseEntry = useAnalysisStore.getState().history[0]!;
    const baseRow = Math.round((baseEntry.position.y - minY) / res);
    const baseCol = Math.round((baseEntry.position.x - minX) / res);
    resetStores();
    installFakeApi();
    requests = [];
    await ready();
    const mask = new Uint8Array(rows * cols);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) mask[r * cols + c] = Math.hypot(r - baseRow, c - baseCol) <= 6 ? 1 : 0;
    expect(code(await run(makeTool(() => exclusionOf(mask)), { ...ARGS, k: 1 }))).toBe("OK");
    const moved = useAnalysisStore.getState().history[0]!;
    const row = Math.round((moved.position.y - minY) / res);
    const col = Math.round((moved.position.x - minX) / res);
    expect(mask[row * cols + col]).toBe(0);
    expect(Math.hypot(row - baseRow, col - baseCol)).toBeGreaterThan(6);
  });
});

describe("sin posiciones que se conserven", () => {
  it.each([
    ["grilla regular pedida", ARGS],
    ["bermas y bordes pedidos (el valor por omisión)", { k: 1 }],
  ])("todo excluido → ANALYSIS_FAILED con el texto del contrato, sin LOS ni historial: %s", async (_label, args) => {
    await ready();
    const { rows, cols } = grid();
    const env = await run(makeTool(() => exclusionOf(new Uint8Array(rows * cols).fill(1))), args as Record<string, unknown>);
    expect(code(env)).toBe("ANALYSIS_FAILED");
    expect(message(env)).toBe(ALL_GONE);
    expect(useAnalysisStore.getState().history).toHaveLength(0);
    expect(isSuggestionRunning()).toBe(false);
  });
});

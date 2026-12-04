/**
 * F3 · A-04 (ARBITRAJE-R-CV-A): la máscara de exclusión que recibe el ejecutor es una copia (DESIGN §5.2, máscara congelada).
 * Sin tocar `suggestPositions.ts`. El test de `suggestExclusion.test.ts` sustituye el arreglo, pero no modifica el mismo arreglo
 * original, así que no distinguía la copia del alias (mutación `noMaskCopy`). Datos sintéticos de `placement.testSupport`.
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
  setOptimizerRunnerForTests,
  type OptimizerRunner,
} from "./suggestPositions";
import { ctxFor, drive, installFakeApi, loadProfiles, loadTerrain, resetStores } from "./placement.testSupport";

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

describe("A-04 · la máscara entregada al ejecutor no comparte memoria con la fuente", () => {
  it("cambiar el mismo arreglo dentro del ejecutor no altera lo que el ejecutor recibió", async () => {
    await ready();
    const source = westMask(8);
    const last = source.length - 1;
    expect(source[last]).toBe(0);
    let observedBefore = -1;
    let observedAfter = -1;
    let received: Uint8Array | undefined;
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request) => {
        received = request.excludedNodes as Uint8Array;
        observedBefore = received[last]!;
        source[last] = 1;
        observedAfter = received[last]!;
        return { status: "cancelled" };
      },
    });
    await run(makeTool(() => exclusionOf(source)));
    expect(received).toBeDefined();
    expect(received).not.toBe(source);
    expect(received!.buffer).not.toBe(source.buffer);
    expect(observedBefore).toBe(0);
    expect(observedAfter).toBe(0);
    expect(source[last]).toBe(1);
  });

  it("y a la inversa: cambiar lo recibido tampoco toca la máscara de la fuente", async () => {
    await ready();
    const source = westMask(8);
    const last = source.length - 1;
    setOptimizerRunnerForTests({
      available: () => true,
      runner: async (request) => { (request.excludedNodes as Uint8Array)[last] = 1; return { status: "cancelled" }; },
    });
    await run(makeTool(() => exclusionOf(source)));
    expect(source[last]).toBe(0);
  });
});

/**
 * Store: el haz (`beam`) se congela al lanzar el análisis y viaja en el LOS individual, el merge y la red desplegada.
 *
 * Usa el catálogo real y el `runLOSAnalysis` real con un `Worker` que solo captura su entrada; los trabajos se
 * resuelven con un `getLOSJob` simulado. Todo test que publica empieza con `clearHistory()`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/api")>();
  return {
    ...actual,
    runLOSAnalysis: vi.fn(actual.runLOSAnalysis),
    buildEffectiveRadar: vi.fn(actual.buildEffectiveRadar),
    getLOSJob: vi.fn(),
  };
});

import { useAnalysisStore } from "./analysisStore";
import type { DeployedRadar } from "./analysisStore";
import * as api from "../services/api";
import { CUSTOM_RADARS_STORAGE_KEY } from "../services/customRadars";
import { clearLocalTerrainCache, saveLocalTerrain } from "../services/localDataStore";
import type {
  AnalysisRadarBeam,
  AnalysisRadarOverrides,
  AnalysisRadarSnapshot,
  LOSResponse,
  RadarBand,
  RadarConfig,
} from "../types/api";

class CapturingWorker {
  static instances: CapturingWorker[] = [];
  postedMessages: Array<{ radar_config: Record<string, unknown> }> = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor() {
    CapturingWorker.instances.push(this);
  }
  postMessage(message: { radar_config: Record<string, unknown> }): void {
    this.postedMessages.push(message);
  }
  terminate(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
  dispatchEvent(): boolean {
    return true;
  }
}

const TERRAIN_ID = "t-beam";
const SSR = "groundprobe-ssr-fx";
const IBIS = "ibis-arcsar360";
const MSR = "reutech-msr";
const PS2000 = "chcnav-ps-2000";
const POSITION = { x: 1, y: 1, z: 5 };

const los: LOSResponse = {
  shadow_grid: [[false]],
  cell_states: new Uint8Array([5]),
  grid_rows: 1,
  grid_cols: 1,
  resolution: 1,
  coverage_polygon: [],
  coverage_pct: 100,
  completeness_pct: 100,
  visible_area_m2: 1,
  shadow_zones: [],
};

const st = () => useAnalysisStore.getState();

function installTerrain(): void {
  clearLocalTerrainCache();
  const grid = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const bounds = { min_x: 0, min_y: 0, min_z: 0, max_x: 2, max_y: 2, max_z: 0 };
  const metadata = { terrain_id: TERRAIN_ID, bounds, resolution: 1, grid_rows: 3, grid_cols: 3 };
  saveLocalTerrain({ metadata, grid });
}

function resetStore(): void {
  useAnalysisStore.setState({
    radars: api.getBuiltinRadars(),
    selectedRadarId: SSR,
    radarPosition: { ...POSITION },
    rangeMinOverride: null,
    rangeMaxOverride: null,
    elMinOverride: null,
    elMaxOverride: null,
    azCenterOverride: null,
    azWidthOverride: null,
    scanTimeOverride: null,
    terrainKey: null,
    terrainTransitioning: false,
    deployedRadars: [],
    unifiedLos: null,
    activeSnapshot: null,
    losResult: null,
    loading: false,
    multiLoading: false,
    error: null,
  });
  st().clearHistory();
}

beforeAll(() => {
  vi.stubGlobal("Worker", CapturingWorker);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
  CapturingWorker.instances = [];
  vi.mocked(api.buildEffectiveRadar).mockReset();
  vi.mocked(api.runLOSAnalysis).mockReset();
  installTerrain();
  vi.mocked(api.getLOSJob).mockImplementation(async (jobId) => ({
    job_id: jobId,
    status: "COMPLETED",
    created_at: "now",
    result: los,
  }));
  resetStore();
});

afterEach(() => {
  st().clearHistory();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
});

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1500);
}

async function launchSingle(): Promise<void> {
  await st().runAnalysis(TERRAIN_ID);
  await settle();
}

async function publish(modelId: string, overrides: Partial<AnalysisRadarOverrides> = {}): Promise<void> {
  st().selectRadar(modelId);
  st().setRadarPosition({ ...POSITION });
  st().setOverrides(overrides);
  await launchSingle();
}

/** Lo que recibió el Worker LOS en su `n`-ésima construcción. */
function workerConfig(index: number): Record<string, unknown> {
  return CapturingWorker.instances[index]!.postedMessages[0]!.radar_config;
}

function expectedBeam(config: Record<string, unknown>, band: RadarBand | null): AnalysisRadarBeam {
  const range = config.azimuth_range_deg as [number, number] | null;
  const sector = config.scan_pattern !== "SAR360" && range ? [range[0], range[1]] : null;
  return {
    band,
    azimuthRangeDeg: sector as [number, number] | null,
    elevationMinDeg: config.elevation_min_deg as number,
    elevationMaxDeg: config.elevation_max_deg as number,
  };
}

function expectFrozenBeam(beam: AnalysisRadarBeam | undefined): void {
  expect(beam).toBeDefined();
  expect(Object.isFrozen(beam)).toBe(true);
  const sector = beam!.azimuthRangeDeg;
  if (sector !== null) expect(Object.isFrozen(sector)).toBe(true);
}

function frozenBeamOf(radar: AnalysisRadarSnapshot): AnalysisRadarBeam {
  const beam = radar.beam;
  if (!beam) throw new Error("beam ausente");
  return beam;
}

const customInput = {
  name: "Radar Oeste",
  manufacturer: "Acme",
  minRangeM: 10,
  maxRangeM: 1500,
  elMinDeg: -40,
  elMaxDeg: 35,
  pattern: "RAR" as const,
  apertureDeg: 80,
};

describe("LOS individual: beam congelado al lanzar", () => {
  const cases: ReadonlyArray<readonly [string, string, RadarBand, Partial<AnalysisRadarOverrides>]> = [
    ["SSR-FX de fábrica", SSR, "X", {}],
    ["SSR-FX con azCenter", SSR, "X", { azCenter: 45 }],
    ["SSR-FX con azWidth", SSR, "X", { azWidth: 90 }],
    ["MSR con azimut y elevación", MSR, "X", { azCenter: 170, azWidth: 60, elMin: -10, elMax: 15 }],
    ["IBIS de fábrica", IBIS, "Ku", {}],
    ["IBIS con azWidth", IBIS, "Ku", { azWidth: 120 }],
    ["IBIS con azCenter sin azWidth", IBIS, "Ku", { azCenter: 10 }],
    ["PS-2000 con apertura 360", PS2000, "Ku", { azCenter: 10, azWidth: 360 }],
    ["PS-2000 con elevación", PS2000, "Ku", { elMin: -5, elMax: 5, rangeMin: 80, rangeMax: 900 }],
  ];
  for (const [label, modelId, band, overrides] of cases) {
    it(`${label}: sector y límites son los del Worker`, async () => {
      await publish(modelId, overrides);
      const entry = st().history[0]!;
      const radar = entry.snapshot!.radars[0]!;
      expect(radar.beam).toEqual(expectedBeam(workerConfig(0), band));
      expectFrozenBeam(radar.beam);
      expect(st().activeSnapshot).toBe(entry.snapshot);
      expect(Object.keys(workerConfig(0))).not.toContain("band");
    });
  }

  it("un perfil personalizado con banda la congela", async () => {
    const added = st().addCustomRadar({ ...customInput, band: "Ku" });
    expect(added.ok).toBe(true);
    st().setRadarPosition({ ...POSITION });
    await launchSingle();
    const beam = frozenBeamOf(st().history[0]!.snapshot!.radars[0]!);
    expect(beam).toEqual({ band: "Ku", azimuthRangeDeg: [-40, 40], elevationMinDeg: -40, elevationMaxDeg: 35 });
    expect(beam).toEqual(expectedBeam(workerConfig(0), "Ku"));
  });

  it("un perfil personalizado sin banda da band null", async () => {
    st().addCustomRadar(customInput);
    st().setRadarPosition({ ...POSITION });
    await launchSingle();
    expect(frozenBeamOf(st().history[0]!.snapshot!.radars[0]!).band).toBeNull();
  });

  it("con state.radars vacío resuelve el perfil por el catálogo, como scan", async () => {
    useAnalysisStore.setState({ radars: [] });
    await launchSingle();
    expect(frozenBeamOf(st().history[0]!.snapshot!.radars[0]!)).toEqual(expectedBeam(workerConfig(0), "X"));
  });

  it("el beam de la entrada y el de activeSnapshot son el mismo objeto congelado", async () => {
    await publish(IBIS, { azWidth: 100 });
    expect(st().activeSnapshot!.radars[0]!.beam).toBe(st().history[0]!.snapshot!.radars[0]!.beam);
  });
});

describe("el beam no se rellena con el perfil vivo", () => {
  it("cambiar el perfil en state.radars justo después de lanzar no cambia el beam", async () => {
    const pending = st().runAnalysis(TERRAIN_ID);
    const changed: Partial<RadarConfig> = {
      band: "otra",
      elevation_min_deg: -1,
      elevation_max_deg: 1,
      azimuth_range_deg: [0, 10],
    };
    const live = st().radars.map((radar) => (radar.model_id === SSR ? { ...radar, ...changed } : radar));
    useAnalysisStore.setState({ radars: live });
    await pending;
    await settle();
    expect(frozenBeamOf(st().history[0]!.snapshot!.radars[0]!)).toEqual(expectedBeam(workerConfig(0), "X"));
  });

  it("cambiar o borrar el perfil durante el cálculo no cambia el beam", async () => {
    st().addCustomRadar({ ...customInput, band: "X" });
    st().setRadarPosition({ ...POSITION });
    await st().runAnalysis(TERRAIN_ID);
    const modelId = st().selectedRadarId!;
    localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
    st().refreshCustomRadars();
    expect(st().radars.some((radar) => radar.model_id === modelId)).toBe(false);
    await settle();
    expect(st().history).toHaveLength(1);
    const beam = frozenBeamOf(st().history[0]!.snapshot!.radars[0]!);
    expect(beam).toEqual({ band: "X", azimuthRangeDeg: [-40, 40], elevationMinDeg: -40, elevationMaxDeg: 35 });
  });

  it("borrar el perfil después de publicar deja el beam de la entrada intacto", async () => {
    st().addCustomRadar({ ...customInput, band: "Ku" });
    st().setRadarPosition({ ...POSITION });
    await launchSingle();
    const modelId = st().history[0]!.snapshot!.radars[0]!.radarModelId;
    const before = JSON.stringify(st().history[0]!.snapshot!.radars[0]!.beam);
    expect(st().removeCustomRadar(modelId)).toEqual({ ok: true, modelId });
    expect(st().radars.some((radar) => radar.model_id === modelId)).toBe(false);
    expect(JSON.stringify(st().history[0]!.snapshot!.radars[0]!.beam)).toBe(before);
    expect(st().history[0]!.snapshot!.radars[0]!.beam!.band).toBe("Ku");
  });

  it("restaurar una entrada no recalcula su beam", async () => {
    await publish(MSR, { azWidth: 70 });
    const beam = st().history[0]!.snapshot!.radars[0]!.beam;
    useAnalysisStore.setState({ radars: st().radars.map((radar) => ({ ...radar, band: "otra" as RadarBand })) });
    st().restoreHistoryEntry(0);
    expect(st().activeSnapshot!.radars[0]!.beam).toBe(beam);
  });

  it("una entrada legada sin beam sigue sin beam al unirla con otra, aunque el perfil exista vivo", async () => {
    await publish(SSR, { azWidth: 60 });
    const first = st().history[0]!;
    const legacyRadar = { ...first.snapshot!.radars[0]! } as Record<string, unknown>;
    delete legacyRadar.beam;
    const legacySnapshot = { ...first.snapshot!, radars: [legacyRadar as unknown as AnalysisRadarSnapshot] };
    useAnalysisStore.setState({ history: [{ ...first, snapshot: legacySnapshot }] });
    await publish(IBIS, {});
    const ids = st().history.map((entry) => entry.snapshot!.analysisId!);
    expect(st().setHistorySelection(ids)).toBe(true);
    const merged = st().activeSnapshot!.radars;
    expect(merged).toHaveLength(2);
    const bySsr = merged.find((radar) => radar.radarModelId === SSR)!;
    const byIbis = merged.find((radar) => radar.radarModelId === IBIS)!;
    expect(Object.keys(bySsr)).not.toContain("beam");
    expect(byIbis.beam).toEqual(expectedBeam(workerConfig(1), "Ku"));
  });
});

describe("merge", () => {
  it("copia el beam de cada radar, congelado, sin recalcular", async () => {
    await publish(SSR, { azCenter: 30, azWidth: 80 });
    await publish(IBIS, { elMin: -20, elMax: 20 });
    await publish(MSR, { azWidth: 100 });
    const history = st().history;
    expect(history).toHaveLength(3);
    const ids = history.map((entry) => entry.snapshot!.analysisId!);
    expect(st().setHistorySelection(ids)).toBe(true);
    const merged = st().activeSnapshot!;
    expect(merged.analysisId).toBeNull();
    expect(merged.radars).toHaveLength(3);
    for (const entry of history) {
      const source = entry.snapshot!.radars[0]!;
      const copy = merged.radars.find((radar) => radar.radarId === source.radarId)!;
      expect(copy.beam).toEqual(source.beam);
      expectFrozenBeam(copy.beam);
    }
    expect(merged.radars.map((radar) => radar.beam!.band).sort()).toEqual(["Ku", "X", "X"]);
  });

  it("congela una copia del beam, sin congelar ni compartir el original", async () => {
    await publish(SSR, { azWidth: 60 });
    await publish(IBIS, { azWidth: 100 });
    const loose = st().history.map((entry) => {
      const radar = entry.snapshot!.radars[0]!;
      const sector = radar.beam!.azimuthRangeDeg;
      const beam: AnalysisRadarBeam = { ...radar.beam!, azimuthRangeDeg: sector ? [sector[0], sector[1]] : null };
      const snapshot = { ...entry.snapshot!, radars: [{ ...radar, beam }] };
      return { entry: { ...entry, snapshot }, beam };
    });
    useAnalysisStore.setState({ history: loose.map((item) => item.entry) });
    const ids = loose.map((item) => item.entry.snapshot.analysisId!);
    expect(st().setHistorySelection(ids)).toBe(true);
    for (const { entry, beam } of loose) {
      const copy = st().activeSnapshot!.radars.find((radar) => radar.radarId === entry.snapshot.radars[0]!.radarId)!;
      expect(copy.beam).toEqual(beam);
      expect(copy.beam).not.toBe(beam);
      expectFrozenBeam(copy.beam);
      expect(Object.isFrozen(beam)).toBe(false);
    }
  });

  it("alternar la selección de dos entradas conserva el beam de ambas", async () => {
    await publish(SSR, {});
    await publish(PS2000, { azWidth: 90 });
    st().toggleHistoryEntrySelection(1);
    const merged = st().activeSnapshot!.radars;
    expect(merged.map((radar) => radar.radarModelId).sort()).toEqual([PS2000, SSR]);
    expect(merged.find((radar) => radar.radarModelId === PS2000)!.beam).toEqual(expectedBeam(workerConfig(1), "Ku"));
    expect(merged.find((radar) => radar.radarModelId === SSR)!.beam).toEqual(expectedBeam(workerConfig(0), "X"));
  });
});

describe("red desplegada", () => {
  function deployed(): DeployedRadar[] {
    return [
      { id: "a", modelId: SSR, position: { x: 0, y: 0, z: 5 }, color: "#f00", azCenter: 20, azWidth: 60, rangeMin: 60 },
      { id: "b", modelId: IBIS, position: { x: 2, y: 2, z: 5 }, color: "#0f0", elMin: -10, elMax: 25 },
      { id: "c", modelId: PS2000, position: { x: 1, y: 2, z: 5 }, color: "#00f", azWidth: 90 },
    ];
  }

  async function runNetwork(radars: DeployedRadar[]): Promise<void> {
    useAnalysisStore.setState({ deployedRadars: radars });
    const pending = st().runMultiAnalysis(TERRAIN_ID);
    await vi.advanceTimersByTimeAsync(2500);
    await pending;
  }

  it("congela el beam de cada radar con sus propios ajustes", async () => {
    await runNetwork(deployed());
    const snapshot = st().activeSnapshot!;
    expect(snapshot.radars.map((radar) => radar.radarId)).toEqual(["a", "b", "c"]);
    const bands: RadarBand[] = ["X", "Ku", "Ku"];
    snapshot.radars.forEach((radar, index) => {
      expect(radar.beam).toEqual(expectedBeam(workerConfig(index), bands[index]!));
      expectFrozenBeam(radar.beam);
      expect(Object.keys(workerConfig(index))).not.toContain("band");
    });
    expect(snapshot.radars[0]!.beam!.azimuthRangeDeg).toEqual([-10, 50]);
    expect(snapshot.radars[2]!.beam!.azimuthRangeDeg).toEqual([-45, 45]);
  });

  it("un perfil personalizado desplegado congela su banda", async () => {
    st().addCustomRadar({ ...customInput, band: "otra" });
    const modelId = st().selectedRadarId!;
    await runNetwork([{ id: "a", modelId, position: { x: 0, y: 0, z: 5 }, color: "#f00" }]);
    expect(frozenBeamOf(st().activeSnapshot!.radars[0]!).band).toBe("otra");
  });

  it("un cambio de perfil durante el cálculo no cambia el beam de la red", async () => {
    useAnalysisStore.setState({ deployedRadars: deployed() });
    const pending = st().runMultiAnalysis(TERRAIN_ID);
    useAnalysisStore.setState({
      radars: st().radars.map((radar) => ({ ...radar, band: "otra" as RadarBand, elevation_max_deg: 1 })),
    });
    await vi.advanceTimersByTimeAsync(2500);
    await pending;
    const radars = st().activeSnapshot!.radars;
    expect(radars.map((radar) => radar.beam!.band)).toEqual(["X", "Ku", "Ku"]);
    expect(radars[1]!.beam!.elevationMaxDeg).toBe(25);
  });
});

describe("beam ausente sin romper la publicación", () => {
  it("si buildEffectiveRadar lanza, el LOS individual se publica sin beam", async () => {
    vi.mocked(api.buildEffectiveRadar).mockImplementation(() => {
      throw new Error("falla simulada");
    });
    await launchSingle();
    expect(st().history).toHaveLength(1);
    expect(st().error).toBeNull();
    expect(Object.keys(st().history[0]!.snapshot!.radars[0]!)).not.toContain("beam");
  });

  it("si buildEffectiveRadar lanza, la red se publica sin beam", async () => {
    vi.mocked(api.buildEffectiveRadar).mockImplementation(() => {
      throw new Error("falla simulada");
    });
    useAnalysisStore.setState({
      deployedRadars: [{ id: "a", modelId: SSR, position: { x: 0, y: 0, z: 5 }, color: "#f00" }],
    });
    const pending = st().runMultiAnalysis(TERRAIN_ID);
    await vi.advanceTimersByTimeAsync(2500);
    await pending;
    expect(st().activeSnapshot).not.toBeNull();
    expect(Object.keys(st().activeSnapshot!.radars[0]!)).not.toContain("beam");
  });

  it("un perfil con elevación no finita se publica sin beam (el límite no es válido)", async () => {
    const ssr = api.getBuiltinRadars().find((radar) => radar.model_id === SSR)!;
    const broken: RadarConfig = { ...ssr, elevation_min_deg: Number.NaN };
    useAnalysisStore.setState({ radars: [broken] });
    await launchSingle();
    expect(st().history).toHaveLength(1);
    expect(Object.keys(st().history[0]!.snapshot!.radars[0]!)).not.toContain("beam");
  });

  it("sin el export buildEffectiveRadar en services/api no hay beam y se publica", async () => {
    vi.resetModules();
    const profile = api.getBuiltinRadars().find((radar) => radar.model_id === SSR)!;
    vi.doMock("../services/api", () => ({
      runLOSAnalysis: vi.fn(async () => ({ job_id: "job-1", status: "PENDING" })),
      getLOSJob: vi.fn(async (jobId: string) => ({
        job_id: jobId, status: "COMPLETED", created_at: "now", result: los,
      })),
      cancelLOSAnalysis: vi.fn(),
      releaseLOSJob: vi.fn(),
      listRadars: vi.fn(),
      getRadarCatalog: vi.fn(() => [profile]),
      getBuiltinRadars: vi.fn(() => [profile]),
    }));
    const fresh = await import("./analysisStore");
    const store = fresh.useAnalysisStore;
    store.getState().clearHistory();
    store.setState({ radars: [profile], selectedRadarId: SSR, radarPosition: { ...POSITION }, terrainKey: null });
    await store.getState().runAnalysis(TERRAIN_ID);
    await vi.advanceTimersByTimeAsync(1500);
    expect(store.getState().history).toHaveLength(1);
    expect(Object.keys(store.getState().history[0]!.snapshot!.radars[0]!)).not.toContain("beam");
    vi.doUnmock("../services/api");
  });
});

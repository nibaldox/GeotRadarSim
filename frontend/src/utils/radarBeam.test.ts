/**
 * `freezeRadarBeam` frente a `runLOSAnalysis`: el sector y los límites congelados son los que recibe el Worker LOS.
 *
 * El Worker se simula con un `Worker` global que solo guarda lo que recibe (como `api.test.ts`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisRadarBeam, LOSRequest, RadarConfig } from "../types/api";
import {
  buildEffectiveRadar,
  cancelLOSAnalysis,
  generateSynthetic,
  getBuiltinRadars,
  releaseTerrain,
  runLOSAnalysis,
} from "../services/api";
import { copyRadarBeam, freezeRadarBeam, isValidRadarBand } from "./radarBeam";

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

type Overrides = Pick<
  LOSRequest,
  "range_min_m" | "range_max_m" | "el_min_deg" | "el_max_deg" | "az_center_deg" | "az_width_deg"
>;

let terrainId = "";

beforeAll(async () => {
  vi.stubGlobal("Worker", CapturingWorker);
  const terrain = await generateSynthetic({ size_x: 20, size_y: 20, depth: 1, resolution: 1 });
  terrainId = terrain.terrain_id;
});

beforeEach(() => {
  CapturingWorker.instances = [];
});

afterAll(() => {
  releaseTerrain(terrainId);
  vi.unstubAllGlobals();
});

async function workerRadarConfig(modelId: string, overrides: Overrides): Promise<Record<string, unknown>> {
  const job = await runLOSAnalysis({
    terrain_id: terrainId,
    radar_position: { x: 10, y: 10, z: 5 },
    radar_model_id: modelId,
    ...overrides,
  });
  const worker = CapturingWorker.instances[CapturingWorker.instances.length - 1]!;
  const config = worker.postedMessages[0]!.radar_config;
  cancelLOSAnalysis(job.job_id);
  return config;
}

/** Lo que el Worker LOS hace con la configuración: `scan_pattern !== "SAR360" && !!azimuth_range_deg`. */
function sectorSeenByWorker(config: Record<string, unknown>): [number, number] | null {
  const range = config.azimuth_range_deg as [number, number] | null;
  return config.scan_pattern !== "SAR360" && range ? [range[0], range[1]] : null;
}

function profileOf(modelId: string): RadarConfig {
  const profile = getBuiltinRadars().find((radar) => radar.model_id === modelId);
  if (!profile) throw new Error(`perfil ausente: ${modelId}`);
  return profile;
}

const CATALOG_BANDS: ReadonlyArray<readonly [string, "X" | "Ku"]> = [
  ["groundprobe-ssr-fx", "X"],
  ["reutech-msr", "X"],
  ["ibis-arcsar360", "Ku"],
  ["chcnav-ps-2000", "Ku"],
];

const AZIMUTH_CASES: ReadonlyArray<readonly [string, Overrides]> = [
  ["sin ajuste de azimut", {}],
  ["solo azCenter", { az_center_deg: 45 }],
  ["solo azWidth (centro 0)", { az_width_deg: 90 }],
  ["azCenter y azWidth", { az_center_deg: 30, az_width_deg: 60 }],
  ["sector que cruza +180", { az_center_deg: 170, az_width_deg: 60 }],
  ["sector que cruza -180", { az_center_deg: -170, az_width_deg: 100 }],
  ["centro fuera de (-180, 180]", { az_center_deg: 725, az_width_deg: 40 }],
  ["apertura exactamente 360", { az_width_deg: 360 }],
  ["apertura mayor que 360", { az_center_deg: 30, az_width_deg: 400 }],
  ["azCenter con apertura 360", { az_center_deg: 90, az_width_deg: 360 }],
];

const ELEVATION_CASES: ReadonlyArray<readonly [string, Overrides]> = [
  ["sin ajuste de elevación", {}],
  ["solo mínima", { el_min_deg: -10 }],
  ["solo máxima", { el_max_deg: 20 }],
  ["mínima y máxima", { el_min_deg: -5, el_max_deg: 15 }],
];

describe("freezeRadarBeam contra lo que recibe el Worker LOS", () => {
  for (const [modelId, expectedBand] of CATALOG_BANDS) {
    for (const [azimuthLabel, azimuth] of AZIMUTH_CASES) {
      for (const [elevationLabel, elevation] of ELEVATION_CASES) {
        it(`${modelId}: ${azimuthLabel}; ${elevationLabel}`, async () => {
          const overrides: Overrides = { ...azimuth, ...elevation, range_min_m: 70, range_max_m: 900 };
          const config = await workerRadarConfig(modelId, overrides);
          const profile = profileOf(modelId);
          const beam = freezeRadarBeam(buildEffectiveRadar(profile, overrides), profile.band);
          expect(beam).not.toBeNull();
          expect(beam!.azimuthRangeDeg).toEqual(sectorSeenByWorker(config));
          expect(beam!.elevationMinDeg).toBe(config.elevation_min_deg);
          expect(beam!.elevationMaxDeg).toBe(config.elevation_max_deg);
          expect(beam!.band).toBe(expectedBand);
          expect(Object.keys(config)).not.toContain("band");
        });
      }
    }
  }
});

describe("sectores literales (independientes de la función)", () => {
  const literal: ReadonlyArray<readonly [string, string, Overrides, [number, number] | null]> = [
    ["SSR-FX de fábrica", "groundprobe-ssr-fx", {}, [-75, 75]],
    ["IBIS de fábrica es 360°", "ibis-arcsar360", {}, null],
    ["PS-2000 de fábrica es 360°", "chcnav-ps-2000", {}, null],
    ["azWidth sin azCenter: centro 0", "groundprobe-ssr-fx", { az_width_deg: 90 }, [-45, 45]],
    ["azCenter sin azWidth: usa h_beam_width_deg (150)", "groundprobe-ssr-fx", { az_center_deg: 45 }, [-30, 120]],
    ["azCenter sin azWidth en un SAR360: apertura 360 = sin sector", "ibis-arcsar360", { az_center_deg: 10 }, null],
    ["azWidth sin azCenter en un SAR360", "ibis-arcsar360", { az_width_deg: 120 }, [-60, 60]],
    ["apertura 360 en un RAR: sin sector", "reutech-msr", { az_center_deg: 20, az_width_deg: 360 }, null],
    ["apertura mayor que 360", "reutech-msr", { az_width_deg: 500 }, null],
    ["cruza +180", "reutech-msr", { az_center_deg: 170, az_width_deg: 60 }, [140, -160]],
    ["cruza -180", "reutech-msr", { az_center_deg: -170, az_width_deg: 60 }, [160, -140]],
  ];
  for (const [label, modelId, overrides, expected] of literal) {
    it(label, () => {
      const profile = profileOf(modelId);
      const beam = freezeRadarBeam(buildEffectiveRadar(profile, overrides), profile.band);
      expect(beam!.azimuthRangeDeg).toEqual(expected);
    });
  }

  it("un override de azimut sobre un SAR360 vuelve RAR: el sector se conserva aunque el perfil sea SAR360", () => {
    const profile = profileOf("chcnav-ps-2000");
    const effective = buildEffectiveRadar(profile, { az_center_deg: 0, az_width_deg: 90 });
    expect(effective.scan_pattern).toBe("RAR");
    expect(freezeRadarBeam(effective, profile.band)!.azimuthRangeDeg).toEqual([-45, 45]);
  });
});

describe("el Worker nunca recibe band", () => {
  it("ningún perfil del catálogo la envía, con o sin ajustes", async () => {
    for (const radar of getBuiltinRadars()) {
      expect(radar.band).toBeDefined();
      for (const overrides of [{}, { az_center_deg: 10, az_width_deg: 50 }, { el_min_deg: -1 }]) {
        const config = await workerRadarConfig(radar.model_id, overrides);
        expect("band" in config).toBe(false);
        expect(Object.keys(config)).not.toContain("scan_time_min");
      }
    }
  });
});

describe("buildEffectiveRadar", () => {
  const base: RadarConfig = {
    model_id: "r",
    display_name: "R",
    manufacturer: "M",
    min_range_m: 10,
    max_range_m: 1000,
    h_beam_width_deg: 120,
    v_beam_width_deg: 30,
    elevation_min_deg: -30,
    elevation_max_deg: 30,
    scan_pattern: "RAR",
    azimuth_range_deg: [-60, 60],
    scan_time_min: 4,
    band: "Ku",
  };

  it("quita band y scan_time_min sin mutar el perfil", () => {
    const sector = Object.freeze([-60, 60]) as unknown as [number, number];
    const frozen = Object.freeze({ ...base, azimuth_range_deg: sector });
    const effective = buildEffectiveRadar(frozen, {});
    expect("band" in effective).toBe(false);
    expect("scan_time_min" in effective).toBe(false);
    expect(frozen.band).toBe("Ku");
    expect(frozen.scan_time_min).toBe(4);
  });

  it("aplica rango y elevación, y luego el azimut", () => {
    const effective = buildEffectiveRadar(base, {
      range_min_m: 20, range_max_m: 500, el_min_deg: -5, el_max_deg: 10, az_center_deg: 90, az_width_deg: 40,
    });
    expect(effective).toMatchObject({
      min_range_m: 20, max_range_m: 500, elevation_min_deg: -5, elevation_max_deg: 10, azimuth_range_deg: [70, 110],
    });
  });

  it("valida los límites antes que el azimut (mismo orden y mismos errores)", () => {
    expect(() => buildEffectiveRadar(base, { el_min_deg: 100, az_width_deg: 0 })).toThrow(
      "Los límites de elevación LOS deben ser finitos, estar entre -90 y 90, y estar en orden.",
    );
    expect(() => buildEffectiveRadar(base, { range_min_m: 2000 })).toThrow(
      "Los límites de rango LOS deben ser finitos, no negativos y estar en orden.",
    );
    expect(() => buildEffectiveRadar(base, { az_width_deg: 0 })).toThrow(
      "La apertura del azimut debe ser un número finito mayor que 0.",
    );
    expect(() => buildEffectiveRadar(base, { az_center_deg: Number.NaN })).toThrow(
      "El centro del azimut debe ser un número finito.",
    );
  });
});

describe("isValidRadarBand", () => {
  it("acepta solo X, Ku y otra", () => {
    for (const band of ["X", "Ku", "otra"]) expect(isValidRadarBand(band)).toBe(true);
  });

  it("rechaza cualquier otro valor", () => {
    const rejected: unknown[] = [
      undefined, null, "", "x", "KU", "ku", "Otra", " X", "X ", "__proto__", "toString", 0, 1, true, {}, [],
    ];
    for (const value of rejected) expect(isValidRadarBand(value)).toBe(false);
  });
});

describe("freezeRadarBeam (unidad)", () => {
  const effective: RadarConfig = {
    model_id: "r",
    display_name: "R",
    manufacturer: "M",
    min_range_m: 10,
    max_range_m: 1000,
    h_beam_width_deg: 120,
    v_beam_width_deg: 30,
    elevation_min_deg: -30,
    elevation_max_deg: 30,
    scan_pattern: "RAR",
    azimuth_range_deg: [-60, 60],
  };

  it("congela el objeto y el par del sector, y copia el sector", () => {
    const source: RadarConfig = { ...effective, azimuth_range_deg: [-60, 60] };
    const beam = freezeRadarBeam(source, "X")!;
    expect(beam).toEqual({ band: "X", azimuthRangeDeg: [-60, 60], elevationMinDeg: -30, elevationMaxDeg: 30 });
    expect(Object.isFrozen(beam)).toBe(true);
    expect(Object.isFrozen(beam.azimuthRangeDeg)).toBe(true);
    source.azimuth_range_deg![0] = 0;
    source.elevation_min_deg = 0;
    expect(beam.azimuthRangeDeg).toEqual([-60, 60]);
    expect(beam.elevationMinDeg).toBe(-30);
  });

  it("la banda del perfil original, no la de la configuración efectiva", () => {
    expect(freezeRadarBeam({ ...effective, band: "Ku" }, "X")!.band).toBe("X");
    expect(freezeRadarBeam({ ...effective, band: "Ku" }, undefined)!.band).toBeNull();
  });

  it("una banda no válida da null", () => {
    for (const band of [null, undefined, "", 5, "x", "__proto__", "ku", {}, []]) {
      expect(freezeRadarBeam(effective, band)!.band).toBeNull();
    }
  });

  it("SAR360 ignora el rango, como el Worker; RAR sin rango es 360°", () => {
    expect(freezeRadarBeam({ ...effective, scan_pattern: "SAR360" }, "X")!.azimuthRangeDeg).toBeNull();
    expect(freezeRadarBeam({ ...effective, azimuth_range_deg: null }, "X")!.azimuthRangeDeg).toBeNull();
  });

  it("un límite no finito da null", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(freezeRadarBeam({ ...effective, elevation_min_deg: bad }, "X")).toBeNull();
      expect(freezeRadarBeam({ ...effective, elevation_max_deg: bad }, "X")).toBeNull();
      expect(freezeRadarBeam({ ...effective, azimuth_range_deg: [bad, 10] }, "X")).toBeNull();
      expect(freezeRadarBeam({ ...effective, azimuth_range_deg: [10, bad] }, "X")).toBeNull();
    }
  });

  it("un sector mal formado da null", () => {
    const malformed: unknown[] = [[1], [1, 2, 3], ["1", "2"], "ab", 5];
    for (const range of malformed) {
      const config = { ...effective, azimuth_range_deg: range } as unknown as RadarConfig;
      expect(freezeRadarBeam(config, "X")).toBeNull();
    }
  });

  it("un sector ausente (undefined) es 360°", () => {
    const config = { ...effective, azimuth_range_deg: undefined } as unknown as RadarConfig;
    expect(freezeRadarBeam(config, "X")!.azimuthRangeDeg).toBeNull();
  });

  it("copyRadarBeam devuelve una copia congelada e independiente", () => {
    const original: AnalysisRadarBeam = {
      band: "otra", azimuthRangeDeg: [1, 2], elevationMinDeg: -1, elevationMaxDeg: 1,
    };
    const copy = copyRadarBeam(original);
    expect(copy).toEqual(original);
    expect(copy).not.toBe(original);
    expect(copy.azimuthRangeDeg).not.toBe(original.azimuthRangeDeg);
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(copy.azimuthRangeDeg)).toBe(true);
    expect(copyRadarBeam({ ...original, azimuthRangeDeg: null }).azimuthRangeDeg).toBeNull();
  });
});

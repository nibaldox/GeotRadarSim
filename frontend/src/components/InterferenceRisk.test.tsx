/**
 * Riesgo de interferencia en pantalla (B1): hook `useInterferenceRisk`, fila de «Resultados», ítem de la barra de
 * cifras, campo «Banda» del perfil personalizado, línea del historial, línea de la sensibilidad 3D y líneas del
 * visor. Una sola fuente (`useGlobalQuality`): las superficies muestran el mismo nivel para el mismo estado.
 *
 * El visor se prueba con su propio mock de `@react-three/drei` (con `Line`): el de `TerrainViewer.test.tsx` no
 * lo tiene y no se toca.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import * as THREE from "three";
import { AnalysisHistory } from "./AnalysisHistory";
import { InterferenceLines, INTERFERENCE_LINE_COLOR, LINE_STYLES, interferenceDrawables } from "./InterferenceLines";
import { TerrainViewer, radarMarkerRadii } from "./TerrainViewer";
import { VectorSynthesisPanel } from "./VectorSynthesisPanel";
import { KpiBar } from "./KpiBar";
import { QualityDashboard } from "./QualityDashboard";
import { RadarControls } from "./RadarControls";
import { resetGlobalQualityCacheForTests, useGlobalQuality, useInterferenceRisk } from "../hooks/useGlobalQuality";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useAoiStore } from "../store/aoiStore";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import { ANALYSIS_COLORS } from "../utils/analysisIdentity";
import { assessInterference, resetInterferenceCacheForTests } from "../utils/interference";
import { getRadarCatalog } from "../services/api";
import { CUSTOM_RADARS_STORAGE_KEY } from "../services/customRadars";
import { LOSCellState } from "../types/api";
import type { AnalysisSnapshot, LOSResponse, RadarBand } from "../types/api";

vi.mock("../utils/interference", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/interference")>();
  return { ...actual, assessInterference: vi.fn(actual.assessInterference) };
});

vi.mock("./ShadowOverlay", () => ({ ShadowOverlay: () => null }));

const viewer = vi.hoisted(() => ({
  frameCallbacks: [] as Array<(state: unknown) => void>,
  materials: new Map<string, { dashSize: number; gapSize: number }>(),
}));

vi.mock("@react-three/fiber", async () => {
  const React = await import("react");
  return {
    Canvas: ({ children }: { children: import("react").ReactNode }) => React.createElement(
      "div",
      { "data-testid": "webgl-canvas" },
      React.createElement("div", { "data-testid": "terrain-scene" }, children),
    ),
    useThree: () => ({
      camera: {
        position: { set: () => undefined },
        up: { set: () => undefined },
        lookAt: () => undefined,
        updateProjectionMatrix: () => undefined,
      },
    }),
    useFrame: (callback: (state: unknown) => void) => { viewer.frameCallbacks.push(callback); },
  };
});

vi.mock("@react-three/drei", async () => {
  const React = await import("react");
  interface LineProps {
    name: string;
    points: number[][];
    color: string;
    lineWidth: number;
    dashed?: boolean;
    dashSize?: number;
    gapSize?: number;
    depthTest?: boolean;
  }
  const Line = React.forwardRef<unknown, LineProps>(function LineStub(props, ref) {
    const material = { dashSize: props.dashSize ?? 0, gapSize: props.gapSize ?? 0 };
    viewer.materials.set(props.name, material);
    React.useImperativeHandle(ref, () => ({ material }));
    return React.createElement("div", {
      "data-testid": "interference-line",
      "data-name": props.name,
      "data-color": props.color,
      "data-width": String(props.lineWidth),
      "data-dashed": String(!!props.dashed),
      "data-dash": String(props.dashSize),
      "data-gap": String(props.gapSize),
      "data-depth-test": String(props.depthTest),
      "data-points": JSON.stringify(props.points),
    });
  });
  return { OrbitControls: () => null, GizmoHelper: () => null, GizmoViewport: () => null, Line };
});

const NBSP = "\u00a0";
/** Un nombre de radar de pantalla («Radar 3», «R 3»): su espacio es duro para que no se parta entre dos líneas. */
const nb = (text: string): string => text.replace(/\b(Radar|R) (\d+)/g, `$1${NBSP}$2`);

const KEY = { terrain_id: "t", epoch: 1 };
const SIDE = 40;
const RES = 2;
const BOUNDS = { min_x: 0, min_y: 0, min_z: 0, max_x: 78, max_y: 78, max_z: 30 };

const flatGrid = (): number[][] => Array.from({ length: SIDE }, () => new Array<number>(SIDE).fill(0));

/** Una cresta de 30 m en la columna 20 (x = 40): bloquea cualquier rayo entre x < 40 y x > 40. */
function ridgeGrid(): number[][] {
  const grid = flatGrid();
  for (const row of grid) row[20] = 30;
  return grid;
}

function losResult(): LOSResponse {
  const cells = SIDE * SIDE;
  return {
    grid_rows: SIDE,
    grid_cols: SIDE,
    resolution: RES,
    quality_model: "geometric-v2",
    coverage_pct: 75,
    completeness_pct: 100,
    shadow_grid: [[false]],
    coverage_polygon: [[0, 0]],
    visible_area_m2: 1,
    shadow_zones: [],
    cell_states: new Uint8Array(cells).fill(LOSCellState.VISIBLE),
    flat_quality_grid: new Float32Array(cells).fill(0.8),
    flat_projection_grid: new Float32Array(cells).fill(0.8),
  } as LOSResponse;
}

interface EntrySpec {
  n: number;
  x: number;
  y: number;
  z?: number;
  /** Ausente = X; null = perfil sin banda. */
  band?: RadarBand | null;
  sector?: [number, number] | null;
  /** false: la entrada no trae `beam` (análisis anterior a esta versión). */
  beam?: boolean;
  /** false: la entrada no trae snapshot. */
  snapshot?: boolean;
  terrain?: string;
  /** La posición de la entrada difiere de la del snapshot publicado (la del snapshot manda). */
  staleEntryPosition?: boolean;
}

const NO_OVERRIDES = { rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null };

function makeEntry(spec: EntrySpec): HistoryEntry {
  const position = { x: spec.x, y: spec.y, z: spec.z ?? 2 };
  const terrain = spec.terrain ?? "t";
  const withBeam = spec.beam !== false;
  const band = spec.band === undefined ? "X" : spec.band;
  const radar = {
    radarId: `m${spec.n}`,
    radarModelId: `m${spec.n}`,
    position,
    overrides: NO_OVERRIDES,
    identity: { number: spec.n, color: ANALYSIS_COLORS[(spec.n - 1) % ANALYSIS_COLORS.length]! },
    ...(withBeam
      ? { beam: { band, azimuthRangeDeg: spec.sector ?? null, elevationMinDeg: -90, elevationMaxDeg: 90 } }
      : {}),
  };
  const snapshot: AnalysisSnapshot = {
    terrainKey: { terrain_id: terrain, epoch: KEY.epoch },
    analysisId: `a${spec.n}`,
    sourceAnalysisIds: [`a${spec.n}`],
    generation: spec.n,
    radars: [radar],
  };
  return {
    position: spec.staleEntryPosition ? { x: 1, y: 1, z: 1 } : position,
    coveragePct: 75,
    timestamp: `2026-12-22T10:00:0${spec.n % 10}`,
    result: losResult(),
    radarId: `m${spec.n}`,
    selected: false,
    terrain_id: terrain,
    terrain_epoch: KEY.epoch,
    ...(spec.snapshot === false ? {} : { snapshot }),
  };
}

function setup(specs: EntrySpec[], selectedIds: string[], grid: number[][] = flatGrid()): void {
  useTerrainStore.setState({
    terrainKey: KEY,
    grid,
    metadata: { terrain_id: "t", bounds: BOUNDS, resolution: RES, grid_rows: SIDE, grid_cols: SIDE },
    loading: false,
  });
  useAnalysisStore.setState({ terrainKey: KEY, history: specs.map(makeEntry), terrainTransitioning: false });
  expect(useAnalysisStore.getState().setHistorySelection(selectedIds)).toBe(true);
}

const flagged = (n: number): string => `a${n}`;
const row = (): HTMLElement | null => screen.queryByTestId("results-interference");
const kpi = (): string | null =>
  document.querySelector('[data-kpi="interference"] .kpi-bar-value')?.textContent ?? null;
const headline = (): string => within(row()!).getByTestId("results-interference-head").textContent ?? "";

/** Tres entradas en fila, todas de banda X con sector de 360°: se ven entre sí y se apuntan (alto). */
const LINE: EntrySpec[] = [
  { n: 3, x: 20, y: 20 },
  { n: 2, x: 40, y: 20 },
  { n: 1, x: 60, y: 20 },
];

beforeEach(() => {
  useAnalysisStore.getState().clearHistory();
  resetGlobalQualityCacheForTests();
  resetInterferenceCacheForTests();
  useAoiStore.getState().clear();
  useAnalysisStore.setState({
    losResult: null, activeSnapshot: null, loading: false, multiLoading: false, terrainTransitioning: false,
    history: [], terrainKey: null, radarPosition: null, unifiedLos: null, deployedRadars: [],
  });
  useTerrainStore.setState({ grid: null, metadata: null, terrainKey: null, loading: false });
  useVectorStore.setState({ visualizationMode: "QUALITY", sensitivityMap: null });
  useQualityPolicyStore.setState({ policy: { ...DEFAULT_QUALITY_POLICY } });
  viewer.frameCallbacks.length = 0;
  viewer.materials.clear();
  vi.mocked(assessInterference).mockClear();
  localStorage.removeItem("geotradar-collapse-vector");
});

describe("Resultados: aviso de interferencia con 1 entrada seleccionada", () => {
  it("compara la seleccionada contra las demás del historial y nombra primero el ancla", () => {
    setup(LINE, [flagged(3)]);
    render(<QualityDashboard />);
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m"));
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Frente a las otras 2 entradas del historial, seleccionadas o no",
    );
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveAttribute(
      "title",
      "El historial puede mezclar posiciones descartadas con equipos que operarán juntos. " +
        "Para ver solo los pares de la red, selecciona esos radares.",
    );
    expect(headline().startsWith("Riesgo de interferencia:")).toBe(true);
  });

  it("el motivo completo va en title y el título de la fila avisa que es una estimación geométrica", () => {
    setup(LINE, [flagged(3)]);
    render(<QualityDashboard />);
    const reason = "Misma banda (X); se ven entre sí y cada uno está en el sector del otro";
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(reason);
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveAttribute("title", reason);
    expect(within(row()!).getByTestId("results-interference-head")).toHaveAttribute(
      "title",
      "Estimación geométrica: banda, línea de vista entre antenas, sector y pared compartida. " +
        "No calcula potencia ni probabilidad.",
    );
  });

  it("cuando el ancla es el segundo radar del par, aun así se nombra primero", () => {
    setup(LINE, [flagged(1)]);
    render(<QualityDashboard />);
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 1 – Radar 2 · 20 m"));
    fireEvent.click(screen.getByRole("button", { name: "Ver el par restante" }));
    expect(within(row()!).getByLabelText(/^Radar 1 – Radar 3 · Riesgo alto · 40 m/)).toBeInTheDocument();
  });

  it("en «medio» el motivo nombra al radar que apunta, aunque sea el segundo del par", () => {
    setup([
      { n: 3, x: 20, y: 20, sector: [-30, 30] },
      { n: 2, x: 40, y: 20, sector: [-120, -60] },
    ], [flagged(3)]);
    render(<QualityDashboard />);
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo medio · Radar 3 – Radar 2 · 20 m"));
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "Misma banda (X); se ven entre sí y solo Radar 2 apunta a Radar 3",
    );
  });

  it("con terreno de por medio y pared compartida dice cuántas hectáreas comparten", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20 }], [flagged(2)], ridgeGrid());
    render(<QualityDashboard />);
    expect(headline()).toContain("Riesgo bajo");
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "Misma banda (X); hay terreno entre las antenas; comparten 0.64 ha de pared visible",
    );
  });

  it("con 9 pares muestra el peor arriba y los otros 8 al desplegar", () => {
    const others: EntrySpec[] = [
      ...Array.from({ length: 8 }, (_, i): EntrySpec => ({ n: 9 - i, x: 6 + 6 * i, y: 40, band: "Ku" })),
      { n: 1, x: 70, y: 20 },
    ];
    setup([{ n: 10, x: 4, y: 20 }, ...others], [flagged(10)]);
    render(<QualityDashboard />);
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 10 – Radar 1 · 66 m"));
    const toggle = screen.getByRole("button", { name: "Ver los 8 pares restantes" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(row()!).queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.click(toggle);
    const hidden = screen.getByRole("button", { name: "Ocultar" });
    expect(hidden).toHaveAttribute("aria-expanded", "true");
    const lines = within(row()!).getAllByRole("listitem");
    expect(lines).toHaveLength(8);
    for (const line of lines) {
      expect(line.textContent).toMatch(/^Radar\u00a010 – Radar\u00a0\d+ · Sin riesgo identificado · \d+ m$/);
      expect(line).toHaveAttribute("title", expect.stringMatching(/^Bandas distintas \(X y Ku\)$/));
    }
    fireEvent.click(hidden);
    expect(within(row()!).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("cuenta los pares omitidos por misma posición y no los compara", () => {
    setup([{ n: 3, x: 20, y: 20 }, { n: 2, x: 20, y: 20, z: 9 }, { n: 1, x: 60, y: 20 }], [flagged(3)]);
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Frente a las otras 2 entradas del historial, seleccionadas o no · 1 en la misma posición, sin comparar",
    );
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 1 · 40 m"));
    expect(screen.queryByRole("button", { name: /restante/ })).not.toBeInTheDocument();
  });

  it("si todos los pares se omiten, la fila explica el alcance y el ítem de la barra no aparece", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 20, y: 20, z: 5 }], [flagged(2)]);
    render(<><QualityDashboard /><KpiBar /></>);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "1 en la misma posición, sin comparar",
    );
    expect(screen.queryByTestId("results-interference-head")).not.toBeInTheDocument();
    expect(kpi()).toBeNull();
  });

  it("las entradas de otro terreno no entran en la comparación", () => {
    setup([...LINE, { n: 4, x: 30, y: 30, terrain: "otro" }], [flagged(3)]);
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Frente a las otras 2 entradas del historial, seleccionadas o no",
    );
    fireEvent.click(screen.getByRole("button", { name: "Ver el par restante" }));
    expect(within(row()!).queryByLabelText(/Radar 4/)).not.toBeInTheDocument();
  });

  it("un perfil sin banda sale «Sin datos» con su motivo, nunca «Sin riesgo»", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20, band: null }], [flagged(2)]);
    render(<QualityDashboard />);
    expect(headline()).toBe(nb("Riesgo de interferencia: Sin datos · Radar 2 – Radar 1 · 40 m"));
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "La banda de Radar 1 no está especificada",
    );
  });

  it("una entrada sin snapshot participa como «Sin datos» en vez de descartarse", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20, snapshot: false }], [flagged(2)]);
    render(<QualityDashboard />);
    expect(headline()).toContain("Sin datos");
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "Análisis anterior a esta versión: vuelve a calcularlo",
    );
  });

  it("una entrada con snapshot pero sin beam también dice que falta recalcular", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20, beam: false }], [flagged(2)]);
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "Análisis anterior a esta versión: vuelve a calcularlo",
    );
  });

  it("con una sola entrada en el historial no aparece nada nuevo", () => {
    setup([{ n: 1, x: 20, y: 20 }], [flagged(1)]);
    render(<><QualityDashboard /><KpiBar /></>);
    expect(row()).toBeNull();
    expect(kpi()).toBeNull();
    expect(renderHook(() => useGlobalQuality()).result.current.interference).toBeNull();
  });
});

describe("Resultados: aviso con 2 o más entradas seleccionadas", () => {
  it("compara solo los pares de la selección y nombra el alcance", () => {
    setup([...LINE, { n: 4, x: 10, y: 10 }], [flagged(3), flagged(2)]);
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Entre los 2 radares seleccionados (1 par)",
    );
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveAttribute(
      "title",
      "Entre los 2 radares seleccionados (1 par)",
    );
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m"));
    expect(screen.queryByRole("button", { name: /restante/ })).not.toBeInTheDocument();
  });

  it("con 3 seleccionadas hay 3 pares y los otros 2 se ven al desplegar", () => {
    setup([...LINE, { n: 4, x: 10, y: 10 }], [flagged(3), flagged(2), flagged(1)]);
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Entre los 3 radares seleccionados (3 pares)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Ver los 2 pares restantes" }));
    expect(within(row()!).getAllByRole("listitem")).toHaveLength(2);
    expect(within(row()!).queryByLabelText(/Radar 4/)).not.toBeInTheDocument();
  });

  it("los radares seleccionados sin banda quedan «Sin datos»", () => {
    setup([{ n: 3, x: 20, y: 20, band: null }, { n: 2, x: 40, y: 20, band: null }], [flagged(3), flagged(2)]);
    render(<QualityDashboard />);
    expect(headline()).toContain("Sin datos");
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "Ninguno de los dos perfiles tiene banda especificada",
    );
  });
});

describe("Barra de cifras", () => {
  it("el ítem «Interferencia» va después de «Escaneo» y muestra el mismo nivel que Resultados", () => {
    setup(LINE, [flagged(3)]);
    render(<><QualityDashboard /><KpiBar /></>);
    const keys = Array.from(document.querySelectorAll("[data-kpi]")).map((node) => node.getAttribute("data-kpi"));
    expect(keys.indexOf("interference")).toBe(keys.indexOf("scan") + 1);
    expect(keys[keys.length - 1]).toBe("interference");
    expect(screen.getByText("Interferencia")).toBeInTheDocument();
    expect(kpi()).toBe("Riesgo alto");
    expect(headline()).toContain(kpi()!);
    expect(document.querySelector('[data-kpi="interference"]')).toHaveAttribute("title", headline());
  });

  it("muestra el peor nivel de todos los pares", () => {
    setup([
      { n: 3, x: 20, y: 20 },
      { n: 2, x: 40, y: 20, band: "Ku" },
      { n: 1, x: 60, y: 20, band: null },
    ], [flagged(3)]);
    render(<><QualityDashboard /><KpiBar /></>);
    expect(kpi()).toBe("Sin datos");
    expect(headline()).toContain("Sin datos");
  });

  it("con 2 seleccionadas coincide con Resultados", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20 }], [flagged(2), flagged(1)], ridgeGrid());
    render(<><QualityDashboard /><KpiBar /></>);
    expect(kpi()).toBe("Riesgo bajo");
    expect(headline()).toContain("Riesgo bajo");
  });
});

describe("Vigencia del aviso", () => {
  it.each([["loading"], ["multiLoading"], ["terrainTransitioning"]] as const)(
    "durante %s no queda ningún aviso anterior",
    (flag) => {
      setup(LINE, [flagged(3)]);
      render(<><QualityDashboard /><KpiBar /></>);
      expect(row()).not.toBeNull();
      expect(kpi()).toBe("Riesgo alto");
      act(() => useAnalysisStore.setState({ [flag]: true }));
      expect(row()).toBeNull();
      expect(kpi()).toBeNull();
      expect(renderHook(() => useInterferenceRisk()).result.current).toBeNull();
    },
  );

  it("en una transición de terreno (otra época) el hook devuelve null", () => {
    setup(LINE, [flagged(3)]);
    const { result } = renderHook(() => useInterferenceRisk());
    expect(result.current).not.toBeNull();
    act(() => useTerrainStore.setState({ terrainKey: { terrain_id: "t", epoch: 2 } }));
    expect(result.current).toBeNull();
  });

  it("sin malla no se calcula nada", () => {
    setup(LINE, [flagged(3)]);
    const { result } = renderHook(() => useInterferenceRisk());
    expect(result.current).not.toBeNull();
    act(() => useTerrainStore.setState({ grid: null }));
    expect(result.current).toBeNull();
  });

  it("ubicar el radar en otro punto sin recalcular no cambia el aviso ni agrega pares", () => {
    setup(LINE, [flagged(3)]);
    const { result } = renderHook(() => useInterferenceRisk());
    render(<><QualityDashboard /><KpiBar /></>);
    const before = { view: result.current, head: headline(), kpi: kpi(), text: row()!.textContent };
    act(() => useAnalysisStore.setState({ radarPosition: { x: 70, y: 70, z: 2 } }));
    expect(result.current).toBe(before.view);
    expect(result.current!.assessment.pairs).toHaveLength(2);
    expect(headline()).toBe(before.head);
    expect(kpi()).toBe(before.kpi);
    expect(row()!.textContent).toBe(before.text);
  });

  it("las posiciones salen del snapshot publicado, no de la entrada ni de radarPosition", () => {
    setup(LINE.map((spec) => ({ ...spec, staleEntryPosition: true })), [flagged(3)]);
    act(() => useAnalysisStore.setState({ radarPosition: { x: 20, y: 20, z: 2 } }));
    const { result } = renderHook(() => useInterferenceRisk());
    expect(result.current!.positions).toEqual([{ x: 20, y: 20, z: 2 }, { x: 40, y: 20, z: 2 }, { x: 60, y: 20, z: 2 }]);
    expect(result.current!.keys).toEqual(["a3", "a2", "a1"]);
  });

  it("quitar una entrada del historial la saca de los pares", () => {
    setup(LINE, [flagged(3)]);
    const { result } = renderHook(() => useInterferenceRisk());
    expect(result.current!.assessment.pairs).toHaveLength(2);
    act(() => useAnalysisStore.getState().removeHistoryEntry(1));
    expect(result.current!.assessment.pairs).toHaveLength(1);
    expect(result.current!.labels).toEqual(["Radar 3", "Radar 1"]);
  });
});

describe("useInterferenceRisk: memoización", () => {
  it("devuelve el mismo objeto mientras no cambien sus entradas y lo recalcula tras el reinicio de caché", () => {
    setup(LINE, [flagged(3)]);
    const { result, rerender } = renderHook(() => ({ risk: useInterferenceRisk(), global: useGlobalQuality() }));
    const first = result.current.risk;
    expect(first).not.toBeNull();
    expect(result.current.global.interference).toBe(first);
    rerender();
    expect(result.current.risk).toBe(first);
    act(() => useAnalysisStore.setState({ radarPosition: { x: 1, y: 1, z: 1 } }));
    expect(result.current.risk).toBe(first);
    act(() => resetGlobalQualityCacheForTests());
    rerender();
    expect(result.current.risk).not.toBe(first);
    expect(result.current.risk).toEqual(first);
  });

  it("describe el alcance de la vista", () => {
    setup(LINE, [flagged(3)]);
    const anchor = renderHook(() => useInterferenceRisk()).result.current!;
    expect(anchor.scope).toBe("anchor");
    expect(anchor.anchor).toBe(0);
    expect(anchor.others).toBe(2);
    act(() => { useAnalysisStore.getState().setHistorySelection([flagged(3), flagged(2)]); });
    const all = renderHook(() => useInterferenceRisk()).result.current!;
    expect(all.scope).toBe("all");
    expect(all.anchor).toBeNull();
    expect(all.others).toBe(1);
    expect(all.labels).toEqual(["Radar 3", "Radar 2"]);
  });
});

describe("RadarControls: campo «Banda» del perfil personalizado", () => {
  beforeEach(() => {
    localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
    localStorage.setItem("geotradar-collapse-radar-params", "true");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useAnalysisStore.setState({ radars: getRadarCatalog(), selectedRadarId: null, error: null });
  });

  const openForm = (): HTMLElement => {
    fireEvent.click(screen.getByRole("button", { name: "Radar personalizado" }));
    return screen.getByRole("group", { name: "Nuevo radar personalizado" });
  };

  const save = (form: HTMLElement, name: string, band: string | null): void => {
    fireEvent.change(within(form).getByLabelText(/^Nombre/), { target: { value: name } });
    if (band !== null) fireEvent.change(within(form).getByLabelText("Banda"), { target: { value: band } });
    fireEvent.click(within(form).getByRole("button", { name: "Guardar" }));
  };

  const stored = (name: string): Record<string, unknown> | undefined => {
    const records = JSON.parse(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY) ?? "[]") as Record<string, unknown>[];
    return records.find((record) => record.name === name || record.displayName === name);
  };

  it("el select «Banda» ofrece Sin especificar (por defecto), X, Ku y Otra, antes del tiempo de escaneo", () => {
    render(<RadarControls />);
    const form = openForm();
    const select = within(form).getByLabelText("Banda") as HTMLSelectElement;
    expect(select).toHaveAttribute("id", "custom-radar-band");
    expect(Array.from(select.options).map((option) => [option.value, option.textContent])).toEqual([
      ["", "Sin especificar"], ["X", "X"], ["Ku", "Ku"], ["otra", "Otra"],
    ]);
    expect(select.value).toBe("");
    const scanTime = within(form).getByLabelText(/^Tiempo de escaneo/);
    expect(select.compareDocumentPosition(scanTime) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([["X"], ["Ku"], ["otra"]] as const)("guardar con banda %s la lleva al perfil", (band) => {
    render(<RadarControls />);
    save(openForm(), `Con banda ${band}`, band);
    const radar = useAnalysisStore.getState().radars.find((model) => model.display_name === `Con banda ${band}`);
    expect(radar?.band).toBe(band);
    expect(JSON.stringify(stored(`Con banda ${band}`) ?? {})).toContain(`"band":"${band}"`);
  });

  it("dejarla vacía se guarda como ausente", () => {
    render(<RadarControls />);
    save(openForm(), "Sin banda", null);
    const radar = useAnalysisStore.getState().radars.find((model) => model.display_name === "Sin banda");
    expect(radar).toBeDefined();
    expect("band" in radar!).toBe(false);
    expect(localStorage.getItem(CUSTOM_RADARS_STORAGE_KEY) ?? "").not.toContain('"band"');
  });

  it("cancelar restablece la banda a «Sin especificar»", () => {
    render(<RadarControls />);
    let form = openForm();
    fireEvent.change(within(form).getByLabelText("Banda"), { target: { value: "Ku" } });
    fireEvent.click(within(form).getByRole("button", { name: "Cancelar" }));
    form = openForm();
    expect((within(form).getByLabelText("Banda") as HTMLSelectElement).value).toBe("");
  });
});

/** Seis entradas con los cinco niveles frente a la 6 (ancla): alto, medio, bajo (cresta), sin riesgo y sin datos. */
const MIXED: EntrySpec[] = [
  { n: 6, x: 20, y: 20 },
  { n: 5, x: 30, y: 20 },
  { n: 7, x: 10, y: 30, sector: [-30, 30] },
  { n: 4, x: 60, y: 20 },
  { n: 3, x: 20, y: 60, band: "Ku" },
  { n: 2, x: 20, y: 70, band: null },
];

const toggleOf = (label: string): HTMLElement => screen.getByText(label).closest('[role="button"]') as HTMLElement;
const openDetail = (label: string): void => { fireEvent.click(toggleOf(label)); };
const historyLines = (): string[] =>
  screen.queryAllByTestId("history-interference").map((node) => node.textContent ?? "");

describe("Historial: línea de interferencia", () => {
  it("no aparece con el detalle cerrado y sí al abrirlo, con el motivo en title", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    expect(historyLines()).toEqual([]);
    openDetail("R 3");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 2 (20 m)")]);
    expect(screen.getByTestId("history-interference")).toHaveAttribute(
      "title",
      "Misma banda (X); se ven entre sí y cada uno está en el sector del otro",
    );
    openDetail("R 3");
    expect(historyLines()).toEqual([]);
  });

  it("no usa la clase de la línea de escaneo, que otros tests cuentan", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 3");
    expect(document.querySelectorAll(".history-scan")).toHaveLength(1);
    expect(screen.getByTestId("history-interference")).not.toHaveClass("history-scan");
  });

  it("se calcula solo para las entradas con el detalle abierto", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    expect(vi.mocked(assessInterference)).not.toHaveBeenCalled();
    openDetail("R 2");
    expect(vi.mocked(assessInterference)).toHaveBeenCalledTimes(1);
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 3 (20 m)")]);
    openDetail("R 1");
    expect(vi.mocked(assessInterference)).toHaveBeenCalledTimes(2);
    expect(historyLines()).toHaveLength(2);
  });

  it("reutiliza el caché mientras las entradas no cambian, aunque cambie la selección", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 2");
    expect(vi.mocked(assessInterference)).toHaveBeenCalledTimes(1);
    act(() => useAnalysisStore.setState({ radarPosition: { x: 5, y: 5, z: 2 } }));
    act(() => useAnalysisStore.getState().toggleHistoryEntrySelection(2));
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 3 (20 m)")]);
    expect(vi.mocked(assessInterference)).toHaveBeenCalledTimes(1);
  });

  it("recalcula cuando llega una entrada nueva", () => {
    setup(LINE.slice(1), [flagged(2)]);
    render(<AnalysisHistory />);
    openDetail("R 2");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 1 (20 m)")]);
    act(() => {
      const history = [makeEntry({ n: 3, x: 30, y: 20 }), ...useAnalysisStore.getState().history];
      useAnalysisStore.setState({ history });
    });
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 3 (10 m)")]);
  });

  it("con una sola entrada en el historial no muestra nada", () => {
    setup([{ n: 1, x: 20, y: 20 }], [flagged(1)]);
    render(<AnalysisHistory />);
    openDetail("R 1");
    expect(historyLines()).toEqual([]);
  });

  it("no compara con entradas de otro terreno", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 40, y: 20, terrain: "otro" }], [flagged(2)]);
    render(<AnalysisHistory />);
    openDetail("R 2");
    expect(historyLines()).toEqual([]);
  });

  it("dice lo mismo que Resultados para el mismo par", () => {
    setup(MIXED, [flagged(6)]);
    render(<><QualityDashboard /><AnalysisHistory /></>);
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 6 – Radar 5 · 10 m"));
    openDetail("R 6");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 5 (10 m)")]);
  });

  it("muestra el peor par de la entrada aunque sea con una entrada sin banda", () => {
    setup([{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20, band: null }], [flagged(2)]);
    render(<AnalysisHistory />);
    openDetail("R 2");
    expect(historyLines()).toEqual([nb("Interferencia: Sin datos con R 1 (40 m)")]);
    expect(screen.getByTestId("history-interference")).toHaveAttribute(
      "title",
      nb("La banda de R 1 no está especificada"),
    );
  });

  it("se oculta durante una transición de terreno", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 3");
    expect(historyLines()).toHaveLength(1);
    act(() => useAnalysisStore.setState({ terrainTransitioning: true }));
    expect(historyLines()).toEqual([]);
  });
});

describe("Sensibilidad 3D: línea de interferencia", () => {
  const open = (): void => {
    localStorage.setItem("geotradar-collapse-vector", "false");
  };
  const line = (): HTMLElement | null => screen.queryByTestId("sensitivity-interference");

  it("con 2 o más seleccionados va bajo el botón de calcular, antes y después de calcular", () => {
    setup(LINE, [flagged(3), flagged(2)]);
    open();
    render(<VectorSynthesisPanel />);
    expect(line()!.textContent).toBe(nb("Interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m"));
    const button = screen.getByRole("button", { name: "Calcular mapa de sensibilidad" });
    expect(button.compareDocumentPosition(line()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => useVectorStore.setState({
      sensitivityMap: {
        terrainKey: KEY,
        sourceAnalysisIds: ["a3", "a2"],
        grid_rows: 1,
        grid_cols: 1,
        resolution: 1,
        flat_sensitivity_grid: new Float32Array([0.5]),
        observer_count: new Uint16Array([2]),
      },
    }));
    expect(screen.getByRole("status")).toHaveTextContent("Mapa geométrico cargado");
    expect(line()!.textContent).toBe(nb("Interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m"));
    expect(line()).toHaveAttribute("title", "Misma banda (X); se ven entre sí y cada uno está en el sector del otro");
  });

  it("con 1 seleccionado no se muestra", () => {
    setup(LINE, [flagged(3)]);
    open();
    render(<VectorSynthesisPanel />);
    expect(screen.getByRole("button", { name: "Calcular mapa de sensibilidad" })).toBeInTheDocument();
    expect(line()).toBeNull();
  });

  it("muestra el mismo nivel que la barra de cifras y Resultados, y solo con los pares de la selección", () => {
    setup(MIXED, [flagged(6), flagged(3)]);
    open();
    render(<><QualityDashboard /><KpiBar /><VectorSynthesisPanel /></>);
    expect(kpi()).toBe("Sin riesgo identificado");
    expect(headline()).toContain("Sin riesgo identificado");
    expect(line()!.textContent).toBe(nb("Interferencia: Sin riesgo identificado · Radar 6 – Radar 3 · 40 m"));
  });

  it("durante un LOS en vuelo no queda la línea anterior", () => {
    setup(LINE, [flagged(3), flagged(2)]);
    open();
    render(<VectorSynthesisPanel />);
    expect(line()).not.toBeNull();
    act(() => useAnalysisStore.setState({ loading: true }));
    expect(line()).toBeNull();
  });
});

const drawn = (): HTMLElement[] => screen.queryAllByTestId("interference-line");
const levelOf = (node: HTMLElement): string => /^interference-line-(\w+)-/.exec(node.dataset.name ?? "")![1]!;
const referenceMarkers = (): Element[] => Array.from(document.querySelectorAll('mesh[name^="radar-reference-"]'));

describe("Visor: líneas de interferencia", () => {
  it("con 1 seleccionado dibuja solo alto y medio, con un trazo distinto por nivel y un solo color", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<InterferenceLines />);
    const lines = drawn();
    expect(lines.map(levelOf).sort()).toEqual(["alto", "medio"]);
    const byLevel = Object.fromEntries(lines.map((node) => [levelOf(node), node]));
    expect(byLevel.alto!.dataset).toMatchObject({ width: "3", dashed: "false", dash: "undefined", gap: "undefined" });
    expect(byLevel.medio!.dataset).toMatchObject({ width: "2.5", dashed: "true", dash: "6", gap: "4" });
    expect(new Set(lines.map((node) => node.dataset.color))).toEqual(new Set([INTERFERENCE_LINE_COLOR]));
    expect(lines.every((node) => node.dataset.depthTest === "true")).toBe(true);
    expect(lines.some((node) => /halo/i.test(node.dataset.name ?? ""))).toBe(false);
  });

  it("une las antenas con las coordenadas locales de RadarMarkers", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<InterferenceLines />);
    const alto = drawn().find((node) => levelOf(node) === "alto")!;
    expect(alto.dataset.name).toBe("interference-line-alto-a6-a5");
    expect(JSON.parse(alto.dataset.points!)).toEqual([[20, 2, -20], [30, 2, -20]]);
  });

  it("no dibuja nada para «sin datos», «sin riesgo» ni «bajo» con 1 seleccionado", () => {
    setup(MIXED.filter((spec) => [6, 4, 3, 2].includes(spec.n)), [flagged(6)], ridgeGrid());
    const { container } = render(<InterferenceLines />);
    expect(drawn()).toHaveLength(0);
    expect(referenceMarkers()).toHaveLength(0);
    expect(container.innerHTML).toBe("");
  });

  it("dibuja un marcador de referencia por extremo lejano con riesgo alto o medio, sin poste ni halo", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    const { container } = render(<InterferenceLines />);
    const markers = referenceMarkers();
    const names = markers.map((marker) => marker.getAttribute("name")).sort();
    expect(names).toEqual(["radar-reference-5", "radar-reference-7"]);
    const five = markers.find((marker) => marker.getAttribute("name") === "radar-reference-5")!;
    expect(five).toHaveAttribute("position", "30,2,-20");
    const radius = radarMarkerRadii(BOUNDS).core * 0.6;
    expect(five.querySelector("sphereGeometry")).toHaveAttribute("args", `${radius},16,16`);
    expect(five.querySelector("meshStandardMaterial")).toHaveAttribute("color", ANALYSIS_COLORS[4]);
    const seven = markers.find((marker) => marker.getAttribute("name") === "radar-reference-7")!;
    expect(seven.querySelector("meshStandardMaterial")).toHaveAttribute("color", ANALYSIS_COLORS[6]);
    expect(container.querySelector("cylinderGeometry")).toBeNull();
    expect(container.innerHTML).not.toMatch(/halo|ringgeometry|billboard|primitive/i);
  });

  it("con 2 o más seleccionados dibuja todos los pares con riesgo (también «bajo») y ningún marcador extra", () => {
    setup(MIXED, [flagged(6), flagged(5), flagged(7), flagged(4)], ridgeGrid());
    render(<InterferenceLines />);
    const levels = drawn().map(levelOf);
    expect(levels.filter((level) => level === "alto")).toHaveLength(1);
    expect(levels.filter((level) => level === "medio")).toHaveLength(2);
    expect(levels.filter((level) => level === "bajo")).toHaveLength(3);
    const bajo = drawn().find((node) => levelOf(node) === "bajo")!;
    expect(bajo.dataset).toMatchObject({ width: "2", dashed: "true", dash: "1.5", gap: "4" });
    expect(new Set(drawn().map((node) => node.dataset.color))).toEqual(new Set([INTERFERENCE_LINE_COLOR]));
    expect(referenceMarkers()).toHaveLength(0);
  });

  it("no dibuja nada con 1 sola entrada en el historial ni con pares «sin datos»", () => {
    setup([{ n: 1, x: 20, y: 20 }], [flagged(1)]);
    render(<InterferenceLines />);
    expect(drawn()).toHaveLength(0);
  });

  it("no queda ninguna línea durante un LOS en vuelo ni en una transición de terreno", () => {
    setup(LINE, [flagged(3)]);
    render(<InterferenceLines />);
    expect(drawn().length).toBeGreaterThan(0);
    act(() => useAnalysisStore.setState({ loading: true }));
    expect(drawn()).toHaveLength(0);
    act(() => useAnalysisStore.setState({ loading: false, terrainTransitioning: true }));
    expect(drawn()).toHaveLength(0);
  });

  it("ubicar el radar en otro punto no mueve ni agrega líneas", () => {
    setup(LINE, [flagged(3)]);
    render(<InterferenceLines />);
    const before = drawn().map((node) => node.outerHTML);
    act(() => useAnalysisStore.setState({ radarPosition: { x: 70, y: 70, z: 2 } }));
    expect(drawn().map((node) => node.outerHTML)).toEqual(before);
  });

  it("el guion y el hueco se mantienen en píxeles: crecen con la distancia de la cámara", () => {
    setup(MIXED, [flagged(6), flagged(5), flagged(7), flagged(4)], ridgeGrid());
    render(<InterferenceLines />);
    const camera = new THREE.PerspectiveCamera(50);
    const apply = (z: number): void => {
      camera.position.set(0, 0, z);
      for (const callback of viewer.frameCallbacks) callback({ camera, size: { height: 1000 } });
    };
    const names = drawn().map((node) => node.dataset.name!);
    const medio = names.find((name) => name.includes("-medio-"))!;
    const bajo = names.find((name) => name.includes("-bajo-"))!;
    const alto = names.find((name) => name.includes("-alto-"))!;
    apply(1000);
    const near = { ...viewer.materials.get(medio)! };
    expect(near.dashSize / near.gapSize).toBeCloseTo(6 / 4, 6);
    const dotted = viewer.materials.get(bajo)!;
    expect(dotted.dashSize / dotted.gapSize).toBeCloseTo(1.5 / 4, 6);
    apply(2000);
    const far = viewer.materials.get(medio)!;
    expect(far.dashSize / near.dashSize).toBeGreaterThan(1.9);
    expect(far.dashSize / near.dashSize).toBeLessThan(2.1);
    expect(viewer.materials.get(alto)!.dashSize).toBe(0);
  });

  it("la tabla de trazos y el color cumplen el diseño", () => {
    expect(LINE_STYLES).toEqual({
      alto: { widthPx: 3, dashPx: null, gapPx: null },
      medio: { widthPx: 2.5, dashPx: 6, gapPx: 4 },
      bajo: { widthPx: 2, dashPx: 1.5, gapPx: 4 },
    });
    expect(INTERFERENCE_LINE_COLOR).toMatch(/^#[0-9a-f]{6}$/);
    expect(ANALYSIS_COLORS).not.toContain(INTERFERENCE_LINE_COLOR);
  });

  it("interferenceDrawables ignora posiciones no finitas", () => {
    setup(LINE, [flagged(3)]);
    const view = renderHook(() => useInterferenceRisk()).result.current!;
    const broken = { ...view, positions: view.positions.map((p, i) => (i === 1 ? { x: Number.NaN, y: 0, z: 0 } : p)) };
    expect(interferenceDrawables(broken).lines.map((line) => line.name)).toEqual(["interference-line-alto-a3-a1"]);
  });

  it("queda montado en TerrainViewer junto a los marcadores", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<TerrainViewer />);
    const scene = screen.getByTestId("terrain-scene");
    expect(scene.querySelector('group[name="interference-lines"]')).not.toBeNull();
    expect(scene.querySelectorAll('[data-testid="interference-line"]')).toHaveLength(2);
    expect(scene.querySelectorAll('mesh[name^="radar-reference-"]')).toHaveLength(2);
    expect(scene.querySelectorAll('group[name^="radar-snapshot-"]')).toHaveLength(1);
  });
});

describe("Las cuatro superficies muestran el mismo nivel para el mismo estado", () => {
  it.each([
    ["alto", LINE.slice(0, 2), "Riesgo alto"],
    ["medio", [{ n: 3, x: 20, y: 20, sector: [-30, 30] }, { n: 2, x: 40, y: 20 }] as EntrySpec[], "Riesgo medio"],
  ] as const)("nivel %s", (level, specs, label) => {
    setup([...specs], [flagged(3), flagged(2)]);
    localStorage.setItem("geotradar-collapse-vector", "false");
    render(<><QualityDashboard /><KpiBar /><VectorSynthesisPanel /><InterferenceLines /></>);
    expect(kpi()).toBe(label);
    expect(headline()).toContain(`${label} ·`);
    expect(screen.getByTestId("sensitivity-interference")).toHaveTextContent(`Interferencia: ${label} ·`);
    expect(drawn().map(levelOf)).toEqual([level]);
  });

  it("nivel bajo: Resultados, barra, sensibilidad y visor coinciden", () => {
    setup([{ n: 3, x: 20, y: 20 }, { n: 2, x: 60, y: 20 }], [flagged(3), flagged(2)], ridgeGrid());
    localStorage.setItem("geotradar-collapse-vector", "false");
    render(<><QualityDashboard /><KpiBar /><VectorSynthesisPanel /><InterferenceLines /></>);
    expect(kpi()).toBe("Riesgo bajo");
    expect(headline()).toContain("Riesgo bajo ·");
    expect(screen.getByTestId("sensitivity-interference")).toHaveTextContent("Interferencia: Riesgo bajo ·");
    expect(drawn().map(levelOf)).toEqual(["bajo"]);
  });

  it("«sin datos» y «sin riesgo» se dicen en texto y no se dibujan", () => {
    setup([{ n: 3, x: 20, y: 20 }, { n: 2, x: 40, y: 20, band: "Ku" }], [flagged(3), flagged(2)]);
    localStorage.setItem("geotradar-collapse-vector", "false");
    render(<><QualityDashboard /><KpiBar /><VectorSynthesisPanel /><InterferenceLines /></>);
    expect(kpi()).toBe("Sin riesgo identificado");
    expect(drawn()).toHaveLength(0);
  });
});

// ─── Ajuste de claridad: textos completos (E10), nombre sin partir (E11) y leyenda de la línea (E12) ───

const brokenName = /\b(Radar|R) \d/;
/** Lee los .css (vitest no entrega el texto de los .css importados); mismo patrón que PlanCoverageChart.test. */
async function readStyles(): Promise<Record<string, string>> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string, encoding: string): string };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  const read = (file: string): string => fs.readFileSync(`${cwd}/src/styles/${file}`, "utf8");
  return { "legend.css": read("legend.css"), "panels.css": read("panels.css"), "results.css": read("results.css") };
}
const styles = await readStyles();
const cssText = (file: string): string => styles[file] ?? "";
const cssRule = (css: string, selector: string): string => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const chunk of stripped.split("}")) {
    const [head, body] = chunk.split("{");
    if (body !== undefined && head!.trim() === selector) return body;
  }
  return "";
};

describe("E11: el nombre de un radar no se parte entre dos líneas en pantalla", () => {
  it("Resultados: peor par, motivo y lista usan espacio duro dentro de «Radar n»", () => {
    setup(MIXED, [flagged(6)]);
    render(<QualityDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "Ver los 4 pares restantes" }));
    const texts = [
      within(row()!).getByTestId("results-interference-head").textContent!,
      within(row()!).getByTestId("results-interference-reason").textContent!,
      ...within(row()!).getAllByRole("listitem").map((item) => item.textContent!),
    ];
    expect(texts[0]).toBe(`Riesgo de interferencia: Riesgo alto · Radar${NBSP}6 – Radar${NBSP}5 · 10 m`);
    expect(texts[1]).toBe(`Misma banda (X); se ven entre sí y cada uno está en el sector del otro`);
    for (const text of texts) expect(text).not.toMatch(brokenName);
    expect(texts.join(" ")).toContain(`Radar${NBSP}7`);
  });

  it("el motivo que nombra a un radar también lo une", () => {
    setup([
      { n: 3, x: 20, y: 20, sector: [-30, 30] },
      { n: 2, x: 40, y: 20, sector: [-120, -60] },
    ], [flagged(3)]);
    render(<QualityDashboard />);
    const reason = within(row()!).getByTestId("results-interference-reason");
    expect(reason.textContent).toBe(`Misma banda (X); se ven entre sí y solo Radar${NBSP}2 apunta a Radar${NBSP}3`);
    expect(reason.getAttribute("title")).toBe(reason.textContent);
  });

  it("Historial: «R n» queda unido", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 3");
    const line = screen.getByTestId("history-interference");
    expect(line.textContent).toBe(`Interferencia: Riesgo alto con R${NBSP}2 (20 m)`);
    expect(line.getAttribute("title")).not.toMatch(brokenName);
  });

  it("Sensibilidad 3D: el par queda unido", () => {
    setup(LINE, [flagged(3), flagged(2)]);
    localStorage.setItem("geotradar-collapse-vector", "false");
    render(<VectorSynthesisPanel />);
    expect(screen.getByTestId("sensitivity-interference").textContent).not.toMatch(brokenName);
  });

  it("las etiquetas del hook (informe y CSV las componen aparte) conservan el espacio normal", () => {
    setup(LINE, [flagged(3)]);
    const view = renderHook(() => useInterferenceRisk()).result.current!;
    expect(view.labels).toEqual(["Radar 3", "Radar 2", "Radar 1"]);
  });
});

describe("E10: la línea de sensibilidad 3D se lee completa", () => {
  const sensitivity = (): HTMLElement => screen.getByTestId("sensitivity-interference");
  const openPanel = (): void => localStorage.setItem("geotradar-collapse-vector", "false");

  it("dice «Interferencia: <nivel> · <par> · <distancia>», igual que el peor par de Resultados", () => {
    setup(LINE, [flagged(3), flagged(2)]);
    openPanel();
    render(<><QualityDashboard /><VectorSynthesisPanel /></>);
    expect(sensitivity().textContent).toBe(`Interferencia: Riesgo alto · Radar${NBSP}3 – Radar${NBSP}2 · 20 m`);
    expect(headline()).toBe(`Riesgo de interferencia: ${sensitivity().textContent!.replace("Interferencia: ", "")}`);
    expect(sensitivity()).toHaveAttribute(
      "title",
      "Misma banda (X); se ven entre sí y cada uno está en el sector del otro",
    );
  });

  it("usa clase propia y no la de los avisos con elipsis", () => {
    setup(LINE, [flagged(3), flagged(2)]);
    openPanel();
    render(<VectorSynthesisPanel />);
    expect(sensitivity()).toHaveClass("sensitivity-interference");
    expect(sensitivity()).not.toHaveClass("panel-status");
  });

  it("panels.css: 11 px, varias líneas, sin elipsis; `.panel-status` sigue igual para los otros avisos", () => {
    const panels = cssText("panels.css");
    const own = cssRule(panels, ".sensitivity-interference");
    expect(own).toMatch(/font-size:\s*11px/);
    expect(own).toMatch(/white-space:\s*normal/);
    expect(own).toMatch(/overflow-wrap:\s*(break-word|anywhere)/);
    expect(own).not.toMatch(/text-overflow|nowrap|overflow:\s*hidden/);
    expect(cssRule(panels, ".panel-status")).toMatch(/text-overflow:\s*ellipsis/);
    expect(cssRule(panels, ".panel-status")).toMatch(/white-space:\s*nowrap/);
  });

  it("results.css: el motivo de Resultados se ajusta a varias líneas, sin elipsis", () => {
    const reason = cssRule(cssText("results.css"), ".results-interference-reason");
    expect(reason).toMatch(/white-space:\s*normal/);
    expect(reason).toMatch(/overflow-wrap:\s*(break-word|anywhere)/);
    expect(reason).not.toMatch(/text-overflow|nowrap|overflow:\s*hidden/);
    expect(cssRule(cssText("results.css"), ".results-interference-list > li")).not.toMatch(/nowrap|text-overflow/);
    expect(cssRule(cssText("results.css"), ".results-interference-head")).not.toMatch(/nowrap|text-overflow/);
  });

  it("el título y el motivo siguen en `title` aunque el texto ya no se corte", () => {
    setup(LINE, [flagged(3)]);
    render(<QualityDashboard />);
    const reason = within(row()!).getByTestId("results-interference-reason");
    expect(reason).toHaveAttribute("title", reason.textContent!);
  });
});

describe("E12: leyenda de la línea de interferencia en el visor", () => {
  const rgbOf = (hex: string): string => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    return `rgb(${r}, ${g}, ${b})`;
  };
  const legendRow = (): HTMLElement | null => screen.queryByTestId("legend-interference");
  const swatch = (level: string): HTMLElement | null => document.querySelector(`.legend-line-${level}`);
  const legend = (): HTMLElement => document.querySelector(".geotechnical-hud-legend") as HTMLElement;

  it("con líneas alto y medio muestra el título y solo esos dos niveles", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    const legendEl = legendRow()!;
    expect(legendEl).toHaveTextContent("Riesgo de interferencia");
    expect(Array.from(legendEl.querySelectorAll(".legend-interference-item")).map((node) => node.textContent))
      .toEqual(["alto", "medio"]);
    expect(swatch("alto")).not.toBeNull();
    expect(swatch("medio")).not.toBeNull();
    expect(swatch("bajo")).toBeNull();
    expect(legend().contains(legendEl)).toBe(true);
  });

  it("con 2 o más seleccionadas incluye «bajo» cuando hay un par bajo", () => {
    setup(MIXED, [flagged(6), flagged(5), flagged(7), flagged(4)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    expect(Array.from(legendRow()!.querySelectorAll(".legend-interference-item")).map((node) => node.textContent))
      .toEqual(["alto", "medio", "bajo"]);
  });

  it("la muestra usa el color exportado y la clase de su trazo; el trazo sale de LINE_STYLES", () => {
    setup(MIXED, [flagged(6), flagged(5), flagged(7), flagged(4)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    for (const level of ["alto", "medio", "bajo"] as const) {
      expect(swatch(level)!.style.color).toBe(rgbOf(INTERFERENCE_LINE_COLOR));
    }
    const css = cssText("legend.css");
    for (const level of ["alto", "medio", "bajo"] as const) {
      const rule = cssRule(css, `.compact-legend .legend-line-sample.legend-line-${level}`);
      const style = LINE_STYLES[level];
      expect(rule).toContain(`height: ${style.widthPx}px`);
      if (style.dashPx === null) expect(rule).toMatch(/background:\s*currentColor/);
      else {
        const period = style.dashPx + (style.gapPx ?? 0);
        expect(rule).toContain(`currentColor 0 ${style.dashPx}px, transparent ${style.dashPx}px ${period}px`);
      }
    }
  });

  it("legend.css: texto de 10,5 px o más y sin estilos en línea fuera del color", () => {
    const rule = cssRule(cssText("legend.css"), ".compact-legend .legend-interference");
    const size = Number(/font-size:\s*([\d.]+)px/.exec(rule)?.[1] ?? "0");
    expect(size).toBeGreaterThanOrEqual(10.5);
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    for (const node of Array.from(legendRow()!.querySelectorAll<HTMLElement>("[style]"))) {
      expect(node.getAttribute("style")).toMatch(/^color:[^;]+;?$/);
    }
  });

  it("sin líneas la leyenda no cambia (sin la fila, mismo HTML)", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    const withLines = render(<TerrainViewer showShadowOverlay />);
    legendRow()!.remove();
    const sameIds = (html: string): string => html.replace(/_r_\d+_/g, "_id_");
    const expected = sameIds(legend().innerHTML);
    withLines.unmount();
    setup([{ n: 1, x: 20, y: 20 }], [flagged(1)]);
    render(<TerrainViewer showShadowOverlay />);
    expect(legendRow()).toBeNull();
    expect(sameIds(legend().innerHTML)).toBe(expected);
  });

  it("desaparece con las líneas: LOS en vuelo y transición de terreno", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    expect(legendRow()).not.toBeNull();
    act(() => useAnalysisStore.setState({ loading: true }));
    expect(drawn()).toHaveLength(0);
    expect(legendRow()).toBeNull();
    act(() => useAnalysisStore.setState({ loading: false }));
    expect(legendRow()).not.toBeNull();
    act(() => useAnalysisStore.setState({ terrainTransitioning: true }));
    expect(legendRow()).toBeNull();
  });

  it("solo hay fila cuando se dibuja alguna línea (pares sin datos o sin riesgo no la muestran)", () => {
    setup([{ n: 3, x: 20, y: 20 }, { n: 2, x: 40, y: 20, band: "Ku" }], [flagged(3), flagged(2)]);
    render(<TerrainViewer showShadowOverlay />);
    expect(drawn()).toHaveLength(0);
    expect(legendRow()).toBeNull();
  });

  it("con la capa de calidad apagada, las líneas siguen explicadas en una leyenda propia", () => {
    setup(MIXED, [flagged(6)], ridgeGrid());
    render(<TerrainViewer />);
    expect(screen.queryByText("Incidencia superficial")).toBeNull();
    expect(legendRow()).toHaveTextContent("Riesgo de interferencia");
    expect(legendRow()!.closest(".geotechnical-hud-legend")).not.toBeNull();
  });

  it("la fila y las líneas dibujadas listan los mismos niveles, en todos los estados", () => {
    setup(MIXED, [flagged(6), flagged(5), flagged(7), flagged(4)], ridgeGrid());
    render(<TerrainViewer showShadowOverlay />);
    const drawnLevels = new Set(drawn().map(levelOf));
    const items = Array.from(legendRow()!.querySelectorAll(".legend-interference-item"));
    const legendLevels = new Set(items.map((node) => node.textContent));
    expect(legendLevels).toEqual(drawnLevels);
  });
});

// ─── G5: con 2 o más seleccionadas, cada radar usa su propio LOS individual ─────────────────────────────────────

describe("Resultados: cada seleccionada aporta su propio LOS a la pared compartida", () => {
  /** Estados de celda con solo las columnas [from, to] visibles; el resto, fuera de alcance. */
  function visibleColumns(from: number, to: number): LOSResponse {
    const base = losResult();
    const states = new Uint8Array(SIDE * SIDE).fill(LOSCellState.OUT_OF_RANGE);
    for (let rowIndex = 0; rowIndex < SIDE; rowIndex++) {
      for (let col = from; col <= to; col++) states[rowIndex * SIDE + col] = LOSCellState.VISIBLE;
    }
    return { ...base, cell_states: states };
  }

  function setupWithResults(columns: Array<[number, number]>): void {
    const specs: EntrySpec[] = [{ n: 2, x: 20, y: 20 }, { n: 1, x: 60, y: 20 }];
    const history = specs.map((spec, index) => ({ ...makeEntry(spec), result: visibleColumns(...columns[index]!) }));
    useTerrainStore.setState({
      terrainKey: KEY,
      grid: ridgeGrid(),
      metadata: { terrain_id: "t", bounds: BOUNDS, resolution: RES, grid_rows: SIDE, grid_cols: SIDE },
      loading: false,
    });
    useAnalysisStore.setState({ terrainKey: KEY, history, terrainTransitioning: false });
    expect(useAnalysisStore.getState().setHistorySelection([flagged(2), flagged(1)])).toBe(true);
  }

  it("celdas visibles disjuntas y una cresta de por medio: «Sin riesgo identificado», sin pared en común", () => {
    setupWithResults([[0, 9], [30, 39]]);
    render(<QualityDashboard />);
    expect(headline()).toContain("Sin riesgo identificado");
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "hay terreno entre las antenas y no ven pared en común",
    );
  });

  it("control: con celdas visibles en común el mismo mundo da «Riesgo bajo» con las hectáreas", () => {
    setupWithResults([[0, 9], [0, 9]]);
    render(<QualityDashboard />);
    expect(headline()).toContain("Riesgo bajo");
    expect(within(row()!).getByTestId("results-interference-reason")).toHaveTextContent(
      "comparten 0.16 ha de pared visible",
    );
  });
});

// ─── Cierre de la lente delta: E16 (entrada sin `radars`) y brechas D1, D2, D3, D4 y D9 ───

const stNow = () => useAnalysisStore.getState();

/** Una entrada del historial con snapshot parcial (sin `radars`): fixtures y datos viejos pueden traerla. */
function partialEntry(n: number, x: number, y: number): HistoryEntry {
  const entry = makeEntry({ n, x, y });
  const snapshot = { terrainKey: KEY, analysisId: `a${n}`, sourceAnalysisIds: [`a${n}`], generation: n };
  return { ...entry, snapshot: snapshot as unknown as AnalysisSnapshot };
}

describe("E16: una entrada del historial con snapshot sin `radars` no rompe la pantalla", () => {
  const withPartial = (selected: string[]): void => {
    setup(LINE, selected);
    act(() => useAnalysisStore.setState({ history: [...stNow().history, partialEntry(9, 30, 20)] }));
  };

  it("Resultados y barra de cifras renderizan sin lanzar, con la entrada sin seleccionar", () => {
    withPartial([flagged(3)]);
    expect(() => render(<><QualityDashboard /><KpiBar /></>)).not.toThrow();
    expect(headline()).toBe(nb("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m"));
    expect(kpi()).toBe("Riesgo alto");
  });

  it("su par sale «Sin datos» (sin haz que comparar), con la distancia de la posición de la entrada", () => {
    withPartial([flagged(3)]);
    render(<QualityDashboard />);
    fireEvent.click(within(row()!).getByRole("button", { name: "Ver los 2 pares restantes" }));
    const partial = within(row()!).getAllByRole("listitem").find((item) => item.textContent!.includes("Radar\u00a04"));
    expect(partial!.textContent).toBe(nb("Radar 3 – Radar 4 · Sin datos · 10 m"));
    expect(partial).toHaveAttribute("title", "Análisis anterior a esta versión: vuelve a calcularlo");
  });

  it("el historial no lanza con el detalle cerrado ni con el de una vecina completa abierto", () => {
    withPartial([flagged(3)]);
    expect(() => render(<AnalysisHistory />)).not.toThrow();
    expect(historyLines()).toEqual([]);
    // La línea de interferencia de R 3 lee a la entrada parcial (historySource): no lanza.
    expect(() => openDetail("R 3")).not.toThrow();
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 2 (20 m)")]);
    // Abrir el detalle de la propia entrada parcial lo hace lanzar la línea de escaneo, anterior a esta función
    // (AnalysisHistory.tsx:67, `snapshot?.radars[0]`); queda fuera de la allowlist y se informa aparte.
  });

  it("con la entrada parcial como única vecina el par es «Sin datos», no «Sin riesgo»", () => {
    setup([{ n: 1, x: 20, y: 20 }], [flagged(1)]);
    act(() => useAnalysisStore.setState({ history: [...stNow().history, partialEntry(9, 40, 20)] }));
    render(<><QualityDashboard /><KpiBar /></>);
    expect(headline()).toBe(nb("Riesgo de interferencia: Sin datos · Radar 1 – Radar 2 · 20 m"));
    expect(kpi()).toBe("Sin datos");
  });
});

describe("D1: el alcance «anchor» exige la misma carga del terreno, no solo el mismo terrain_id", () => {
  const withStale = (): void => {
    setup(LINE, [flagged(3)]);
    const stale: HistoryEntry = { ...makeEntry({ n: 9, x: 30, y: 20 }), terrain_epoch: 0 };
    act(() => useAnalysisStore.setState({ history: [...stNow().history, stale] }));
  };

  it("en el hook, una entrada del mismo terrain_id y otra época no entra en los pares", () => {
    withStale();
    const view = renderHook(() => useInterferenceRisk()).result.current!;
    expect(view.labels).toEqual(["Radar 3", "Radar 2", "Radar 1"]);
    expect(view.assessment.pairs).toHaveLength(2);
  });

  it("en Resultados el alcance cuenta 2 entradas, no 3", () => {
    withStale();
    render(<QualityDashboard />);
    expect(within(row()!).getByTestId("results-interference-scope")).toHaveTextContent(
      "Frente a las otras 2 entradas del historial, seleccionadas o no",
    );
  });

  it("en el historial la línea de una entrada no la compara con la de otra época", () => {
    withStale();
    render(<AnalysisHistory />);
    openDetail("R 2");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 3 (20 m)")]);
  });
});

describe("D2: con varios análisis del mismo modelo cada radar conserva su analysisId", () => {
  /** Tres análisis del MISMO modelo, en posiciones distintas. */
  function setupSameModel(selected: string[]): void {
    setup(LINE, []);
    const sameModel = stNow().history.map((entry) => {
      const radar = { ...entry.snapshot!.radars[0]!, radarId: "mismo-modelo", radarModelId: "mismo-modelo" };
      return { ...entry, radarId: "mismo-modelo", snapshot: { ...entry.snapshot!, radars: [radar] } };
    });
    act(() => useAnalysisStore.setState({ history: sameModel }));
    act(() => { expect(stNow().setHistorySelection(selected)).toBe(true); });
  }

  it("2 seleccionadas del mismo modelo: las claves son sus analysisId y hay una línea con nombre propio", () => {
    setupSameModel([flagged(3), flagged(2)]);
    const view = renderHook(() => useInterferenceRisk()).result.current!;
    expect(view.keys).toEqual(["a3", "a2"]);
    render(<InterferenceLines />);
    expect(drawn().map((node) => node.dataset.name)).toEqual(["interference-line-alto-a3-a2"]);
  });

  it("3 seleccionadas del mismo modelo: tres líneas con tres nombres distintos y sin aviso de claves repetidas", () => {
    setupSameModel([flagged(3), flagged(2), flagged(1)]);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const view = renderHook(() => useInterferenceRisk()).result.current!;
    render(<><QualityDashboard /><InterferenceLines /></>);
    fireEvent.click(screen.getByRole("button", { name: "Ver los 2 pares restantes" }));
    const warnings = error.mock.calls.map((call) => String(call[0]));
    error.mockRestore();
    expect(view.keys).toEqual(["a3", "a2", "a1"]);
    const names = drawn().map((node) => node.dataset.name);
    expect(names).toHaveLength(3);
    expect(new Set(names)).toEqual(new Set([
      "interference-line-alto-a3-a2",
      "interference-line-alto-a3-a1",
      "interference-line-alto-a2-a1",
    ]));
    expect(warnings.filter((text) => /same key|unique "key"|duplicate key/i.test(text))).toEqual([]);
  });
});

describe("D3: la línea abierta del historial se recalcula si cambia otra entrada", () => {
  it("una entrada vecina reemplazada sin cambiar el índice ni el largo cambia el par que se muestra", () => {
    setup(LINE, [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 1");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 2 (20 m)")]);
    const [first, , third] = stNow().history;
    act(() => useAnalysisStore.setState({ history: [first!, makeEntry({ n: 9, x: 50, y: 20 }), third!] }));
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 9 (10 m)")]);
  });

  it("y si la vecina reemplazada cambia de banda, el nivel cambia aunque la distancia sea la misma", () => {
    setup(LINE.slice(0, 2), [flagged(3)]);
    render(<AnalysisHistory />);
    openDetail("R 3");
    expect(historyLines()).toEqual([nb("Interferencia: Riesgo alto con R 2 (20 m)")]);
    const [first] = stNow().history;
    act(() => useAnalysisStore.setState({ history: [first!, makeEntry({ n: 2, x: 40, y: 20, band: "Ku" })] }));
    expect(historyLines()).toEqual([nb("Interferencia: Sin riesgo identificado con R 2 (20 m)")]);
  });
});

describe("D4: la lista desplegada de Resultados se cierra al cambiar de vista", () => {
  it("al cambiar la selección y volver, la lista regresa cerrada", () => {
    setup(LINE, [flagged(3), flagged(2), flagged(1)]);
    render(<QualityDashboard />);
    fireEvent.click(within(row()!).getByRole("button", { name: "Ver los 2 pares restantes" }));
    expect(within(row()!).getAllByRole("listitem")).toHaveLength(2);
    act(() => { stNow().setHistorySelection([flagged(3)]); });
    expect(within(row()!).queryAllByRole("listitem")).toHaveLength(0);
    act(() => { stNow().setHistorySelection([flagged(3), flagged(2), flagged(1)]); });
    expect(within(row()!).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(row()!).getByRole("button", { name: "Ver los 2 pares restantes" }))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("mientras la vista no cambia (otra posición del radar, otra métrica) sigue abierta", () => {
    setup(LINE, [flagged(3), flagged(2), flagged(1)]);
    render(<QualityDashboard />);
    fireEvent.click(within(row()!).getByRole("button", { name: "Ver los 2 pares restantes" }));
    act(() => useAnalysisStore.setState({ radarPosition: { x: 10, y: 10, z: 2 } }));
    act(() => useVectorStore.setState({ visualizationMode: "SENSITIVITY" }));
    expect(within(row()!).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("D9: el select «Banda» se deshabilita en la transición de terreno, como el resto del formulario", () => {
  it("habilitado en reposo, deshabilitado en la transición y vuelve a habilitarse", () => {
    localStorage.removeItem(CUSTOM_RADARS_STORAGE_KEY);
    localStorage.setItem("geotradar-collapse-radar-params", "true");
    useAnalysisStore.setState({ radars: getRadarCatalog(), selectedRadarId: null, error: null });
    render(<RadarControls />);
    fireEvent.click(screen.getByRole("button", { name: "Radar personalizado" }));
    const form = screen.getByRole("group", { name: "Nuevo radar personalizado" });
    const band = (): HTMLSelectElement => within(form).getByLabelText("Banda") as HTMLSelectElement;
    const name = (): HTMLInputElement => within(form).getByLabelText(/^Nombre/) as HTMLInputElement;
    expect([band().disabled, name().disabled]).toEqual([false, false]);
    act(() => useAnalysisStore.setState({ terrainTransitioning: true }));
    expect([band().disabled, name().disabled]).toEqual([true, true]);
    act(() => useAnalysisStore.setState({ terrainTransitioning: false }));
    expect(band().disabled).toBe(false);
  });
});

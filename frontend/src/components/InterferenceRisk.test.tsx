/**
 * Riesgo de interferencia en pantalla (B1): hook `useInterferenceRisk`, fila de «Resultados», ítem de la barra de
 * cifras y campo «Banda» del perfil personalizado. Una sola fuente (`useGlobalQuality`): las superficies muestran el
 * mismo nivel para el mismo estado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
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
import { resetInterferenceCacheForTests } from "../utils/interference";
import { getRadarCatalog } from "../services/api";
import { CUSTOM_RADARS_STORAGE_KEY } from "../services/customRadars";
import { LOSCellState } from "../types/api";
import type { AnalysisSnapshot, LOSResponse, RadarBand } from "../types/api";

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
  useVectorStore.setState({ visualizationMode: "QUALITY" });
  useQualityPolicyStore.setState({ policy: { ...DEFAULT_QUALITY_POLICY } });
});

describe("Resultados: aviso de interferencia con 1 entrada seleccionada", () => {
  it("compara la seleccionada contra las demás del historial y nombra primero el ancla", () => {
    setup(LINE, [flagged(3)]);
    render(<QualityDashboard />);
    expect(headline()).toBe("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m");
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
    expect(headline()).toBe("Riesgo de interferencia: Riesgo alto · Radar 1 – Radar 2 · 20 m");
    fireEvent.click(screen.getByRole("button", { name: "Ver el par restante" }));
    expect(within(row()!).getByLabelText(/^Radar 1 – Radar 3 · Riesgo alto · 40 m/)).toBeInTheDocument();
  });

  it("en «medio» el motivo nombra al radar que apunta, aunque sea el segundo del par", () => {
    setup([
      { n: 3, x: 20, y: 20, sector: [-30, 30] },
      { n: 2, x: 40, y: 20, sector: [-120, -60] },
    ], [flagged(3)]);
    render(<QualityDashboard />);
    expect(headline()).toBe("Riesgo de interferencia: Riesgo medio · Radar 3 – Radar 2 · 20 m");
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
    expect(headline()).toBe("Riesgo de interferencia: Riesgo alto · Radar 10 – Radar 1 · 66 m");
    const toggle = screen.getByRole("button", { name: "Ver los 8 pares restantes" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(row()!).queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.click(toggle);
    const hidden = screen.getByRole("button", { name: "Ocultar" });
    expect(hidden).toHaveAttribute("aria-expanded", "true");
    const lines = within(row()!).getAllByRole("listitem");
    expect(lines).toHaveLength(8);
    for (const line of lines) {
      expect(line.textContent).toMatch(/^Radar 10 – Radar \d+ · Sin riesgo identificado · \d+ m$/);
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
    expect(headline()).toBe("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 1 · 40 m");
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
    expect(headline()).toBe("Riesgo de interferencia: Sin datos · Radar 2 – Radar 1 · 40 m");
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
    expect(headline()).toBe("Riesgo de interferencia: Riesgo alto · Radar 3 – Radar 2 · 20 m");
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MultiRadarPanel } from "./MultiRadarPanel";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { useVectorStore } from "../store/vectorStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { LOSCellState } from "../types/api";
import type { DTMMetadata, LOSResponse, RadarConfig } from "../types/api";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";

const terrainKey = { terrain_id: "synthetic", epoch: 1 };
const metadata: DTMMetadata = {
  terrain_id: terrainKey.terrain_id,
  bounds: { min_x: 0, max_x: 2, min_y: 0, max_y: 2, min_z: 0, max_z: 0 },
  resolution: 2,
  grid_rows: 2,
  grid_cols: 2,
};
const profile: RadarConfig = {
  model_id: "test-radar",
  display_name: "Radar de prueba",
  manufacturer: "Prueba",
  min_range_m: 0,
  max_range_m: 100,
  h_beam_width_deg: 360,
  v_beam_width_deg: 180,
  elevation_min_deg: -90,
  elevation_max_deg: 90,
  scan_pattern: "SAR360",
  azimuth_range_deg: null,
};
const radar = {
  id: "radar-1",
  modelId: profile.model_id,
  position: { x: 0, y: 0, z: 1 },
  color: "#fff",
};
const radar2 = { ...radar, id: "radar-2", position: { ...radar.position, x: 2 } };

function result(states: number[], incidence: number[], visibility: number | null, completeness: number | null): LOSResponse {
  return {
    shadow_grid: [[false, false], [false, false]],
    cell_states: Uint8Array.from(states),
    flat_quality_grid: Float32Array.from(incidence),
    quality_model: "geometric-v2",
    grid_rows: metadata.grid_rows,
    grid_cols: metadata.grid_cols,
    resolution: metadata.resolution,
    coverage_polygon: [],
    coverage_pct: visibility,
    completeness_pct: completeness,
    visible_area_m2: 0,
    shadow_zones: [],
  };
}

function publishResults(entries: Array<typeof radar & { result: LOSResponse }>, union: LOSResponse) {
  useAnalysisStore.setState({
    deployedRadars: entries,
    unifiedLos: union,
    losResult: union,
    activeSnapshot: {
      terrainKey,
      generation: 1,
      analysisId: null,
      sourceAnalysisIds: [],
      radars: entries.map((entry) => ({
        radarId: entry.id,
        radarModelId: entry.modelId,
        position: entry.position,
        overrides: {
          rangeMin: null, rangeMax: null, elMin: null, elMax: null, azCenter: null, azWidth: null,
        },
      })),
    },
  });
}

function renderPanel() {
  const onAutoAnalyzeChange = vi.fn();
  render(<MultiRadarPanel autoAnalyze={true} onAutoAnalyzeChange={onAutoAnalyzeChange} />);
  return onAutoAnalyzeChange;
}

const initialAnalysis = useAnalysisStore.getInitialState();
beforeEach(() => {
  localStorage.clear();
  useAnalysisStore.setState({ ...initialAnalysis, radars: [profile], terrainKey });
  useTerrainStore.setState({ metadata, grid: [[0, 0], [0, 0]], loading: false, terrainKey });
  useQualityPolicyStore.setState({ policy: DEFAULT_QUALITY_POLICY });
});

afterEach(() => vi.restoreAllMocks());

describe("Red de radares", () => {
  it("exige un modelo y una posición y agrega, quita y vacía las ubicaciones actuales", () => {
    const setAutoAnalyze = renderPanel();
    const add = screen.getByRole("button", { name: "Agregar a la red" });
    const run = screen.getByRole("button", { name: "Calcular red" });
    expect(add).toBeDisabled();
    expect(run).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Calcular al ubicar" }));
    expect(setAutoAnalyze).toHaveBeenCalledWith(false);

    act(() => useAnalysisStore.setState({ selectedRadarId: profile.model_id, radarPosition: radar.position }));
    fireEvent.click(add);
    act(() => useAnalysisStore.setState({ radarPosition: radar2.position }));
    fireEvent.click(add);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(run).toBeEnabled();
    expect(screen.getByText("Radar 1 · Radar de prueba")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Quitar radar 1" }));
    expect(useAnalysisStore.getState().deployedRadars).toMatchObject([{ position: radar2.position }]);
    expect(add).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Vaciar red" }));
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(run).toBeDisabled();
  });

  it("calcula sobre el terreno activo y conserva el control para cancelar", () => {
    useVectorStore.setState({ visualizationMode: "SENSITIVITY" });
    const run = vi.fn(async () => {
      useAnalysisStore.setState({ multiLoading: true });
    });
    const cancel = vi.fn(() => useAnalysisStore.setState({ multiLoading: false }));
    useAnalysisStore.setState({ deployedRadars: [radar], runMultiAnalysis: run, cancelAnalysis: cancel });
    renderPanel();

    const runButton = screen.getByRole("button", { name: "Calcular red" });
    runButton.focus();
    fireEvent.click(runButton);
    expect(run).toHaveBeenCalledWith(terrainKey.terrain_id);
    expect(useVectorStore.getState().visualizationMode).toBe("QUALITY");
    expect(screen.getByRole("status")).toHaveTextContent("Calculando cobertura de la red");
    expect(screen.getByRole("button", { name: "Vaciar red" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Agregar a la red" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Quitar radar 1" })).toBeDisabled();

    const cancelButton = screen.getByRole("button", { name: "Cancelar cálculo de red" });
    expect(cancelButton).toHaveFocus();
    fireEvent.click(cancelButton);
    expect(cancel).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Calcular red" })).toBeEnabled();
  });

  it("presenta incidencia sobre el objetivo común y calcula la unión con sus propias celdas", () => {
    const { VISIBLE, SHADOW, UNKNOWN_RAY } = LOSCellState;
    const first = result([VISIBLE, VISIBLE, SHADOW, UNKNOWN_RAY], [0.2, 0.4, -1, -1], 50, 75);
    const second = result([SHADOW, SHADOW, VISIBLE, VISIBLE], [-1, -1, 0.7, 0.9], 50, 100);
    const union = result([VISIBLE, VISIBLE, VISIBLE, VISIBLE], [0.2, 0.4, 0.7, 0.9], 100, 100);
    publishResults([{ ...radar, result: first }, { ...radar2, result: second }], union);
    renderPanel();

    const [firstCard, secondCard] = screen.getAllByRole("listitem");
    expect(within(firstCard!).getByText("25.0%")).toBeVisible();
    expect(within(firstCard!).getByText("50.0%")).toBeVisible();
    expect(within(firstCard!).getByText("75.0%")).toBeVisible();
    expect(within(secondCard!).getAllByText("50.0%")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Red (unión)" })).toBeVisible();
    expect(screen.getByText("75.0%", { selector: ".network-union dd" })).toBeVisible();

    act(() => useTerrainStore.setState({ terrainKey: { ...terrainKey, epoch: 2 } }));
    expect(screen.queryByRole("heading", { name: "Red (unión)" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Red sin calcular");
  });

  it("presenta sin datos cuando las métricas de un resultado legado no están disponibles", () => {
    const noData = { ...result([], [], null, null), quality_model: undefined };
    publishResults([{ ...radar, result: noData }], noData);
    renderPanel();

    expect(screen.getAllByText("Sin datos")).toHaveLength(6);
    expect(screen.queryByText(/NaN|Infinity|0\.0%/)).not.toBeInTheDocument();
  });
});

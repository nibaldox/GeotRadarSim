/**
 * App — aviso «Terreno con huecos» (D7-1): se calcula de la grilla activa del terrainStore.
 * Grillas sintéticas; R3F y el visor se simulan porque jsdom no tiene WebGL.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

vi.mock("@react-three/fiber", () => ({
  Canvas: ({ children }: { children: React.ReactNode }) => <div data-testid="r3f-canvas-mock">{children}</div>,
  useThree: () => ({ camera: { position: { set: vi.fn() }, lookAt: vi.fn(), updateProjectionMatrix: vi.fn() } }),
}));
vi.mock("@react-three/drei", () => ({
  OrbitControls: () => null,
  GizmoHelper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  GizmoViewport: () => null,
}));
vi.mock("../components/TerrainViewer", () => ({ TerrainViewer: () => <div data-testid="terrain-viewer-mock" /> }));

import App from "../App";
import { useTerrainStore } from "../store/terrainStore";
import { useAnalysisStore } from "../store/analysisStore";

const NO_DATA = Number.NaN;

function makeGrid(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => r + c));
}

function fillBlock(grid: number[][], row0: number, col0: number, rows: number, cols: number): void {
  for (let r = row0; r < row0 + rows; r++) {
    for (let c = col0; c < col0 + cols; c++) {
      grid[r]![c] = NO_DATA;
    }
  }
}

function seedGrid(grid: number[][]): void {
  act(() => {
    useTerrainStore.setState({ grid });
  });
}

function holesNotice(): HTMLElement | null {
  return screen.queryByText(/^Terreno con huecos:/);
}

/** Other panels also expose `role="status"`: the holes line is the one that starts with its fixed prefix. */
function statusNotice(): HTMLElement {
  const notice = screen.getByText(/^Terreno con huecos:/);
  expect(notice).toHaveAttribute("role", "status");
  return notice;
}

beforeEach(() => {
  useTerrainStore.setState({
    metadata: null, grid: null, loading: false, error: null, terrainKey: null, terrainEpoch: 0,
    preferredResolution: 1.0, uploadPreview: null, uploadPreviewLoading: false, uploadPreviewError: null,
  });
  useAnalysisStore.setState({
    terrainKey: null, terrainTransitioning: false, losResult: null, history: [], error: null,
  });
});

describe("App — aviso «Terreno con huecos»", () => {
  it("shows the exact text with role status for an interior hole", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 6, 9, 9);
    useTerrainStore.setState({ grid });
    render(<App />);
    const notice = statusNotice();
    expect(notice).toHaveTextContent(
      "Terreno con huecos: 81 nodos sin dato dentro del contorno (18,4 %). "
      + "Se ven oscuros y quedan fuera del análisis.",
    );
    expect(notice.textContent).toBe(
      "Terreno con huecos: 81 nodos sin dato dentro del contorno (18,4 %). "
      + "Se ven oscuros y quedan fuera del análisis.",
    );
  });

  it("places the notice after the import resolution control and before the error", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 6, 9, 9);
    useTerrainStore.setState({ grid, error: "falló algo" });
    render(<App />);
    const resolution = screen.getByLabelText(/Resolución de importación/i);
    const notice = statusNotice();
    const error = screen.getByRole("alert");
    expect(resolution.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("uses es-CL thousands separators without depending on ICU", () => {
    const grid = makeGrid(100, 100);
    fillBlock(grid, 20, 20, 40, 40);
    useTerrainStore.setState({ grid });
    render(<App />);
    expect(statusNotice()).toHaveTextContent("1.600 nodos sin dato dentro del contorno (16,0 %)");
  });

  it("shows nothing when the only NaN are on the border", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 0, 0, 3, 21);
    fillBlock(grid, 10, 0, 2, 1);
    useTerrainStore.setState({ grid });
    render(<App />);
    expect(holesNotice()).not.toBeInTheDocument();
  });

  it("shows nothing without a grid", () => {
    render(<App />);
    expect(holesNotice()).not.toBeInTheDocument();
  });

  it("uses the singular for one node", () => {
    const grid = makeGrid(21, 21);
    grid[10]![10] = NO_DATA;
    useTerrainStore.setState({ grid });
    render(<App />);
    expect(statusNotice()).toHaveTextContent(
      "Terreno con huecos: 1 nodo sin dato dentro del contorno (0,2 %). Se ven oscuros y quedan fuera del análisis.",
    );
  });

  it("shows «< 0,1» when the share is above 0 and below 0.05 %", () => {
    const grid = makeGrid(201, 201);
    fillBlock(grid, 100, 100, 1, 2);
    useTerrainStore.setState({ grid });
    render(<App />);
    expect(statusNotice()).toHaveTextContent(
      "Terreno con huecos: 2 nodos sin dato dentro del contorno (< 0,1 %).",
    );
  });

  it("removes the line when a new grid has no interior holes, and brings it back for another", () => {
    const holed = makeGrid(21, 21);
    fillBlock(holed, 6, 6, 9, 9);
    useTerrainStore.setState({ grid: holed });
    render(<App />);
    expect(holesNotice()).toBeInTheDocument();
    seedGrid(makeGrid(21, 21));
    expect(holesNotice()).not.toBeInTheDocument();
    const other = makeGrid(21, 21);
    fillBlock(other, 3, 3, 2, 2);
    seedGrid(other);
    expect(statusNotice()).toHaveTextContent("4 nodos sin dato dentro del contorno (0,9 %)");
  });

  it("leaves the terrain summary untouched", () => {
    const grid = makeGrid(21, 21);
    fillBlock(grid, 6, 6, 9, 9);
    useTerrainStore.setState({
      grid,
      metadata: {
        terrain_id: "t-holes",
        bounds: { min_x: 0, min_y: 0, min_z: 0, max_x: 20, max_y: 20, max_z: 40 },
        resolution: 1,
        grid_rows: 21,
        grid_cols: 21,
      },
    });
    render(<App />);
    expect(screen.getByText("21 × 21 · 1 m")).toBeInTheDocument();
  });
});

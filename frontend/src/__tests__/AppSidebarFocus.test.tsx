/**
 * M2 · consola: al ocultar el panel el foco pasa a «Mostrar panel» (el botón de ocultar queda dentro del `aside`
 * `inert`) y al mostrarlo vuelve a «Ocultar panel»; no se toca si el foco ya está en otro control ni al montar.
 * R3F y el visor se simulan porque jsdom no tiene WebGL. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
vi.mock("../services/api", () => ({
  listRadars: vi.fn(async () => []),
  getRadar: vi.fn(),
  loadSampleTerrain: vi.fn(),
  getTerrainGrid: vi.fn(),
  uploadDXF: vi.fn(),
  uploadSTL: vi.fn(),
  previewTerrainBounds: vi.fn(),
  activateTerrain: vi.fn(),
  releaseTerrain: vi.fn(),
  runLOSAnalysis: vi.fn(),
  getLOSJob: vi.fn(),
  exportPDF: vi.fn(),
  exportCSV: vi.fn(),
}));

import App from "../App";
import { useSidebarTabStore } from "../store/sidebarTabStore";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";

const active = (): Element | null => document.activeElement;
const hideButton = (): HTMLElement => screen.getByRole("button", { name: "Ocultar panel" });
const showButton = (): HTMLElement => screen.getByRole("button", { name: "Mostrar panel" });
const aside = (container: HTMLElement): HTMLElement => container.querySelector("aside.sidebar") as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  usePlanStore.getState().clearPlan();
  useSidebarTabStore.setState({ tab: "analisis" });
  useTerrainStore.setState({ metadata: null, grid: null, loading: false, error: null, terrainKey: null });
  useAnalysisStore.setState({ loading: false, multiLoading: false, error: null, history: [] });
});
afterEach(() => {
  cleanup();
  usePlanStore.getState().clearPlan();
  localStorage.clear();
});

describe("M2 · consola: foco al ocultar y al mostrar", () => {
  it("al montar, la app no enfoca ninguno de los dos botones", () => {
    render(<App />);
    expect(active()).toBe(document.body);
  });

  it("Enter sobre «Ocultar panel»: el foco pasa a «Mostrar panel»", async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    await user.click(hideButton());
    expect(aside(container)).toHaveAttribute("inert");
    expect(active()).toBe(showButton());
  });

  it("Enter sobre «Mostrar panel»: el foco vuelve a «Ocultar panel» dentro del aside ya no inerte", async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    await user.click(hideButton());
    await user.keyboard("{Enter}");
    expect(aside(container)).not.toHaveAttribute("inert");
    expect(screen.queryByRole("button", { name: "Mostrar panel" })).toBeNull();
    expect(active()).toBe(hideButton());
  });

  it("ocurre también cuando el foco ya había caído a <body> antes del efecto", () => {
    const { container } = render(<App />);
    const hide = hideButton();
    act(() => hide.focus());
    // Dentro de `act` el render espera al final: el foco ya es <body> cuando corre el efecto de la consola.
    act(() => {
      hide.click();
      hide.blur();
    });
    expect(aside(container)).toHaveAttribute("inert");
    expect(active()).toBe(showButton());
  });

  it("con el foco ya en otro control, ocultar y mostrar no se lo quitan", () => {
    const { container } = render(<App />);
    const outside = document.createElement("button");
    outside.textContent = "Fuera de la consola";
    document.body.appendChild(outside);
    outside.focus();
    act(() => hideButton().click());
    expect(aside(container)).toHaveAttribute("inert");
    expect(active()).toBe(outside);
    act(() => showButton().click());
    expect(aside(container)).not.toHaveAttribute("inert");
    expect(active()).toBe(outside);
    outside.remove();
  });

  it("ocultar y mostrar varias veces seguidas mantiene el foco en el botón que queda a la vista", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(hideButton());
    expect(active()).toBe(showButton());
    await user.keyboard("{Enter}");
    expect(active()).toBe(hideButton());
    await user.keyboard("{Enter}");
    expect(active()).toBe(showButton());
  });
});

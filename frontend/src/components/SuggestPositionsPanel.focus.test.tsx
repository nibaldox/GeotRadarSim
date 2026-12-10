/**
 * M2 · «Sugerir ubicación»: la confirmación «Continuar» (`role="alertdialog"`) gestiona el foco del teclado como las
 * demás confirmaciones en línea: foco a «Continuar» al abrir, Escape cancela y, al cerrar (cancelar, confirmar y
 * terminar la corrida, o cerrarse por un cambio externo), el foco vuelve a «Calcular sugerencia». Mismo arnés que
 * `SuggestPositionsPanel.u6.test.tsx`; el optimizador es un doble que espera una compuerta. Solo datos sintéticos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../services/api", () => ({
  listRadars: vi.fn(), runLOSAnalysis: vi.fn(), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn(),
  runSensitivityAnalysis: vi.fn(), cancelSensitivityAnalysis: vi.fn(), releaseSensitivityJob: vi.fn(),
  generateSynthetic: vi.fn(), getTerrainGrid: vi.fn(), activateTerrain: vi.fn(), releaseTerrain: vi.fn(),
  uploadDXF: vi.fn(), uploadSTL: vi.fn(), previewTerrainBounds: vi.fn(), exportPDF: vi.fn(), exportCSV: vi.fn(),
}));

import { useAnalysisStore } from "../store/analysisStore";
import { useAoiStore } from "../store/aoiStore";
import { useQualityPolicyStore } from "../store/qualityPolicyStore";
import { useTerrainStore } from "../store/terrainStore";
import { setOptimizerRunnerForTests } from "../placement/suggestPositions";
import { drive, installFakeApi, loadProfiles, loadTerrain, resetStores } from "../placement/placement.testSupport";
import { SuggestPositionsPanel } from "./SuggestPositionsPanel";

const O = { x: 350_000.5, y: 6_400_000.25 };
const SUGGEST_HEADER = '[data-section="suggest"] .cs-section-toggle';
let runs = 0;
let release: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetStores();
  useAoiStore.getState().clear();
  useQualityPolicyStore.getState().resetPolicy();
  installFakeApi();
  localStorage.setItem("geotradar-collapse-suggest", "false");
  runs = 0;
  // El optimizador falso cuenta las corridas y espera la compuerta; termina como cancelado.
  setOptimizerRunnerForTests({
    available: () => true,
    runner: async () => {
      runs++;
      await new Promise<void>((resolve) => { release = resolve; });
      return { status: "cancelled" };
    },
  });
});
afterEach(() => {
  cleanup();
  setOptimizerRunnerForTests(null);
  resetStores();
  vi.useRealTimers();
});

const key = () => useTerrainStore.getState().terrainKey!;
const active = (): Element | null => document.activeElement;
const calculate = (): HTMLElement => screen.getByRole("button", { name: "Calcular sugerencia" });
const square = (x0 = 80, y0 = 40, s = 40) => ({
  polygon: {
    vertices: [
      { x: O.x + x0, y: O.y + y0 }, { x: O.x + x0 + s, y: O.y + y0 },
      { x: O.x + x0 + s, y: O.y + y0 + s }, { x: O.x + x0, y: O.y + y0 + s },
    ],
  },
  terrainKey: { ...key() },
});

/** Terreno y perfil listos, historial lleno (la sugerencia debe pedir confirmación) y el panel a la vista. */
async function readyWithConfirmation() {
  await drive(loadTerrain(200, 120, 2));
  await loadProfiles();
  useAnalysisStore.getState().selectRadar("perfil-a");
  for (let i = 0; i < 10; i++) {
    useAnalysisStore.getState().setRadarPosition({ x: O.x + 20 + 5 * i, y: O.y + 40, z: 112 });
    await drive(useAnalysisStore.getState().runAnalysisAndWait(key().terrain_id));
  }
  // Los relojes falsos solo sirven para preparar el historial; `user-event` espera con relojes reales.
  vi.useRealTimers();
  const user = userEvent.setup();
  render(<SuggestPositionsPanel />);
  await user.click(calculate());
  expect(screen.getByRole("alertdialog", { name: "Confirmar la sugerencia" })).toBeTruthy();
  return user;
}
const continuar = (): HTMLElement => screen.getByRole("button", { name: "Continuar" });

describe("M2 · «Continuar» de «Sugerir ubicación»: foco y teclado", () => {
  it("al abrir, el foco va a «Continuar»", async () => {
    await readyWithConfirmation();
    expect(active()).toBe(continuar());
  });

  it("Escape cancela sin correr nada y el foco vuelve a «Calcular sugerencia»", async () => {
    const user = await readyWithConfirmation();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(runs).toBe(0);
    expect(active()).toBe(calculate());
  });

  it("Escape no se propaga a otros oyentes cuando cancela", async () => {
    const user = await readyWithConfirmation();
    const seen: string[] = [];
    const onKey = (event: KeyboardEvent): void => { seen.push(event.key); };
    window.addEventListener("keydown", onKey);
    await user.keyboard("a{Escape}");
    window.removeEventListener("keydown", onKey);
    expect(seen).toEqual(["a"]);
  });

  it("Enter sobre «Cancelar» cancela y el foco vuelve a «Calcular sugerencia»", async () => {
    const user = await readyWithConfirmation();
    await user.tab();
    expect(active()).toBe(screen.getByRole("button", { name: "Cancelar" }));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(runs).toBe(0);
    expect(active()).toBe(calculate());
  });

  it("Enter sobre «Continuar» corre; al terminar la corrida el foco vuelve a «Calcular sugerencia»", async () => {
    const user = await readyWithConfirmation();
    await user.keyboard("{Enter}");
    await act(async () => { await Promise.resolve(); });
    expect(runs).toBe(1);
    expect(screen.getByRole("button", { name: "Detener" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Calcular sugerencia" })).toBeNull();
    await act(async () => { release(); await Promise.resolve(); });
    expect(screen.queryByRole("button", { name: "Detener" })).toBeNull();
    expect(active()).toBe(calculate());
  });

  it("si el usuario mueve el foco mientras corre, al terminar no se lo quitan", async () => {
    const user = await readyWithConfirmation();
    await user.keyboard("{Enter}");
    await act(async () => { await Promise.resolve(); });
    const header = document.querySelector<HTMLElement>(SUGGEST_HEADER)!;
    act(() => header.focus());
    await act(async () => { release(); await Promise.resolve(); });
    expect(active()).toBe(header);
  });

  it("si la confirmación se cierra porque cambió el área, el foco vuelve a «Calcular sugerencia»", async () => {
    await drive(loadTerrain(200, 120, 2));
    await loadProfiles();
    useAnalysisStore.getState().selectRadar("perfil-a");
    for (let i = 0; i < 10; i++) {
      useAnalysisStore.getState().setRadarPosition({ x: O.x + 20 + 5 * i, y: O.y + 40, z: 112 });
      await drive(useAnalysisStore.getState().runAnalysisAndWait(key().terrain_id));
    }
    useAoiStore.setState(square());
    render(<SuggestPositionsPanel />);
    await act(async () => { fireEvent.click(calculate()); });
    expect(active()).toBe(continuar());
    act(() => useAoiStore.setState(square(20)));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(runs).toBe(0);
    expect(active()).toBe(calculate());
  });

  it("si «Calcular sugerencia» queda deshabilitada, el foco va al encabezado de «Sugerir ubicación»", async () => {
    const user = await readyWithConfirmation();
    act(() => useAnalysisStore.setState({ selectedRadarId: null }));
    expect(screen.getByRole("alertdialog", { name: "Confirmar la sugerencia" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calculate()).toBeDisabled();
    expect(runs).toBe(0);
    const header = document.querySelector<HTMLElement>(SUGGEST_HEADER)!;
    expect(header).not.toBeNull();
    expect(active()).not.toBe(document.body);
    expect(active()).toBe(header);
  });

  it("el mismo respaldo vale al cancelar con el botón «Cancelar»", async () => {
    const user = await readyWithConfirmation();
    act(() => useAnalysisStore.setState({ selectedRadarId: null }));
    await user.tab();
    expect(active()).toBe(screen.getByRole("button", { name: "Cancelar" }));
    await user.keyboard("{Enter}");
    expect(active()).toBe(document.querySelector<HTMLElement>(SUGGEST_HEADER));
  });
});

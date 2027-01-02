/**
 * Pestañas «Análisis | Plan» de la barra lateral (P1): estructura, teclado, pie, memoria y ranura.
 * R3F y el visor se simulan porque jsdom no tiene WebGL.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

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
// El panel real del plan, más una sonda que dibuja en la ranura del pie para comprobar el proveedor.
vi.mock("../components/PlanningPanel", async (original) => {
  const actual = await original<typeof import("../components/PlanningPanel")>();
  const { useContext } = await import("react");
  const { createPortal } = await import("react-dom");
  const { SidebarFooterSlotContext } = await import("../components/ui/sidebarFooterSlot");
  function PlanningPanelConSonda() {
    const slot = useContext(SidebarFooterSlotContext);
    return (
      <>
        <actual.PlanningPanel />
        {slot && createPortal(<span data-testid="sonda-ranura">sonda</span>, slot)}
      </>
    );
  }
  return { ...actual, PlanningPanel: PlanningPanelConSonda };
});

import App from "../App";
import { useSidebarTabStore } from "../store/sidebarTabStore";
import { usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { LOS_PERFORMANCE_STORAGE_KEY } from "../services/losPerformance";

const TAB_KEY = "geotradar-sidebar-tab";

function tabAnalisis(): HTMLElement {
  return screen.getByRole("tab", { name: "Análisis" });
}
function tabPlan(): HTMLElement {
  return screen.getByRole("tab", { name: "Plan" });
}
function sidebar(container: HTMLElement): HTMLElement {
  return container.querySelector("aside.sidebar") as HTMLElement;
}
function panel(container: HTMLElement, id: "analisis" | "plan"): HTMLElement {
  return container.querySelector(`#sidebar-panel-${id}`) as HTMLElement;
}
function footerAnalisis(container: HTMLElement): HTMLElement {
  return container.querySelector(".sidebar-footer .sidebar-footer-analisis") as HTMLElement;
}
function footerPlan(container: HTMLElement): HTMLElement {
  return container.querySelector(".sidebar-footer .sidebar-footer-plan") as HTMLElement;
}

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

describe("App: fila de pestañas", () => {
  it("tiene un tablist «Consola» con las pestañas «Análisis» y «Plan», en ese orden", () => {
    render(<App />);
    const tablist = screen.getByRole("tablist", { name: "Consola" });
    expect(within(tablist).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Análisis", "Plan"]);
    expect(tabAnalisis()).toHaveAttribute("id", "sidebar-tab-analisis");
    expect(tabAnalisis()).toHaveAttribute("aria-controls", "sidebar-panel-analisis");
    expect(tabPlan()).toHaveAttribute("id", "sidebar-tab-plan");
    expect(tabPlan()).toHaveAttribute("aria-controls", "sidebar-panel-plan");
  });

  it("por defecto está activa «Análisis»: aria-selected y tabIndex 0/−1", () => {
    render(<App />);
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
    expect(tabPlan()).toHaveAttribute("aria-selected", "false");
    expect(tabAnalisis()).toHaveAttribute("tabindex", "0");
    expect(tabPlan()).toHaveAttribute("tabindex", "-1");
  });

  it("la fila va entre la cabecera y los paneles", () => {
    const { container } = render(<App />);
    const kids = Array.from(sidebar(container).children).map((el) => el.id || el.className);
    expect(kids.slice(0, 4)).toEqual([
      "sidebar-header", "sidebar-tabs", "sidebar-panel-analisis", "sidebar-panel-plan",
    ]);
  });
});

describe("App: paneles", () => {
  it("«Análisis» es un tabpanel con nombre y el de «Plan» queda oculto y fuera del árbol de accesibilidad", () => {
    const { container } = render(<App />);
    expect(screen.getByRole("tabpanel", { name: "Análisis" })).toBe(panel(container, "analisis"));
    expect(screen.queryByRole("tabpanel", { name: "Plan" })).toBeNull();
    expect(panel(container, "plan")).toHaveAttribute("hidden");
    expect(panel(container, "plan")).toHaveAttribute("aria-labelledby", "sidebar-tab-plan");
    expect(panel(container, "analisis")).not.toHaveAttribute("hidden");
    expect(panel(container, "analisis")).toHaveAttribute("aria-labelledby", "sidebar-tab-analisis");
  });

  it("el panel oculto no es accesible: el panel del plan no aparece hasta elegir «Plan»", () => {
    const { container } = render(<App />);
    expect(screen.queryByRole("region", { name: "Plan de monitoreo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Terreno sintético" })).toBeInTheDocument();
    fireEvent.click(tabPlan());
    expect(screen.getByRole("region", { name: "Plan de monitoreo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Terreno sintético" })).toBeNull();
    expect(panel(container, "analisis")).toHaveAttribute("hidden");
  });

  it("ambos paneles quedan montados al cambiar de pestaña (nada se desmonta)", () => {
    const { container } = render(<App />);
    const planningBefore = container.querySelector('[data-section="planning"]');
    const terrainBefore = container.querySelector('[data-section="terrain"]');
    fireEvent.click(tabPlan());
    fireEvent.click(tabAnalisis());
    expect(container.querySelector('[data-section="planning"]')).toBe(planningBefore);
    expect(container.querySelector('[data-section="terrain"]')).toBe(terrainBefore);
  });

  it("«Análisis» conserva sus secciones en el orden de siempre y «Planificación» vive solo en «Plan»", () => {
    const { container } = render(<App />);
    const sections = (el: HTMLElement) =>
      Array.from(el.querySelectorAll("[data-section]")).map((s) => s.getAttribute("data-section"));
    const analisis = sections(panel(container, "analisis"));
    expect(analisis).not.toContain("planning");
    const order = ["terrain", "results", "suggest", "settings"];
    const found = analisis.filter((id) => order.includes(id as string));
    expect(found).toEqual(order);
    expect(sections(panel(container, "plan"))).toEqual(["planning"]);
  });

  it("permite cambiar el rendimiento LOS en Ajustes de Análisis", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /^Ajustes/ }));
    const settings = screen.getByRole("region", { name: "Ajustes" });
    const mode = within(settings).getByRole("combobox", { name: "Rendimiento LOS" });
    expect(mode).toHaveValue("auto");
    expect(within(mode).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Automático", "Ahorro de recursos", "Máximo rendimiento",
    ]);

    fireEvent.change(mode, { target: { value: "eco" } });
    expect(mode).toHaveValue("eco");
    expect(mode).toHaveAccessibleDescription(/hasta 2 hilos.*próximo análisis LOS/i);
    expect(localStorage.getItem(LOS_PERFORMANCE_STORAGE_KEY)).toBe("eco");

    fireEvent.change(mode, { target: { value: "max" } });
    expect(mode).toHaveValue("max");
    expect(mode).toHaveAccessibleDescription(/hasta 12 hilos.*próximo análisis LOS/i);
    expect(localStorage.getItem(LOS_PERFORMANCE_STORAGE_KEY)).toBe("max");

    localStorage.removeItem(LOS_PERFORMANCE_STORAGE_KEY);
    fireEvent(window, new StorageEvent("storage", { key: LOS_PERFORMANCE_STORAGE_KEY, storageArea: localStorage }));
    expect(mode).toHaveValue("auto");
  });

  it("la carga y el error del análisis se ven fuera de los paneles, en las dos pestañas", () => {
    const { container } = render(<App />);
    act(() => useAnalysisStore.setState({ loading: true, error: "falló el cálculo" }));
    for (const select of [() => fireEvent.click(tabAnalisis()), () => fireEvent.click(tabPlan())]) {
      select();
      const banner = container.querySelector(".loading-banner") as HTMLElement;
      const error = container.querySelector(".analysis-error") as HTMLElement;
      expect(banner).toHaveTextContent("Calculando cobertura…");
      expect(banner.closest("[role=tabpanel]")).toBeNull();
      expect(error).toHaveTextContent("Error en el análisis: falló el cálculo");
      expect(error.closest("[role=tabpanel]")).toBeNull();
    }
  });
});

describe("App: clic y teclado", () => {
  it("el clic en «Plan» la activa y la guarda; el clic en «Análisis» vuelve", () => {
    render(<App />);
    fireEvent.click(tabPlan());
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    expect(tabPlan()).toHaveAttribute("tabindex", "0");
    expect(tabAnalisis()).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel", { name: "Plan" })).toBeInTheDocument();
    expect(localStorage.getItem(TAB_KEY)).toBe("plan");
    fireEvent.click(tabAnalisis());
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
    expect(localStorage.getItem(TAB_KEY)).toBe("analisis");
  });

  it("→ y ← cambian de pestaña con vuelta y el foco la sigue", () => {
    render(<App />);
    tabAnalisis().focus();
    fireEvent.keyDown(tabAnalisis(), { key: "ArrowRight" });
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabPlan());
    fireEvent.keyDown(tabPlan(), { key: "ArrowRight" });
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabAnalisis());
    fireEvent.keyDown(tabAnalisis(), { key: "ArrowLeft" });
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabPlan());
    fireEvent.keyDown(tabPlan(), { key: "ArrowLeft" });
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
  });

  it("Fin va a la última pestaña e Inicio a la primera", () => {
    render(<App />);
    tabAnalisis().focus();
    fireEvent.keyDown(tabAnalisis(), { key: "End" });
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabPlan());
    fireEvent.keyDown(tabPlan(), { key: "End" });
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tabPlan(), { key: "Home" });
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabAnalisis());
  });

  it("otras teclas no cambian nada", () => {
    render(<App />);
    tabAnalisis().focus();
    fireEvent.keyDown(tabAnalisis(), { key: "ArrowDown" });
    fireEvent.keyDown(tabAnalisis(), { key: "a" });
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
  });
});

describe("App: pie según la pestaña", () => {
  it("en «Análisis» se ve el pie de exportación y la ranura del plan está oculta", () => {
    const { container } = render(<App />);
    expect(footerAnalisis(container)).not.toHaveAttribute("hidden");
    expect(within(footerAnalisis(container)).getByLabelText("Exportar")).toBeInTheDocument();
    expect(footerPlan(container)).toHaveAttribute("hidden");
  });

  it("en «Plan» se oculta la exportación y se ve la ranura", () => {
    const { container } = render(<App />);
    fireEvent.click(tabPlan());
    expect(footerAnalisis(container)).toHaveAttribute("hidden");
    expect(footerAnalisis(container)).not.toBeVisible();
    expect(footerPlan(container)).not.toHaveAttribute("hidden");
    expect(footerPlan(container)).toBeVisible();
  });

  it("la ranura del pie del plan existe dentro del pie y recibe lo que se dibuje en ella", () => {
    const { container } = render(<App />);
    const slot = footerPlan(container);
    expect(slot).toBeInstanceOf(HTMLDivElement);
    expect(within(slot).getByTestId("sonda-ranura")).toBeInTheDocument();
    expect(slot.children).toHaveLength(1);
  });
});

describe("App: memoria de la pestaña y del desplazamiento", () => {
  it("recuerda la pestaña al volver a montar", () => {
    const first = render(<App />);
    fireEvent.click(tabPlan());
    first.unmount();
    render(<App />);
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Plan" })).toBeInTheDocument();
  });

  it("arranca en «Plan» si eso quedó guardado y cambia desde fuera de React", () => {
    useSidebarTabStore.setState({ tab: "plan" });
    render(<App />);
    expect(tabPlan()).toHaveAttribute("aria-selected", "true");
    act(() => useSidebarTabStore.getState().setTab("analisis"));
    expect(tabAnalisis()).toHaveAttribute("aria-selected", "true");
  });

  it("cada pestaña recuerda su desplazamiento; la primera vez abre arriba", () => {
    const { container } = render(<App />);
    const aside = sidebar(container);
    aside.scrollTop = 120;
    fireEvent.scroll(aside);
    fireEvent.click(tabPlan());
    expect(aside.scrollTop).toBe(0);
    aside.scrollTop = 45;
    fireEvent.scroll(aside);
    fireEvent.click(tabAnalisis());
    expect(aside.scrollTop).toBe(120);
    fireEvent.click(tabPlan());
    expect(aside.scrollTop).toBe(45);
  });
});

describe("App: punto de «Plan»", () => {
  it("sin plan no hay punto", () => {
    render(<App />);
    expect(tabPlan().querySelector(".sidebar-tab-dot")).toBeNull();
  });

  it("con plan hay un punto aria-hidden con title y el nombre accesible no cambia", () => {
    render(<App />);
    act(() => usePlanStore.getState().newPlan());
    const dot = tabPlan().querySelector(".sidebar-tab-dot");
    expect(dot).not.toBeNull();
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).toHaveAttribute("title", "Hay un plan abierto");
    expect(dot?.tagName).toBe("SPAN");
    expect(screen.getByRole("tab", { name: "Plan" })).toBe(tabPlan());
    expect(tabAnalisis().querySelector(".sidebar-tab-dot")).toBeNull();
  });

  it("el punto se va al cerrar el plan", () => {
    usePlanStore.getState().newPlan();
    render(<App />);
    expect(tabPlan().querySelector(".sidebar-tab-dot")).not.toBeNull();
    act(() => usePlanStore.getState().clearPlan());
    expect(tabPlan().querySelector(".sidebar-tab-dot")).toBeNull();
  });
});

/** C1 (FIX-REVIEW): el foco de teclado nunca queda bajo la fila de pestañas ni bajo el pie fijos. */
describe("App: el foco no queda bajo las barras fijas", () => {
  const TABS_BOTTOM = 36;
  const FOOTER_TOP = 600;
  const MARGIN = 4;
  const boxes = new Map<Element, { top: number; bottom: number }>();

  function useLayout(container: HTMLElement): void {
    boxes.clear();
    boxes.set(container.querySelector(".sidebar-tabs")!, { top: 0, bottom: TABS_BOTTOM });
    boxes.set(container.querySelector(".sidebar-footer")!, { top: FOOTER_TOP, bottom: 768 });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const { top, bottom } = boxes.get(this) ?? { top: 0, bottom: 0 };
      return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
    });
  }

  function focusAt(button: HTMLElement, top: number, bottom: number, scrollTop: number, aside: HTMLElement): number {
    aside.scrollTop = scrollTop;
    boxes.set(button, { top, bottom });
    act(() => { button.focus(); });
    return aside.scrollTop;
  }

  afterEach(() => { vi.restoreAllMocks(); boxes.clear(); });

  it("un control parcialmente bajo el pie se sube hasta quedar entero a la vista, con 4 px de holgura", () => {
    const { container } = render(<App />);
    useLayout(container);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    expect(focusAt(button, 570, 604, 100, sidebar(container))).toBe(100 + (604 - (FOOTER_TOP - MARGIN)));
  });

  it("un control entero bajo el pie también se sube (el navegador lo da por visible dentro de la barra)", () => {
    const { container } = render(<App />);
    useLayout(container);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    expect(focusAt(button, 640, 674, 100, sidebar(container))).toBe(100 + (674 - (FOOTER_TOP - MARGIN)));
  });

  it("un control bajo la fila de pestañas se baja hasta quedar entero a la vista", () => {
    const { container } = render(<App />);
    useLayout(container);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    expect(focusAt(button, 10, 44, 100, sidebar(container))).toBe(100 - (TABS_BOTTOM + MARGIN - 10));
  });

  it("un control que ya está entre las dos barras no mueve el desplazamiento", () => {
    const { container } = render(<App />);
    useLayout(container);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    expect(focusAt(button, 120, 150, 100, sidebar(container))).toBe(100);
  });

  it("sirve igual en la pestaña «Plan»", () => {
    useSidebarTabStore.setState({ tab: "plan" });
    const { container } = render(<App />);
    useLayout(container);
    const button = screen.getByRole("button", { name: "Plan de ejemplo" });
    expect(focusAt(button, 590, 620, 50, sidebar(container))).toBe(50 + (620 - (FOOTER_TOP - MARGIN)));
  });

  it("el foco dentro de las propias barras fijas no desplaza nada", () => {
    const { container } = render(<App />);
    useLayout(container);
    expect(focusAt(tabAnalisis(), 0, 36, 100, sidebar(container))).toBe(100);
    const exportButton = footerAnalisis(container).querySelector("button")!;
    expect(focusAt(exportButton, 700, 730, 100, sidebar(container))).toBe(100);
  });

  it("un clic de ratón no desplaza la barra (solo el foco de teclado)", () => {
    const { container } = render(<App />);
    useLayout(container);
    const aside = sidebar(container);
    aside.scrollTop = 100;
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    boxes.set(button, { top: 590, bottom: 620 });
    fireEvent.mouseDown(button);
    act(() => { button.focus(); });
    fireEvent.mouseUp(button);
    expect(aside.scrollTop).toBe(100);
  });
});

/** FIX-2 D1 y D2 (arbitraje de REVIEW-FIX-L1). */
describe("App: foco con ratón sin estado pegado (D1)", () => {
  const FOOTER_TOP = 600;
  const boxes = new Map<Element, { top: number; bottom: number }>();

  function layout(container: HTMLElement): void {
    boxes.clear();
    boxes.set(container.querySelector(".sidebar-tabs")!, { top: 0, bottom: 36 });
    boxes.set(container.querySelector(".sidebar-footer")!, { top: FOOTER_TOP, bottom: 768 });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const { top, bottom } = boxes.get(this) ?? { top: 0, bottom: 0 };
      return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
    });
  }

  afterEach(() => { vi.restoreAllMocks(); boxes.clear(); });

  it("FM02: un mousedown en el tirador de ancho y un mouseup fuera de la barra no dejan el ajuste desarmado", () => {
    const { container } = render(<App />);
    layout(container);
    const aside = sidebar(container);
    const resizer = container.querySelector(".sidebar-resizer") as HTMLElement;
    fireEvent.mouseDown(resizer);
    fireEvent.mouseUp(window);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    boxes.set(button, { top: 570, bottom: 604 });
    aside.scrollTop = 100;
    act(() => { button.focus(); });
    expect(aside.scrollTop).toBe(100 + (604 - (FOOTER_TOP - 4)));
  });

  it("un pointerup o un pointercancel en `window` también rearman el ajuste", () => {
    for (const type of ["pointerup", "pointercancel"]) {
      const { container, unmount } = render(<App />);
      layout(container);
      const aside = sidebar(container);
      fireEvent.mouseDown(container.querySelector(".sidebar-resizer") as HTMLElement);
      window.dispatchEvent(new Event(type));
      const button = screen.getByRole("button", { name: "Terreno sintético" });
      boxes.set(button, { top: 570, bottom: 604 });
      aside.scrollTop = 100;
      act(() => { button.focus(); });
      expect(aside.scrollTop, type).toBe(100 + (604 - (FOOTER_TOP - 4)));
      unmount();
    }
  });

  it("mientras el botón sigue pulsado, el foco que produce el clic no desplaza la barra", () => {
    const { container } = render(<App />);
    layout(container);
    const aside = sidebar(container);
    const button = screen.getByRole("button", { name: "Terreno sintético" });
    boxes.set(button, { top: 570, bottom: 604 });
    aside.scrollTop = 100;
    fireEvent.mouseDown(button);
    act(() => { button.focus(); });
    expect(aside.scrollTop).toBe(100);
    fireEvent.mouseUp(button);
  });

  it("FM03: un control más alto que el área visible queda con su borde superior a la vista", () => {
    const { container } = render(<App />);
    layout(container);
    const aside = sidebar(container);
    const tall = screen.getByRole("button", { name: "Terreno sintético" });
    boxes.set(tall, { top: 100, bottom: 800 });
    aside.scrollTop = 100;
    act(() => { tall.focus(); });
    // Área visible: 40 … 596. El borde superior sube hasta 40 y no más (el inferior no cabe de todos modos).
    expect(aside.scrollTop).toBe(100 + (100 - 40));
  });
});

describe("App: consola colapsada inerte (D2)", () => {
  it("el aside colapsado tiene `inert` y al reabrir deja de tenerlo", () => {
    const { container } = render(<App />);
    const aside = sidebar(container);
    expect(aside).not.toHaveAttribute("inert");
    fireEvent.click(screen.getByRole("button", { name: "Ocultar panel" }));
    expect(aside).toHaveAttribute("inert");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar panel" }));
    expect(aside).not.toHaveAttribute("inert");
  });

  it("«Mostrar panel» queda fuera del `aside` y sigue accesible con la consola colapsada", () => {
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Ocultar panel" }));
    const show = screen.getByRole("button", { name: "Mostrar panel" });
    expect(sidebar(container).contains(show)).toBe(false);
    expect(show.closest("[inert]")).toBeNull();
  });
});

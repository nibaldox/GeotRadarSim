import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  COLUMN_GAP_PX, FIG_BUCKETS, NAME_BUCKETS, NAME_PAD_PX, PlanCoverageChart, estimateLabelWidth, planCoverageSummary,
} from "./PlanCoverageChart";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { planEvaluationKey, usePlanStore } from "../store/planStore";
import { useAnalysisStore } from "../store/analysisStore";
import type { HistoryEntry } from "../store/analysisStore";
import { createPlanPeriodTerrain } from "../utils/planCalc";
import { formatPlanHa, formatPlanPct } from "../report/planReport";
import * as viewer from "../services/planViewerAnalysis";
import type { Plan, PlanCoverage, PlanPeriodId, PlanPeriodResult, PlanPeriodTerrain } from "../types/plan";

vi.mock("../services/planViewerAnalysis", async (original) => {
  const actual = await original<typeof import("../services/planViewerAnalysis")>();
  return { ...actual, planViewerPreflight: vi.fn(), analyzeViewedPeriod: vi.fn() };
});


/** Lee el CSS del gráfico (vitest no entrega el texto de los .css importados). */
async function readChartCss(): Promise<string> {
  const fsName = "node:fs";
  const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string, encoding: string): string };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return fs.readFileSync(`${cwd}/src/components/PlanCoverageChart.css`, "utf8");
}
const chartCss = await readChartCss();
const GROUP = "Cobertura útil de la red por período";

function tiny(id: PlanPeriodId, epoch: number): PlanPeriodTerrain {
  const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => 100));
  return createPlanPeriodTerrain(grid, { format: "SAMPLE", sampleAsset: "base", fileSha256: "a".repeat(64),
    fileBytes: 8, resolution: 10, rows: 30, cols: 30,
    bounds: { min_x: 0, min_y: 0, max_x: 290, max_y: 290, min_z: 100, max_z: 100 },
    gridSha256: `${id}`.padEnd(64, "c") }, { terrain_id: `chart-test-${id}`, epoch });
}

/** Plan con un período por nombre; solo los de `withTerrain` traen terreno. Sin equipos: no hay nada que calcular. */
function seed(names: string[], withTerrain: PlanPeriodId[]): Plan {
  const ids = names.map((_, i) => `P${i + 1}` as PlanPeriodId);
  const terrains = new Map(withTerrain.map((id, i) => [id, tiny(id, i + 1)] as const));
  const plan: Plan = {
    name: "Semilla", minedThresholdM: 2, radars: [], nextRadarNumber: 1, nextPeriodNumber: names.length + 1,
    periods: ids.map((id, i) => ({ id, name: names[i]!, date: null, terrainRef: terrains.get(id)?.ref ?? null,
      areas: [], placements: [] })),
  };
  usePlanStore.setState({ plan, terrains, results: new Map(), selectedPeriodId: "P1", viewed: null,
    pendingTerrains: [], error: null, notice: null });
  return plan;
}

function union(usefulPct: number | null, usefulAreaM2: number | null = 12345): PlanCoverage {
  return { visiblePct: 50, usefulPct, usefulAreaM2, areaUsefulPct: null };
}

/** Resultado con la clave de evaluación vigente (si no, `planPeriodUnion` lo descarta). */
function setResults(unions: Record<string, PlanCoverage | null>): void {
  const state = usePlanStore.getState();
  const results = new Map<PlanPeriodId, PlanPeriodResult>();
  for (const [id, value] of Object.entries(unions)) {
    const periodId = id as PlanPeriodId;
    results.set(periodId, { periodId, evaluationKey: planEvaluationKey(periodId, state)!, radars: [],
      union: value, operationalCount: value ? 1 : 0 });
  }
  usePlanStore.setState({ results });
}

const plan = () => usePlanStore.getState().plan!;
const columns = () => within(screen.getByRole("group", { name: GROUP })).getAllByRole("button");
const heights = () => columns().map((b) => b.querySelector(".plan-cov-bar")?.getAttribute("data-h") ?? null);
const viewedId = () => usePlanStore.getState().viewed?.periodId;
const renderChart = () => render(<PlanCoverageChart plan={plan()} />);

const realViewPeriod = usePlanStore.getState().viewPeriod;

beforeEach(() => {
  localStorage.clear();
  viewer.usePlanViewerRun.setState({ run: null, running: false, done: 0, total: 0, currentNumber: null });
  usePlanStore.getState().clearPlan();
  useAnalysisStore.setState({ history: [] });
  vi.mocked(viewer.planViewerPreflight).mockReturnValue({ ok: true, plan: {} as viewer.PlanViewerPreflight });
  vi.mocked(viewer.analyzeViewedPeriod).mockResolvedValue({
    status: "published", message: null, run: null, leftInHistory: [],
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  usePlanStore.setState({ viewPeriod: realViewPeriod });
  usePlanStore.getState().clearPlan();
});

describe("PlanCoverageChart: columnas y orden", () => {
  it("una columna por período, en el orden del plan, dentro del grupo con su nombre", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(10), P2: union(20), P3: union(30) });
    renderChart();
    expect(columns()).toHaveLength(3);
    expect(columns().map((b) => b.getAttribute("aria-label"))).toEqual([
      "Ver «Actual» · red 10,0 %", "Ver «+6 meses» · red 20,0 %", "Ver «Año 2» · red 30,0 %",
    ]);
    expect(columns().every((b) => b.getAttribute("type") === "button")).toBe(true);
  });

  it("deja la raíz con el número de períodos para las reglas por contenedor", () => {
    seed(["A", "B", "C", "D", "E"], ["P1", "P2", "P3", "P4", "P5"]);
    const { container } = renderChart();
    expect(container.querySelector(".plan-cov")).toHaveAttribute("data-count", "5");
  });

  it("no usa estilos en línea", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    setResults({ P1: union(10), P2: union(20) });
    const { container } = renderChart();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});

describe("PlanCoverageChart: alturas con escala desde 0", () => {
  it("alto proporcional al máximo calculado (56 px para el mayor)", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(10), P2: union(20), P3: union(40) });
    renderChart();
    expect(heights()).toEqual(["14", "28", "56"]);
  });

  it("un valor positivo nunca queda en 0 px y el cero queda en 0", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(0.01), P2: union(0), P3: union(80) });
    renderChart();
    expect(heights()).toEqual(["1", "0", "56"]);
  });

  it("si el máximo es 0, todas quedan en 0", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    setResults({ P1: union(0), P2: union(0) });
    renderChart();
    expect(heights()).toEqual(["0", "0"]);
  });

  it("un único período calculado ocupa todo el alto útil; los demás no cuentan en el máximo", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P2: union(7.5) });
    renderChart();
    expect(heights()).toEqual([null, "56", null]);
  });
});

describe("PlanCoverageChart: los tres estados", () => {
  function states() {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    setResults({ P1: union(12.34) });
    renderChart();
    return columns();
  }

  it("calculado: cifra con coma sin unidad, barra y botón habilitado", () => {
    const [calc] = states();
    expect(calc).toBeEnabled();
    expect(calc).toHaveAttribute("data-state", "calculated");
    expect(calc!.querySelector(".plan-cov-fig")).toHaveTextContent(/^12,3$/u);
    expect(calc!.querySelector(".plan-cov-bar")).not.toBeNull();
  });

  it("sin calcular: contorno discontinuo, cifra «—» y botón habilitado", () => {
    const pending = states()[1]!;
    expect(pending).toBeEnabled();
    expect(pending).toHaveAttribute("data-state", "pending");
    expect(pending.querySelector(".plan-cov-fig")).toHaveTextContent(/^—$/u);
    expect(pending.querySelector(".plan-cov-bar")).toHaveAttribute("data-empty", "true");
    expect(pending.querySelector(".plan-cov-bar")).not.toHaveAttribute("data-h");
  });

  it("sin terreno: botón deshabilitado y sin barra", () => {
    const none = states()[2]!;
    expect(none).toBeDisabled();
    expect(none).toHaveAttribute("data-state", "none");
    expect(none.querySelector(".plan-cov-bar")).toBeNull();
    expect(none.querySelector(".plan-cov-fig")).toBeNull();
  });

  it("una unión con usefulPct nulo o no finito cuenta como sin calcular", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(null), P2: union(Number.NaN), P3: null });
    renderChart();
    expect(columns().map((b) => b.getAttribute("data-state"))).toEqual(["pending", "pending", "pending"]);
  });

  it("un resultado con clave de evaluación vencida no se cuenta (mismo criterio que la fila del período)", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    setResults({ P1: union(10), P2: union(20) });
    const stale = new Map(usePlanStore.getState().results);
    stale.set("P1", { ...stale.get("P1")!, evaluationKey: "otra-clave" });
    usePlanStore.setState({ results: stale });
    renderChart();
    expect(columns().map((b) => b.getAttribute("data-state"))).toEqual(["pending", "calculated"]);
  });

  it("las cifras usan el redondeo de formatPlanPct (la mitad se aleja del cero) sin la unidad", () => {
    const values = [0.04, 0.05, 12.25, 33.349, 99.95, 100];
    seed(values.map((_, i) => `P${i}`), values.map((_, i) => `P${i + 1}` as PlanPeriodId));
    setResults(Object.fromEntries(values.map((v, i) => [`P${i + 1}`, union(v)])));
    renderChart();
    const shown = columns().map((b) => b.querySelector(".plan-cov-fig")!.textContent);
    expect(shown).toEqual(values.map((v) => formatPlanPct(v).replace(/ %$/u, "")));
    expect(shown.every((text) => /^\d+,\d$/u.test(text ?? ""))).toBe(true);
  });
});

describe("PlanCoverageChart: aria-pressed y nombres accesibles", () => {
  it("el período visto lleva aria-pressed=true y el resto false", async () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(10), P2: union(20), P3: union(30) });
    renderChart();
    expect(columns().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    await act(async () => { await usePlanStore.getState().viewPeriod("P2"); });
    expect(columns().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  });

  it("nombre accesible = title en los tres estados, con el texto del contrato", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    setResults({ P1: union(12.34) });
    renderChart();
    const [calc, pending, none] = columns();
    expect(calc).toHaveAccessibleName("Ver «Actual» · red 12,3 %");
    expect(calc).toHaveAttribute("title", "Ver «Actual» · red 12,3 %");
    expect(pending).toHaveAccessibleName("Ver «+6 meses» · Sin calcular");
    expect(pending).toHaveAttribute("title", "Ver «+6 meses» · Sin calcular");
    expect(none).toHaveAccessibleName("«Año 2» · Sin terreno");
    expect(none).toHaveAttribute("title", "«Año 2» · Sin terreno");
  });

  it("ningún nombre empieza por el nombre del período ni es «Ver» (no choca con /^Actual/ ni con «Ver»)", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    setResults({ P1: union(12.34) });
    renderChart();
    for (const name of ["Actual", "+6 meses", "Año 2"]) {
      expect(screen.queryByRole("button", { name: new RegExp(`^${name.replace("+", "\\+")}`, "u") })).toBeNull();
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Ver" })).toBeNull();
  });
});

describe("PlanCoverageChart: clic = barra de períodos del visor", () => {
  it("sin historial: el clic ve el período de inmediato y no pide confirmación", async () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    renderChart();
    fireEvent.click(screen.getByRole("button", { name: /^Ver «\+6 meses»/u }));
    await waitFor(() => expect(viewedId()).toBe("P2"));
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
  });

  it("con historial: confirmación en línea bajo el gráfico; Cancelar no cambia nada; «Ver» confirma", async () => {
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal("confirm", nativeConfirm);
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    const history = [{ selected: false } as HistoryEntry];
    useAnalysisStore.setState({ history });
    const { container } = renderChart();
    const opener = screen.getByRole("button", { name: /^Ver «\+6 meses»/u });
    fireEvent.click(opener);
    const confirm = screen.getByRole("group", { name: "Confirmar cambio de terreno" });
    expect(confirm).toHaveTextContent("Ver «+6 meses» borra el historial del terreno actual y calcula su cobertura.");
    expect(container.querySelector(".plan-cov")).toContainElement(confirm);
    expect(viewedId()).toBeUndefined();
    expect(useAnalysisStore.getState().history).toBe(history);

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
    expect(opener).toHaveFocus();
    expect(viewedId()).toBeUndefined();

    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    await waitFor(() => expect(viewedId()).toBe("P2"));
    expect(useAnalysisStore.getState().history).toEqual([]);
    expect(nativeConfirm).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("pulsar el período que ya se ve no pide confirmación", async () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    renderChart();
    await act(async () => { await usePlanStore.getState().viewPeriod("P1"); });
    useAnalysisStore.setState({ history: [{ selected: false } as HistoryEntry] });
    fireEvent.click(screen.getByRole("button", { name: /^Ver «Actual»/u }));
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
  });

  it("el botón de un período sin terreno no hace nada", () => {
    seed(["Actual", "+6 meses"], ["P1"]);
    renderChart();
    fireEvent.click(screen.getByRole("button", { name: "«+6 meses» · Sin terreno" }));
    expect(viewedId()).toBeUndefined();
    expect(screen.queryByRole("group", { name: "Confirmar cambio de terreno" })).toBeNull();
  });

  it.each([
    ["sin historial", [] as HistoryEntry[]],
    ["con historial", [{ selected: false } as HistoryEntry]],
  ])("mismo resultado que la barra del visor (%s)", async (_label, history) => {
    async function run(useChart: boolean) {
      cleanup();
      usePlanStore.getState().clearPlan();
      seed(["Actual", "+6 meses"], ["P1", "P2"]);
      useAnalysisStore.setState({ history: [...history] });
      render(<>{useChart && <PlanCoverageChart plan={plan()} />}<PlanPeriodBar /></>);
      const button = useChart
        ? screen.getByRole("button", { name: /^Ver «\+6 meses»/u })
        : screen.getByRole("button", { name: "+6 meses" });
      fireEvent.click(button);
      const asked = screen.queryAllByRole("group", { name: "Confirmar cambio de terreno" }).length;
      if (asked > 0) fireEvent.click(screen.getByRole("button", { name: "Ver" }));
      await waitFor(() => expect(viewedId()).toBe("P2"));
      return { asked, viewed: viewedId(), history: useAnalysisStore.getState().history.length };
    }
    const fromBar = await run(false);
    const fromChart = await run(true);
    expect(fromChart).toEqual(fromBar);
    expect(fromChart.asked).toBe(history.length > 0 ? 1 : 0);
  });

  it("deshabilita los botones con terreno mientras se activa un período (busy)", async () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    usePlanStore.setState({ viewPeriod: () => pending });
    renderChart();
    fireEvent.click(screen.getByRole("button", { name: /^Ver «\+6 meses»/u }));
    await waitFor(() => expect(columns()[0]).toBeDisabled());
    expect(columns()[1]).toBeDisabled();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(columns()[0]).toBeEnabled());
    expect(columns()[2]).toBeDisabled();
  });
});

describe("PlanCoverageChart: pie del gráfico", () => {
  const foot = () => document.querySelector<HTMLElement>(".plan-cov-foot")!;
  function seeded() {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    setResults({ P1: union(12.34, 54321) });
    renderChart();
  }

  it("sin barra activa ni período visto, el pie queda vacío", () => {
    seeded();
    expect(foot()).toBeEmptyDOMElement();
  });

  it("muestra el período visto cuando no hay foco ni puntero", async () => {
    seeded();
    await act(async () => { await usePlanStore.getState().viewPeriod("P1"); });
    expect(foot()).toHaveTextContent(`Actual · red 12,3 % · área útil ${formatPlanHa(54321)}`);
    expect(foot()).toHaveAttribute("title", `Actual · red 12,3 % · área útil 5,43 ha`);
  });

  it("el puntero manda sobre el período visto y al salir vuelve a él", async () => {
    seeded();
    await act(async () => { await usePlanStore.getState().viewPeriod("P1"); });
    fireEvent.mouseEnter(columns()[1]!);
    expect(foot()).toHaveTextContent(/^\+6 meses · Sin calcular$/u);
    fireEvent.mouseLeave(columns()[1]!);
    expect(foot()).toHaveTextContent(/^Actual · red 12,3 %/u);
  });

  it("el foco muestra la barra enfocada y al salir el pie queda vacío", () => {
    seeded();
    fireEvent.focus(columns()[0]!);
    expect(foot()).toHaveTextContent("Actual · red 12,3 % · área útil 5,43 ha");
    fireEvent.blur(columns()[0]!);
    expect(foot()).toBeEmptyDOMElement();
  });

  it("un período sin terreno dice «Sin terreno» (el botón deshabilitado también muestra el pie con el puntero)", () => {
    seeded();
    fireEvent.mouseEnter(columns()[2]!);
    expect(foot()).toHaveTextContent(/^Año 2 · Sin terreno$/u);
  });

  it("el pie es de una línea: elipsis por CSS y el texto completo en title", () => {
    seeded();
    fireEvent.mouseEnter(columns()[0]!);
    expect(foot()).toHaveAttribute("title", foot().textContent);
    expect(chartCss).toMatch(/\.plan-cov-foot\s*\{[^}]*text-overflow:\s*ellipsis/u);
    expect(chartCss).toMatch(/\.plan-cov-foot\s*\{[^}]*white-space:\s*nowrap/u);
    expect(chartCss).toMatch(/\.plan-cov-foot\s*\{[^}]*font-size:\s*11px/u);
  });
});

describe("planCoverageSummary", () => {
  const summary = () => {
    const state = usePlanStore.getState();
    return planCoverageSummary(state.plan!, state.terrains, state.results);
  };

  it("ningún período calculado: «Sin calcular»", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    expect(summary()).toBe("Sin calcular");
    setResults({ P1: union(null) });
    expect(summary()).toBe("Sin calcular");
  });

  it("algunos calculados: «{k} de {n} calculados» con n = períodos del plan", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2"]);
    setResults({ P1: union(10) });
    expect(summary()).toBe("1 de 3 calculados");
    setResults({ P1: union(10), P2: union(20) });
    expect(summary()).toBe("2 de 3 calculados");
  });

  it("todos calculados con el mismo valor: «red {pct}»", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    setResults({ P1: union(12.31), P2: union(12.34) });
    expect(summary()).toBe("red 12,3 %");
  });

  it("todos calculados con valores distintos: «red {mín} – {máx}»", () => {
    seed(["Actual", "+6 meses", "Año 2"], ["P1", "P2", "P3"]);
    setResults({ P1: union(40.04), P2: union(7.5), P3: union(22) });
    expect(summary()).toBe("red 7,5 % – 40,0 %");
  });

  it("un único período calculado de un único período: «red {pct}»", () => {
    seed(["Actual"], ["P1"]);
    setResults({ P1: union(55.56) });
    expect(summary()).toBe("red 55,6 %");
  });
});

describe("PlanCoverageChart: etiquetas sin choques (reglas por contenedor)", () => {
  const rules = [...chartCss.matchAll(
    /@container \(min-width: (\d+)px\) \{\s*\.plan-cov\[data-count="(\d+)"\]\[data-(fig|name)="(\d+)"\]/gu,
  )].map((m) => ({ min: Number(m[1]), count: Number(m[2]), kind: m[3], bucket: Number(m[4]) }));

  it("la raíz es un contenedor de tamaño en línea (sin JS de medición)", () => {
    expect(chartCss).toMatch(/\.plan-cov\s*\{[^}]*container-type:\s*inline-size/u);
  });

  it("cada regla usa el ancho mínimo que cabe: cifras n·B + (n−1)·gap; nombres n·(B + pad) + (n−1)·gap", () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const { min, count, kind, bucket } of rules) {
      const cell = kind === "fig" ? bucket : bucket + NAME_PAD_PX;
      expect(min).toBe(count * cell + (count - 1) * COLUMN_GAP_PX);
    }
  });

  it("hay regla para todo (n, cubo) que cabe en una consola de hasta 500 px (cuerpo de 472 px)", () => {
    const has = (min: number, count: number, kind: string, bucket: number) =>
      rules.some((r) => r.min === min && r.count === count && r.kind === kind && r.bucket === bucket);
    for (let count = 1; count <= 10; count += 1) {
      for (const [kind, buckets, pad] of [["fig", FIG_BUCKETS, 0], ["name", NAME_BUCKETS, NAME_PAD_PX]] as const) {
        for (const bucket of buckets) {
          const min = count * (bucket + pad) + (count - 1) * COLUMN_GAP_PX;
          expect(has(min, count, kind, bucket), `${kind} n=${count} B=${bucket}`).toBe(min <= 472);
        }
      }
    }
  });

  it("el cubo crece con el texto más ancho y se calcula sin medir el DOM", () => {
    expect(estimateLabelWidth("")).toBe(0);
    expect(estimateLabelWidth("100,0")).toBeGreaterThan(estimateLabelWidth("12,3"));
    expect(estimateLabelWidth("WWWW")).toBeGreaterThan(estimateLabelWidth("iiii"));
    const widestName = NAME_BUCKETS[NAME_BUCKETS.length - 1]!;
    expect(estimateLabelWidth("Período de la ampliación sur del rajo")).toBeGreaterThan(widestName);
    expect(estimateLabelWidth("100,0")).toBeLessThanOrEqual(FIG_BUCKETS[FIG_BUCKETS.length - 1]!);
  });

  it("la raíz lleva el cubo de cifras y el de nombres del plan; un nombre largo no entra en ninguno", () => {
    seed(["Actual", "+6 meses", "Período de la ampliación sur del rajo"], ["P1", "P2", "P3"]);
    setResults({ P1: union(10), P2: union(20), P3: union(100) });
    const { container } = renderChart();
    const root = container.querySelector(".plan-cov")!;
    expect(FIG_BUCKETS).toContain(Number(root.getAttribute("data-fig")));
    expect(root.getAttribute("data-name")).toBe("max");
  });

  it("nombres: uno por columna, extremos marcados en el primero y el último, y el nombre completo en title", () => {
    seed(["Actual", "+6 meses", "Año 2", "Año 3"], ["P1", "P2", "P3", "P4"]);
    const { container } = renderChart();
    const names = [...container.querySelectorAll<HTMLElement>(".plan-cov-name")];
    expect(names.map((n) => n.textContent)).toEqual(["Actual", "+6 meses", "Año 2", "Año 3"]);
    expect(names.map((n) => n.getAttribute("title"))).toEqual(["Actual", "+6 meses", "Año 2", "Año 3"]);
    const roles = names.map((n) => n.className.replace("plan-cov-name", "").trim());
    expect(roles).toEqual(["is-first", "is-mid", "is-mid", "is-last"]);
  });

  it("un solo período: el nombre es el primero y el último a la vez", () => {
    seed(["Actual"], ["P1"]);
    const { container } = renderChart();
    expect(container.querySelector(".plan-cov-name")).toHaveClass("is-only");
  });

  it("las etiquetas nunca están dentro del botón (el nombre accesible sale solo del aria-label)", () => {
    seed(["Actual", "+6 meses"], ["P1", "P2"]);
    setResults({ P1: union(10), P2: union(20) });
    const { container } = renderChart();
    expect(container.querySelector(".plan-cov-names")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll("button .plan-cov-fig")).toHaveLength(2);
    expect(container.querySelectorAll("button .plan-cov-fig[aria-hidden='true']")).toHaveLength(2);
  });
});

describe("PlanCoverageChart: tema y accesibilidad en el CSS", () => {
  it("foco visible con --accent-color y relleno del período visto con --accent-color", () => {
    expect(chartCss).toMatch(/\.plan-cov-col:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent-color\)/u);
    const bar = /\.plan-cov-col\[aria-pressed="true"\] \.plan-cov-bar\s*\{[^}]*background:\s*var\(--accent-color\)/u;
    expect(chartCss).toMatch(bar);
  });

  it("usa solo tokens del tema, sin colores fijos ni estilos en línea", () => {
    expect(chartCss).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(chartCss).not.toMatch(/\brgba?\(|\bhsla?\(/u);
  });

  it("textos de 10,5 px o más", () => {
    const sizes = [...chartCss.matchAll(/font-size:\s*([\d.]+)px/gu)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10.5);
  });

  it("todo elemento con display propio y [hidden] lleva su regla [hidden] (no se usa hidden en el gráfico)", () => {
    seed(["Actual"], ["P1"]);
    const { container } = renderChart();
    expect(container.querySelectorAll("[hidden]")).toHaveLength(0);
  });
});

/**
 * C8 · la estimación sobreestima de verdad. Anchos reales (px a 10,5 px de fuente, el mayor de los pesos 400 y 600)
 * medidos en el navegador con la fuente del proyecto por la revisión L2 (`probes-L2/s5/a11y.json`).
 */
const REAL_CHAR_PX: Readonly<Record<string, number>> = {
  "#": 6.85, "%": 7.05, "&": 7.14, "0": 6.93, "@": 7.88, D: 7.84, G: 8.26, O: 8.49, Q: 8.61, Ó: 8.49, Æ: 10.37,
  Œ: 12, 期: 10.5, 間: 10.5, "🙂": 13.1, Ｗ: 10.5, Ｍ: 10.5,
};
const REAL_NAME_PX: Readonly<Record<string, number>> = {
  Actual: 30.72, "Año 10": 32.22, T1: 10.47, "+6 meses": 43.64, "Fase 2B": 36.91, "Q4-2027": 43.45,
  "Etapa 12": 40.52, "2027-Q4": 43.39, "PUSHBACK 7": 62.56, "Cierre @2031": 62.02, "Expansión N": 58.89,
  "Rajo & Botadero": 76.8, MINA: 27.02, ÑUÑOA: 37.98, "Año 2027": 45.3, "FASE 10": 37.88, "Banco 2450": 56.55,
  "2026/2027": 52.5, "KM 14+500": 53.7, "Zona #3": 38.73, Fase_3: 33.38, "Fase (3)": 36.63, "W-E": 21.09,
  MMXXVII: 45.13,
};
const REPEAT = 10;
/** Ancho estimado por carácter, sin el redondeo y el píxel de holgura de una sola etiqueta. */
const estimatedPerChar = (char: string): number => (estimateLabelWidth(char.repeat(REPEAT)) - 1) / REPEAT;

describe("estimateLabelWidth: nunca queda por debajo del ancho real (C8)", () => {
  it.each(Object.entries(REAL_CHAR_PX))("«%s» estima al menos su ancho medido (%s px)", (char, real) => {
    expect(estimatedPerChar(char)).toBeGreaterThanOrEqual(real);
  });

  it("los diez dígitos estiman lo que el más ancho («0»)", () => {
    for (const digit of "0123456789") expect(estimatedPerChar(digit)).toBeGreaterThanOrEqual(REAL_CHAR_PX["0"]!);
    expect(estimateLabelWidth("100,0")).toBeLessThanOrEqual(FIG_BUCKETS[FIG_BUCKETS.length - 1]!);
  });

  it("mayúsculas redondas, símbolos, letras fuera de Latin-1 y pictogramas, por clase", () => {
    const em = (char: string): number => estimatedPerChar(char) / 10.5;
    for (const char of "OQGDCÓÖÒÔÕÇØ") expect(em(char), char).toBeGreaterThanOrEqual(0.82);
    for (const char of "@#%&") expect(em(char), char).toBeGreaterThanOrEqual(0.85);
    for (const char of "ŒŁĞ期間Ｗ") expect(em(char), char).toBeGreaterThanOrEqual(1);
    for (const char of "🙂🚧⚠") expect(em(char), char).toBeGreaterThanOrEqual(1.3);
  });

  it.each(Object.entries(REAL_NAME_PX))("el nombre «%s» estima al menos su ancho medido (%s px)", (name, real) => {
    expect(estimateLabelWidth(name)).toBeGreaterThanOrEqual(real);
  });

  it("los contraejemplos de la revisión ya no caben en un cubo menor que su ancho real", () => {
    const cjk = "期間期間期間";
    const arrobas = "@".repeat(8);
    for (const [name, real] of [[cjk, 63], [arrobas, 63]] as const) {
      expect(estimateLabelWidth(name), name).toBeGreaterThanOrEqual(real);
      const bucket = NAME_BUCKETS.find((size) => estimateLabelWidth(name) <= size)!;
      expect(bucket, name).toBeGreaterThanOrEqual(real);
    }
  });
});

describe("PlanCoverageChart.css: las 57 reglas de alto de barra (C9)", () => {
  const rules = [...chartCss.matchAll(/\.plan-cov-bar\[data-h="(\d+)"\]\s*\{\s*height:\s*(\d+)px;\s*\}/gu)]
    .map((m) => ({ dataH: Number(m[1]), height: Number(m[2]) }));

  it("hay una regla por cada alto de 0 a 56 px, sin repetir ni saltar valores", () => {
    expect(rules.map((rule) => rule.dataH)).toEqual(Array.from({ length: 57 }, (_, i) => i));
  });

  it("cada regla da a `data-h=N` exactamente N px de alto", () => {
    for (const { dataH, height } of rules) expect(height, `data-h=${dataH}`).toBe(dataH);
  });

  it("el TSX nunca emite un alto fuera de la tabla (0–56)", () => {
    seed(["A", "B", "C", "D"], ["P1", "P2", "P3", "P4"]);
    setResults({ P1: union(0.01), P2: union(33.3), P3: union(100), P4: union(0) });
    renderChart();
    for (const value of heights()) {
      const h = Number(value);
      expect(rules.some((rule) => rule.dataH === h), `data-h=${value}`).toBe(true);
    }
  });
});

/**
 * D3 · cubos intermedios (cifra 19 y nombre 80). Las decisiones se leen de las reglas reales del CSS (`@container`)
 * con el cuerpo del gráfico = ancho de la consola − 28 px (medido en el navegador).
 */
describe("PlanCoverageChart: decisiones de etiquetas por ancho de consola (D3)", () => {
  const CONSOLES = [260, 300, 320, 400, 500] as const;
  const CHROME_PX = 28;
  const ruleMin = (kind: "fig" | "name", count: number, bucket: number): number | undefined => {
    const pattern = new RegExp(
      `@container \\(min-width: (\\d+)px\\) \\{\\s*\\.plan-cov\\[data-count="${count}"\\]` +
      `\\[data-${kind}="${bucket}"\\]`, "u");
    const match = chartCss.match(pattern);
    return match ? Number(match[1]) : undefined;
  };
  const bucketFor = (width: number, buckets: readonly number[]): number | undefined =>
    buckets.find((size) => width <= size);
  /** ¿Se ven todas las cifras / todos los nombres con esta consola? */
  function showsAll(kind: "fig" | "name", texts: readonly string[], console: number, estimate = estimateLabelWidth) {
    const bucket = bucketFor(Math.max(0, ...texts.map(estimate)), kind === "fig" ? FIG_BUCKETS : NAME_BUCKETS);
    if (bucket === undefined) return false;
    const min = ruleMin(kind, texts.length, bucket);
    return min !== undefined && console - CHROME_PX >= min;
  }

  // Estimador de `695cf9c` (tabla vieja), solo para comparar: ninguna decisión puede quedar peor que entonces.
  const oldEm = (char: string): number => {
    if (/[0-9]/u.test(char)) return 0.62;
    if (/[ .,:;'!|il]/u.test(char)) return 0.34;
    if (/[fjrt1]/u.test(char)) return 0.42;
    if (/[mw]/u.test(char)) return 0.92;
    if (/[MW]/u.test(char)) return 0.98;
    if (/[A-ZÁÉÍÓÚÑ]/u.test(char)) return 0.74;
    if (char === "—") return 1;
    return /[\u0020-\u007e]/u.test(char) ? 0.62 : 0.8;
  };
  const estimateOld = (text: string): number => {
    let em = 0;
    for (const char of text) em += oldEm(char);
    return em === 0 ? 0 : Math.ceil(em * 10.5) + 1;
  };

  it("hay un cubo de cifra 19 y uno de nombre 80, entre los vecinos", () => {
    expect(FIG_BUCKETS).toEqual([18, 19, 26, 34]);
    expect(NAME_BUCKETS).toEqual([32, 44, 56, 72, 80, 96, 128, 176]);
  });

  it("nueve períodos con cifras de un dígito («0,0») muestran las 9 cifras a 260 px", () => {
    const figures = Array.from({ length: 9 }, () => "0,0");
    expect(estimateLabelWidth("0,0")).toBeLessThanOrEqual(19);
    expect(showsAll("fig", figures, 260)).toBe(true);
    // Con diez períodos también (como en 695cf9c): 10 × 19 + 27 = 217 ≤ 232.
    expect(showsAll("fig", Array.from({ length: 10 }, () => "0,0"), 260)).toBe(true);
  });

  it("cuatro períodos con «Cierre @2031» muestran los 4 nombres a 400 px", () => {
    const names = ["Actual", "T1", "Cierre @2031", "Año 2"];
    expect(estimateLabelWidth("Cierre @2031")).toBeLessThanOrEqual(80);
    expect(showsAll("name", names, 400)).toBe(true);
  });

  it("la garantía de C8 sigue en pie: el cubo nunca queda por debajo del ancho medido", () => {
    for (const [name, real] of Object.entries(REAL_NAME_PX)) {
      const bucket = bucketFor(estimateLabelWidth(name), NAME_BUCKETS);
      if (bucket !== undefined) expect(bucket, name).toBeGreaterThanOrEqual(real);
    }
  });

  const NAMES = [
    "Actual", "Año 10", "T1", "+6 meses", "Fase 2B", "Q4-2027", "Etapa 12", "2027-Q4", "PUSHBACK 7", "Cierre @2031",
    "Expansión N", "Rajo & Botadero", "MINA", "ÑUÑOA", "Año 2027", "FASE 10", "Banco 2450", "2026/2027", "KM 14+500",
    "Zona #3", "Fase_3", "Fase (3)", "W-E", "MMXXVII",
  ];
  const FIGURES = ["0,0", "0,1", "1,5", "5,0", "9,9", "10,0", "12,3", "33,3", "99,9", "100,0"];

  it("ninguna decisión queda peor que en 695cf9c: mismas o más cifras y nombres a la vista, 5 anchos", () => {
    let compared = 0;
    const check = (kind: "fig" | "name", texts: readonly string[], width: number): void => {
      const before = showsAll(kind, texts, width, estimateOld);
      const now = showsAll(kind, texts, width);
      compared += 1;
      expect(now || !before, `${kind} n=${texts.length} @${width}: ${texts.join(" | ")}`).toBe(true);
    };
    for (let count = 1; count <= 10; count += 1) {
      for (let start = 0; start + count <= NAMES.length; start += 1) {
        for (const width of CONSOLES) check("name", NAMES.slice(start, start + count), width);
      }
      for (const figure of FIGURES) {
        for (const width of CONSOLES) check("fig", Array.from({ length: count }, () => figure), width);
      }
      for (let start = 0; start + count <= FIGURES.length; start += 1) {
        for (const width of CONSOLES) check("fig", FIGURES.slice(start, start + count), width);
      }
    }
    expect(compared).toBeGreaterThan(600);
  });
});

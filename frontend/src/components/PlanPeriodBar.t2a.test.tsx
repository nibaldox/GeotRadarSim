import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlanPeriodBar } from "./PlanPeriodBar";
import { usePlanStore } from "../store/planStore";
import type { Plan, PlanPeriodId, PlanPeriodTerrain } from "../types/plan";

const scroll = vi.fn();
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
afterEach(() => { cleanup(); usePlanStore.getState().clearPlan(); scroll.mockClear(); });
it.each([false, true])("diez segmentos accesibles y desplazamiento del foco (largos=%s)", (long) => {
  const periods = Array.from({length: 10}, (_, i) => ({id: `P${i + 1}` as PlanPeriodId,
    name: long ? `Fase ${i + 1} ${"larga ".repeat(9)}`.trim() : `T${i + 1}`, date: null, terrainRef: null, areas: [], placements: []}));
  const plan: Plan = {name: "Sintético", minedThresholdM: 2, nextPeriodNumber: 11, nextRadarNumber: 1, radars: [], periods};
  const terrains = new Map(periods.map((p) => [p.id, {key: {epoch: 1}} as PlanPeriodTerrain]));
  usePlanStore.setState({plan, terrains, viewed: {periodId: "P10", revision: 1, terrainKey: {terrain_id: "synthetic", epoch: 1}}});
  render(<PlanPeriodBar />);
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(10);
  for (const p of periods) expect(screen.getByRole("button", {name: p.name})).toHaveAttribute("title", p.name);
  expect(buttons[9]).toHaveAttribute("aria-pressed", "true");
  expect(scroll).toHaveBeenCalledWith({block: "nearest", inline: "nearest"});
  scroll.mockClear();
  fireEvent.focus(buttons[9]!);
  expect(scroll).toHaveBeenCalledWith({block: "nearest", inline: "nearest"});
});

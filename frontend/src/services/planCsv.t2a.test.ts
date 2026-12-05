import { expect, it } from "vitest";
import { buildPlanCsv } from "./planCsv";
import { DEFAULT_QUALITY_POLICY } from "../utils/qualityMetrics";
import type { Plan, PlanPeriodId } from "../types/plan";

it("el CSV conserva los diez períodos completos y en orden", () => {
  const periods = Array.from({length: 10}, (_, i) => ({id: `P${i + 1}` as PlanPeriodId, name: `Fase ${i + 1}`, date: null, terrainRef: null, areas: [], placements: []}));
  const plan: Plan = {name: "Sintético", minedThresholdM: 2, nextPeriodNumber: 11, nextRadarNumber: 1, radars: [], periods};
  const csv = buildPlanCsv({plan, views: new Map(periods.map(p => [p.id, []])), unions: new Map(), policy: DEFAULT_QUALITY_POLICY, metric: "INCIDENCE", now: new Date(2026, 11, 4)});
  const rows = csv.split("\n").filter(line => /^\d+,/.test(line));
  expect(rows).toHaveLength(10);
  expect(rows.map(row => row.split(",").slice(0, 2))).toEqual(periods.map((p, i) => [String(i + 1), p.name]));
});

import { describe, it, expect } from "vitest";
import { usePlanStore } from "./planStore";
import { parsePlanDocument, serializePlanDocument } from "../services/planDocument";
import type { Plan, PlanPeriodId } from "../types/plan";


const plan = (count: number): Plan => ({ name: "Sintético", minedThresholdM: 2, nextPeriodNumber: count + 1, nextRadarNumber: 1, radars: [], periods: Array.from({length: count}, (_, i) => ({id: `P${i + 1}` as PlanPeriodId, name: `Fase ${i + 1}`, date: null, terrainRef: null, areas: [], placements: []})) });
describe("hasta diez períodos", () => {
  it("agrega el décimo y rechaza el undécimo", () => {
    usePlanStore.setState({plan: plan(9), error: null});
    usePlanStore.getState().addPeriod();
    expect(usePlanStore.getState().plan!.periods).toHaveLength(10);
    usePlanStore.getState().addPeriod();
    expect(usePlanStore.getState().error).toBe("Un plan admite hasta 10 períodos.");
    expect(usePlanStore.getState().plan!.periods).toHaveLength(10);
  });
  it("el mensaje usa la constante, no un literal", async () => {
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName) as { readFileSync(path: string, encoding: string): string };
    const source = fs.readFileSync("src/store/planStore.ts", "utf8");
    expect(source).toMatch(/Un plan admite hasta \$\{PLAN_MAX_PERIODS\} períodos/);
  });
  it("abre JSON v1 con diez y rechaza once con el error existente", () => {
    const json = serializePlanDocument(plan(10), "2026-12-04T15:30:00");
    expect(parsePlanDocument(json).periods).toHaveLength(10);
    const doc = JSON.parse(json);
    doc.plan.periods.push({...doc.plan.periods[9], id: "P11"});
    doc.plan.nextPeriodNumber = 12;
    expect(() => parsePlanDocument(JSON.stringify(doc))).toThrow("El archivo no es un plan válido de GeotRadarSim.");
  });
});

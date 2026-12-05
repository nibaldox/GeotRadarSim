import { expect, it } from "vitest";

it("cargar el ejemplo no crea una suscripción al store", async () => {
  const { readFileSync } = await import("node:" + "fs");
  const source: string = readFileSync("src/components/PlanningPanel.tsx", "utf8");
  const body = source.split("const loadExample = (): void => {")[1]?.split("const startEmpty")[0];
  expect(body).toBeTruthy();
  expect(body).not.toContain("usePlanStore.subscribe");
});

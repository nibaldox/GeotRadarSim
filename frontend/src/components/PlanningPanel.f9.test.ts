import { describe, expect, it } from "vitest";

describe("controles de la barra de períodos", () => {
  it("restaura los eventos de ratón en progreso y alerta y los separa del terreno", async () => {
    const { readFileSync } = await import("node:" + "fs");
    const css: string = readFileSync("src/components/PlanningPanel.css", "utf8");
    for (const name of ["plan-analyze-progress", "plan-error"]) {
      const rule = css.match(new RegExp(`\\.plan-period-bar\\s+\\.${name}\\s*\\{([^}]*)\\}`, "u"));
      expect(rule, `falta la regla de ${name}`).not.toBeNull();
      expect(rule?.[1]).toMatch(/pointer-events\s*:\s*auto/u);
      expect(rule?.[1]).toMatch(/background\s*:\s*var\(--kpi-bg\)/u);
      expect(rule?.[1]).toMatch(/border\s*:/u);
    }
  });
});

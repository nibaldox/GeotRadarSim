import { captureEvaluatedPlan, PlanExportError } from "../report/planReportAction";
import { planExportFilename } from "../report/planReport";
import { buildPlanCsv } from "./planCsv";

export { PlanExportError } from "../report/planReportAction";

/** Misma firma de vigencia que el PDF, sin título (§9.2). */
export async function preparePlanCsv(): Promise<{ blob: Blob; filename: string }> {
  const captured = await captureEvaluatedPlan(null);
  const snapshot = captured.refresh();
  const now = new Date();
  let csv: string;
  try {
    csv = buildPlanCsv({ ...snapshot, now });
  } catch (error) {
    console.warn("No se pudo generar el CSV del plan.", error);
    throw new PlanExportError("FAILED", "No se pudo generar el CSV del plan.");
  }
  if (!captured.current()) throw new PlanExportError("STALE", "El plan cambió mientras se generaba; vuelve a intentarlo.");
  return { blob: new Blob([csv], { type: "text/csv;charset=utf-8;" }), filename: planExportFilename(now, "csv") };
}

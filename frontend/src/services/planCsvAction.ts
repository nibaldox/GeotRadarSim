import { PlanExportError } from "../report/planReportAction";
export { PlanExportError } from "../report/planReportAction";

export async function preparePlanCsv(): Promise<{ blob: Blob; filename: string }> {
  throw new PlanExportError("NOT_READY", "La exportación del plan aún no está disponible.");
}

export class PlanExportError extends Error {
  constructor(readonly code: "NOT_READY" | "STALE" | "FAILED", message: string) {
    super(message);
    this.name = "PlanExportError";
  }
}

export async function preparePlanReport(_opts?: { title?: string }): Promise<{ blob: Blob; filename: string }> {
  throw new PlanExportError("NOT_READY", "La exportación del plan aún no está disponible.");
}

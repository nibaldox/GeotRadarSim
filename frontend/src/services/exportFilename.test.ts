import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";
import { reportFixture3 } from "../report/fixtures";
import * as modelModule from "../report/reportModel";
import * as coverModule from "../report/reportCover3d";
import { prepareManagementReport } from "../report/reportAction";
import type { ReportInputs } from "../report/reportModel";
import { analysisExportFilename } from "./exportActions";

const key = { terrain_id: "sintetico-1", epoch: 1 };
const snapshot = { terrainKey: key } as ReportInputs["snapshot"];
const result = {} as ReportInputs["result"];
const stampOf = (filename: string): string => /(\d{4}-\d{2}-\d{2}-\d{4})\.pdf$/.exec(filename)![1]!;

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("sello de fecha de los exportes del análisis", () => {
  it.each([
    new Date(2026, 10, 22, 9, 5),
    new Date(2027, 0, 3, 0, 7),
    new Date(2026, 11, 31, 23, 59),
    new Date(2026, 5, 9, 12, 0),
  ])("coincide con el del informe para reunión para la misma fecha %s", async (instant) => {
    useAnalysisStore.setState({
      activeSnapshot: snapshot, losResult: result, terrainKey: key, terrainTransitioning: false, loading: false,
      multiLoading: false,
    });
    useTerrainStore.setState({ terrainKey: key, metadata: { terrain_id: key.terrain_id } as never, loading: false });
    vi.spyOn(modelModule, "captureReportInputs").mockReturnValue({ snapshot, result } as ReportInputs);
    vi.spyOn(modelModule, "buildReportModel")
      .mockReturnValue({ ...reportFixture3(), createdAtIso: instant.toISOString() });
    vi.spyOn(coverModule, "renderReportCover3d").mockRejectedValue(new Error("sin portada"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const meeting = await prepareManagementReport({});
    const technical = analysisExportFilename("informe-tecnico", "pdf", instant);
    expect(stampOf(technical)).toBe(stampOf(meeting.filename));
  });
});

import { afterEach, expect, it, vi } from "vitest";
import { useAnalysisStore } from "./analysisStore";
import * as api from "../services/api";
vi.mock("../services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/api")>();
  return { ...actual, runLOSAnalysis: vi.fn(async () => ({job_id:"job",status:"PENDING" as const})), getLOSJob: vi.fn(), cancelLOSAnalysis: vi.fn(), releaseLOSJob: vi.fn() };
});
afterEach(() => vi.useRealTimers());
it("sin catálogo, resolveRadar aporta el perfil real", async () => {
  vi.useFakeTimers();
  vi.mocked(api.getLOSJob).mockResolvedValue({job_id:"job",status:"COMPLETED",created_at:"",result:{ shadow_grid:[[false]],cell_states:new Uint8Array([5]),grid_rows:1,grid_cols:1,resolution:1,coverage_polygon:[],coverage_pct:100,completeness_pct:100,visible_area_m2:1,shadow_zones:[] }});
  useAnalysisStore.setState({radars:[],selectedRadarId:"chcnav-ps-2000",radarPosition:{x:0,y:0,z:0},scanTimeOverride:null,terrainKey:null,terrainTransitioning:false,history:[],deployedRadars:[]});
  await useAnalysisStore.getState().runAnalysis("t"); await vi.runAllTimersAsync();
  expect(useAnalysisStore.getState().activeSnapshot?.radars[0]?.scan).toEqual({timeMin:2,overridden:false,factorySweepDeg:360});
});

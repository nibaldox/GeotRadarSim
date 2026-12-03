import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { RadarControls } from "./RadarControls";
import { useAnalysisStore } from "../store/analysisStore";
import { listRadars } from "../services/api";

it("redondea minutos del perfil sin alterar el valor", async () => {
  localStorage.setItem("geotradar-collapse-radar-params", "false");
  const radars = await listRadars();
  const value = 0.1 + 0.2;
  const radar = { ...radars[0]!, scan_time_min: value };
  useAnalysisStore.setState({ radars: [radar], selectedRadarId: radar.model_id, scanTimeOverride: null, terrainTransitioning: false });
  render(<RadarControls />);
  expect(screen.getByLabelText("Tiempo de escaneo (min)")).toHaveAttribute("placeholder", "0.3");
  expect(screen.getByText(/barrido completo en 0\.3 min/)).toBeInTheDocument();
  expect(radar.scan_time_min).toBe(value);
});

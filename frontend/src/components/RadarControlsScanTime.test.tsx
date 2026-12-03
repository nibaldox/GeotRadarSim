import { beforeEach, expect, it } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { RadarControls } from "./RadarControls";
import { useAnalysisStore } from "../store/analysisStore";
import { listRadars } from "../services/api";

beforeEach(() => { localStorage.clear(); localStorage.setItem("geotradar-collapse-radar-params", "false"); });

it("permite ajustar el tiempo del perfil, invalida y lo limpia al cambiar de radar", async () => {
  const radars = await listRadars();
  useAnalysisStore.setState({ radars, selectedRadarId: "groundprobe-ssr-fx", scanTimeOverride: null, rangeMinOverride: null, rangeMaxOverride: null, elMinOverride: null, elMaxOverride: null, azCenterOverride: null, azWidthOverride: null, terrainTransitioning: false, losResult: {} as never });
  render(<RadarControls />);
  const field = screen.getByLabelText("Tiempo de escaneo (min)");
  expect(field).toHaveAttribute("placeholder", "4");
  expect(screen.getByText(/barrido completo en 4 min/)).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "4" } });
  expect(screen.getByRole("button", { name: /Parámetros.*de fábrica/ })).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "5" } });
  expect(useAnalysisStore.getState().losResult).toBeNull();
  expect(screen.getByRole("button", { name: /Parámetros.*1 ajustado/ })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Modelo de radar"), { target: { value: "chcnav-ps-2000" } });
  expect(field).toHaveValue(null);
  expect(field).toHaveAttribute("placeholder", "2");
  act(() => useAnalysisStore.setState({ terrainTransitioning: true }));
  expect(field).toBeDisabled();
});

it("valida y guarda el tiempo del perfil personalizado", async () => {
  const radars = await listRadars();
  useAnalysisStore.setState({ radars, selectedRadarId: null, terrainTransitioning: false });
  render(<RadarControls />);
  fireEvent.click(screen.getByRole("button", { name: "Radar personalizado" }));
  const form = within(screen.getByRole("group", { name: "Nuevo radar personalizado" }));
  const input = form.getByLabelText("Tiempo de escaneo (min)");
  expect(input).toHaveValue(4);
  act(() => useAnalysisStore.setState({ terrainTransitioning: true }));
  expect(input).toBeDisabled();
  act(() => useAnalysisStore.setState({ terrainTransitioning: false }));
  fireEvent.change(form.getByLabelText("Nombre"), { target: { value: "Modelo nuevo" } });
  fireEvent.change(input, { target: { value: "61" } });
  fireEvent.click(form.getByRole("button", { name: "Guardar" }));
  expect(form.getByRole("alert")).toHaveTextContent("El tiempo de escaneo debe estar entre 0,1 y 60 min.");
  fireEvent.change(input, { target: { value: "3" } });
  fireEvent.click(form.getByRole("button", { name: "Guardar" }));
  expect(JSON.parse(localStorage.getItem("geotradar-custom-radars-v1") ?? "[]")[0]?.scanTimeMin).toBe(3);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Clock, PerspectiveCamera, Quaternion } from "three";
import type { CanvasProps } from "@react-three/fiber";
import { TerrainViewer } from "./TerrainViewer";
import { useAnalysisStore } from "../store/analysisStore";
import { useTerrainStore } from "../store/terrainStore";

const gizmoLabels: unknown[] = [];
const root = { camera: new PerspectiveCamera(), clock: new Clock(), invalidate: vi.fn() };
const canvasProps = vi.fn<(props: CanvasProps) => void>();
let startTween: () => void;

vi.mock("@react-three/fiber", async () => {
  const React = await import("react");
  return {
    Canvas: (props: CanvasProps) => {
      canvasProps(props);
      return React.createElement("div", null, props.children);
    },
    useThree: () => root,
  };
});

vi.mock("@react-three/drei", async () => {
  const React = await import("react");
  return {
    OrbitControls: () => null,
    GizmoHelper: ({ children, onTarget }: { children: import("react").ReactNode; onTarget: () => void }) => {
      startTween = onTarget;
      return React.createElement(React.Fragment, null, children);
    },
    GizmoViewport: (props: { labels?: unknown }) => { gizmoLabels.push(props.labels); return null; },
  };
});

describe("viewer camera and axis gizmo", () => {
  beforeEach(() => {
    root.invalidate.mockClear();
    const grid = [[0, 0], [0, 0]];
    useAnalysisStore.setState({ terrainKey: { terrain_id: "t", epoch: 1 }, terrainTransitioning: false });
    useTerrainStore.setState({
      grid,
      metadata: { terrain_id: "t", bounds: { min_x: 0, min_y: 0, max_x: 1, max_y: 1, min_z: 0, max_z: 0 }, resolution: 1, grid_rows: 2, grid_cols: 2 },
      terrainKey: { terrain_id: "t", epoch: 1 },
      terrainEpoch: 1,
    });
  });

  it("labels +X as East, +Y as elevation (Z) and +Z as South, because North is −Z in the scene", () => {
    render(<TerrainViewer />);
    expect(gizmoLabels.length).toBeGreaterThan(0);
    expect(gizmoLabels[gizmoLabels.length - 1]).toEqual(["E", "Z", "S"]);
  });

  it("preserves the last frame for PNG and requests a new one only on camera changes", () => {
    const { rerender } = render(<TerrainViewer />);
    expect(canvasProps).toHaveBeenCalledWith(expect.objectContaining({
      frameloop: "demand", gl: expect.objectContaining({ preserveDrawingBuffer: true }),
    }));
    expect(root.invalidate).toHaveBeenCalledTimes(1);
    rerender(<TerrainViewer />);
    expect(root.invalidate).toHaveBeenCalledTimes(1);
    act(() => useTerrainStore.setState({ grid: [[0, 1], [2, 3]] }));
    expect(root.invalidate).toHaveBeenCalledTimes(2);

    // No controls or renderer in this test to update the gizmo's matrix for us.
    const names = ["Vista en planta", "Vista frontal", "Vista lateral", "Vista isométrica"];
    for (const [i, name] of names.entries()) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(root.invalidate).toHaveBeenCalledTimes(i + 3);
      const rotation = new Quaternion().setFromRotationMatrix(root.camera.matrix);
      expect(rotation.angleTo(root.camera.quaternion)).toBeLessThan(1e-6);
    }
  });

  it("excludes time spent idle from the first gizmo animation step", () => {
    render(<TerrainViewer />);
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      root.clock.start();
      now.mockReturnValue(5_000);
      startTween();
      now.mockReturnValue(5_016);
      expect(root.clock.getDelta()).toBeCloseTo(0.016);
    } finally {
      now.mockRestore();
    }
  });
});

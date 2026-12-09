import { describe, expect, it } from "vitest";
import { readStlMesh, rasterizeStlMesh } from "./stlTin";

type Point = [number, number, number];
type Triangle = [Point, Point, Point];

const NODATA_MESSAGE = /El STL no cubre ningún nodo/;
const BUDGET_MESSAGE = /demasiados triángulos superpuestos/;

function binaryStl(triangles: Triangle[], trailingBytes = 0): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + triangles.length * 50 + trailingBytes);
  const view = new DataView(buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((triangle, index) => {
    triangle.forEach(([x, y, z], vertexIndex) => {
      const offset = 84 + index * 50 + 12 + vertexIndex * 12;
      view.setFloat32(offset, x, true);
      view.setFloat32(offset + 4, y, true);
      view.setFloat32(offset + 8, z, true);
    });
  });
  return buffer;
}

function asciiStl(triangles: Triangle[]): ArrayBuffer {
  const lines = ["solid tin"];
  for (const triangle of triangles) {
    lines.push("  facet normal 0 0 1", "    outer loop");
    for (const [x, y, z] of triangle) lines.push(`      vertex ${x} ${y} ${z}`);
    lines.push("    endloop", "  endfacet");
  }
  lines.push("endsolid tin");
  return new TextEncoder().encode(lines.join("\n")).buffer as ArrayBuffer;
}

/** Rectangle [x0,x1]×[y0,y1] at constant z as two triangles; `flip` picks the other diagonal. */
function rectangle(x0: number, y0: number, x1: number, y1: number, z: number, flip = false): Triangle[] {
  if (flip) {
    return [
      [[x0, y0, z], [x1, y0, z], [x0, y1, z]],
      [[x1, y0, z], [x1, y1, z], [x0, y1, z]],
    ];
  }
  return [
    [[x0, y0, z], [x1, y0, z], [x1, y1, z]],
    [[x0, y0, z], [x1, y1, z], [x0, y1, z]],
  ];
}

/**
 * n × n tiles of `tile` m (10 m by default) on a plane z = 100 + 0.25·x − 0.125·y (x, y relative to the origin).
 * Interior vertices are displaced by multiples of `step` m so that many grid nodes fall exactly on edges and
 * vertices; diagonals alternate.
 */
function planeMesh(originX: number, originY: number, n = 20, tile = 10, step = 0.5): Triangle[] {
  const vertex = (i: number, j: number): Point => {
    const interior = i > 0 && j > 0 && i < n && j < n;
    const dx = interior ? (((i * 7 + j * 3) % 5) - 2) * step : 0;
    const dy = interior ? (((i * 3 + j * 5) % 5) - 2) * step : 0;
    const localX = i * tile + dx;
    const localY = j * tile + dy;
    return [originX + localX, originY + localY, 100 + 0.25 * localX - 0.125 * localY];
  };
  const triangles: Triangle[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = vertex(i, j);
      const b = vertex(i + 1, j);
      const c = vertex(i + 1, j + 1);
      const d = vertex(i, j + 1);
      if ((i + j) % 2 === 0) triangles.push([a, b, c], [a, c, d]);
      else triangles.push([a, b, d], [b, c, d]);
    }
  }
  return triangles;
}

/** Fan from a lattice node `(originX, originY)` over a square of `side` m whose rim points sit every `resolution`. */
function latticeFan(originX: number, originY: number, side: number, resolution: number): Triangle[] {
  const steps = Math.round(side / resolution);
  const rim: Point[] = [];
  for (let k = 0; k <= steps; k++) rim.push([originX + side, originY + k * resolution, 10]);
  for (let k = 1; k <= steps; k++) rim.push([originX + side - k * resolution, originY + side, 10]);
  const fan: Triangle[] = [];
  for (let k = 0; k + 1 < rim.length; k++) fan.push([[originX, originY, 10], rim[k]!, rim[k + 1]!]);
  return fan;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function reverseWinding(triangles: Triangle[]): Triangle[] {
  return triangles.map(([a, b, c]) => [a, c, b] as Triangle);
}

function rasterize(buffer: ArrayBuffer, resolution: number, options: { maxVisits?: number } = {}) {
  const { mesh, extent } = readStlMesh(buffer);
  return rasterizeStlMesh(mesh, resolution, extent, "dtm", options);
}

function countNaN(grid: number[][]): number {
  return grid.reduce((sum, row) => sum + row.filter((z) => Number.isNaN(z)).length, 0);
}

function maxPlaneError(grid: number[][], resolution: number): number {
  let worst = 0;
  grid.forEach((row, r) => row.forEach((z, c) => {
    const expected = 100 + 0.25 * (c * resolution) - 0.125 * (r * resolution);
    worst = Math.max(worst, Math.abs(z - expected));
  }));
  return worst;
}

function sameBits(a: number[][], b: number[][]): boolean {
  return a.length === b.length && a.every((row, r) => row.length === b[r]!.length
    && row.every((z, c) => Object.is(z, b[r]![c]!)));
}

describe("stlTin — readStlMesh", () => {
  it("reads binary meshes without copying and measures the extent of every vertex", () => {
    const triangles: Triangle[] = [[[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[-2, -4, -6], [0, 0, 0], [1, 1, 1]]];
    const { mesh, extent } = readStlMesh(binaryStl(triangles));
    expect(mesh.kind).toBe("binary");
    expect(mesh.triangleCount).toBe(2);
    expect(extent).toEqual({ minX: -2, maxX: 7, minY: -4, maxY: 8, minZ: -6, maxZ: 9 });
  });

  it("reads ASCII meshes keeping every facet and the same extent", () => {
    const triangles: Triangle[] = [[[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[-2, -4, -6], [0, 0, 0], [1, 1, 1]]];
    const { mesh, extent } = readStlMesh(asciiStl(triangles));
    expect(mesh.kind).toBe("ascii");
    expect(mesh.triangleCount).toBe(2);
    expect(extent).toEqual({ minX: -2, maxX: 7, minY: -4, maxY: 8, minZ: -6, maxZ: 9 });
    if (mesh.kind === "ascii") expect(Array.from(mesh.coords.subarray(0, 9))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("accepts extra bytes after the last binary facet and a binary header that starts with 'solid'", () => {
    const buffer = binaryStl(rectangle(0, 0, 5, 5, 1), 7);
    new Uint8Array(buffer, 0, 5).set(new TextEncoder().encode("solid"));
    const { mesh } = readStlMesh(buffer);
    expect(mesh.kind).toBe("binary");
    expect(mesh.triangleCount).toBe(2);
  });

  it("keeps the current error messages", () => {
    expect(() => readStlMesh(new ArrayBuffer(10))).toThrow("Invalid STL file size: binary header is truncated");
    const truncated = binaryStl(rectangle(0, 0, 5, 5, 1)).slice(0, 150);
    expect(() => readStlMesh(truncated)).toThrow("Truncated binary STL: expected 184 bytes, received 150");
    expect(() => readStlMesh(binaryStl([]))).toThrow("No usable points found in file");
    const broken = new TextEncoder().encode("solid x\nfacet nope\nendsolid x").buffer as ArrayBuffer;
    expect(() => readStlMesh(broken)).toThrow("Invalid ASCII STL: expected 'facet normal nx ny nz'");
  });

  it("rejects a non-finite coordinate in any facet, including the last one", () => {
    const triangles = [...rectangle(0, 0, 5, 5, 1), ...rectangle(5, 0, 10, 5, 1)];
    const buffer = binaryStl(triangles);
    new DataView(buffer).setFloat32(84 + 3 * 50 + 12 + 24 + 8, Number.NaN, true);
    expect(() => readStlMesh(buffer)).toThrow("Invalid binary STL: vertex coordinates must be finite");
  });
});

describe("stlTin — rasterizeStlMesh", () => {
  it("reproduces a plane exactly (binary, vertices on edges and nodes)", () => {
    const { grid, metadata } = rasterize(binaryStl(planeMesh(0, 0)), 1);
    expect(metadata.grid_rows).toBe(201);
    expect(metadata.grid_cols).toBe(201);
    expect(grid).toHaveLength(201);
    expect(grid[0]).toHaveLength(201);
    expect(countNaN(grid)).toBe(0);
    expect(maxPlaneError(grid, 1)).toBeLessThanOrEqual(1e-9);
  });

  it("reproduces a plane exactly with UTM-sized ASCII coordinates", () => {
    const { grid, metadata } = rasterize(asciiStl(planeMesh(350000.25, 6400000.75)), 0.5);
    expect(metadata.grid_rows).toBe(401);
    expect(metadata.grid_cols).toBe(401);
    expect(countNaN(grid)).toBe(0);
    expect(maxPlaneError(grid, 0.5)).toBeLessThanOrEqual(1e-9);
  });

  it("fills a coarse mesh (two triangles over a 100 m square) without holes", () => {
    // The point-cloud IDW left NaN nodes here; the rasterizer covers the whole square.
    const { grid } = rasterize(binaryStl(rectangle(0, 0, 100, 100, 3)), 1);
    expect(grid).toHaveLength(101);
    expect(grid.every((row) => row.length === 101 && row.every((z) => z === 3))).toBe(true);
  });

  it("is watertight across a fan of 2000 slivers sharing one vertex", () => {
    const rim: Point[] = [];
    for (let k = 0; k <= 1000; k++) rim.push([100, k * 0.1, 10 + (100 + k * 0.1) / 20]);
    for (let k = 1; k <= 1000; k++) rim.push([100 - k * 0.1, 100, 10 + (200 - k * 0.1) / 20]);
    const fan: Triangle[] = [];
    for (let k = 0; k + 1 < rim.length; k++) fan.push([[0, 0, 10], rim[k]!, rim[k + 1]!]);
    expect(fan).toHaveLength(2000);
    const { grid } = rasterize(binaryStl(fan), 1);
    expect(grid).toHaveLength(101);
    expect(countNaN(grid)).toBe(0);
    for (const row of grid) for (const z of row) expect(z >= 10 - 1e-4 && z <= 20 + 1e-4).toBe(true);
  });

  it("has no interior cracks along rays that cross nodes through inexact vertices", () => {
    // Fan from a lattice node; each ray has a coprime direction (p, q), so it passes exactly through nodes
    // (k·p, k·q), but its far vertex (origin + t·(p, q), t not an integer) is only a rounded double. Both triangles
    // of a ray must agree on those nodes. (Since the node snap, vertices that are a rounding error from a node are
    // exact, so no fixture found makes a non-canonical edge function crack; this is a regression guard only.)
    const [originX, originY] = [12.3, 5.651];
    const directions: Array<[number, number]> = [];
    for (let p = 0; p <= 12; p++) {
      for (let q = 0; q <= 12; q++) {
        if (gcd(p, q) === 1) directions.push([p, q]);
      }
    }
    directions.sort(([p1, q1], [p2, q2]) => Math.atan2(q1, p1) - Math.atan2(q2, p2));
    const rim: Point[] = directions.map(([p, q], k) => {
      const t = (28.5 + 0.37 * (k % 7)) / Math.hypot(p, q);
      return [originX + t * p, originY + t * q, 10];
    });
    const fan: Triangle[] = [];
    for (let k = 0; k + 1 < rim.length; k++) fan.push([[originX, originY, 10], rim[k]!, rim[k + 1]!]);
    // A far-away facet moves the grid origin so that the apex sits on node (5, 3), not on (0, 0).
    fan.push([[originX - 5, originY - 3, 10], [originX - 4, originY - 3, 10], [originX - 5, originY - 2, 10]]);
    const { grid } = rasterize(asciiStl(fan), 1);
    // Every node closer than 27 m to the apex is inside the star-shaped polygon (all rim points are > 28 m away).
    let cracks = 0;
    grid.forEach((row, r) => row.forEach((z, c) => {
      if (Number.isNaN(z) && r >= 3 && c >= 5 && (c - 5) ** 2 + (r - 3) ** 2 <= 27 * 27) cracks++;
    }));
    expect(cracks).toBe(0);
  });

  it("leaves NaN exactly on the interior nodes of a missing tile", () => {
    const triangles: Triangle[] = [];
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        if (i === 1 && j === 1) continue;
        triangles.push(...rectangle(i * 10, j * 10, i * 10 + 10, j * 10 + 10, 50 + i + j, (i + j) % 2 === 1));
      }
    }
    const { grid } = rasterize(binaryStl(triangles), 1);
    expect(grid).toHaveLength(31);
    let nodata = 0;
    grid.forEach((row, r) => row.forEach((z, c) => {
      const interior = r > 10 && r < 20 && c > 10 && c < 20;
      expect(Number.isNaN(z)).toBe(interior);
      if (interior) nodata++;
    }));
    expect(nodata).toBe(81);
  });

  it("keeps the highest z where triangles overlap", () => {
    const low = rectangle(0, 0, 10, 10, 5);
    const high = rectangle(0, 0, 10, 10, 7);
    for (const triangles of [[...low, ...high], [...high, ...low]]) {
      const { grid } = rasterize(binaryStl(triangles), 1);
      expect(grid.every((row) => row.every((z) => z === 7))).toBe(true);
    }
    // Partial overlap: the maximum wins in the intersection (x in [5, 10]), each layer is itself elsewhere.
    const left = rectangle(0, 0, 10, 10, 7);
    const right = rectangle(5, 0, 15, 10, 5);
    const { grid } = rasterize(binaryStl([...left, ...right]), 1);
    expect(grid[0]).toHaveLength(16);
    for (const row of grid) row.forEach((z, c) => expect(z).toBe(c <= 10 ? 7 : 5));
  });

  it("gives the same bits whatever the triangle order and winding", () => {
    const layers: Triangle[] = [
      ...planeMesh(0, 0, 6),
      ...rectangle(7.5, 7.5, 40.25, 33.5, 140, true),
      ...rectangle(20, 5, 55, 50, 95),
    ];
    const reference = rasterize(binaryStl(layers), 1).grid;
    expect(countNaN(reference)).toBe(0);
    const reordered = rasterize(binaryStl(reverseWinding(layers).reverse()), 1).grid;
    expect(sameBits(reference, reordered)).toBe(true);
    const shuffled = layers.filter((_, i) => i % 2 === 0).concat(layers.filter((_, i) => i % 2 === 1));
    expect(sameBits(reference, rasterize(binaryStl(shuffled), 1).grid)).toBe(true);
  });

  it("skips vertical triangles and lets the upper bench cover the wall line", () => {
    const wall: Triangle[] = [
      [[10, 0, 20], [10, 10, 20], [10, 10, 10]],
      [[10, 0, 20], [10, 10, 10], [10, 0, 10]],
    ];
    const triangles = [...rectangle(0, 0, 10, 10, 20), ...rectangle(10, 0, 20, 10, 10), ...wall];
    const { grid } = rasterize(binaryStl(triangles), 1);
    expect(countNaN(grid)).toBe(0);
    for (const row of grid) row.forEach((z, c) => expect(z).toBe(c <= 10 ? 20 : 10));
  });

  it("fails when no node is covered (only vertical or degenerate triangles)", () => {
    const wall: Triangle[] = [
      [[0, 0, 0], [10, 10, 0], [10, 10, 5]],
      [[0, 0, 0], [10, 10, 5], [0, 0, 5]],
    ];
    expect(() => rasterize(binaryStl(wall), 1)).toThrow(NODATA_MESSAGE);
    const slivers: Triangle[] = [[[0.2, 0.2, 1], [0.8, 0.2, 1], [0.5, 0.8, 1]], [[0, 0, 1], [20, 20, 1], [5, 5, 1]]];
    expect(() => rasterize(binaryStl(slivers), 1)).toThrow(NODATA_MESSAGE);
  });

  it("reports metadata like generateDTM with the z range of the vertices", () => {
    const { mesh, extent } = readStlMesh(binaryStl([
      ...rectangle(0.5, 2.25, 10.5, 7.25, 40),
      ...rectangle(0.5, 2.25, 3, 3, 90),
    ]));
    const result = rasterizeStlMesh(mesh, 2, extent, "sample");
    expect(result.warnings).toEqual([]);
    expect(result.metadata).toEqual({
      terrain_id: "sample-0-2-2",
      bounds: { min_x: 0.5, min_y: 2.25, min_z: 40, max_x: 10.5, max_y: 6.25, max_z: 90 },
      resolution: 2,
      grid_rows: 3,
      grid_cols: 6,
    });
    expect(result.grid).toHaveLength(3);
    expect(result.grid[0]).toHaveLength(6);
  });

  it("validates resolution and grid size before allocating", () => {
    const buffer = binaryStl(rectangle(0, 0, 2000, 2000, 1));
    expect(() => rasterize(buffer, 0)).toThrow(RangeError);
    expect(() => rasterize(buffer, Number.NaN)).toThrow(RangeError);
    expect(() => rasterize(buffer, 1)).toThrow(/celdas/);
  });

  it("stops overlapping layers beyond the work budget, and accepts them with the default budget", () => {
    const layers: Triangle[] = [];
    for (let k = 0; k < 50; k++) layers.push(...rectangle(0, 0, 20, 20, k));
    const buffer = binaryStl(layers);
    expect(() => rasterize(buffer, 1, { maxVisits: 1000 })).toThrow(BUDGET_MESSAGE);
    expect(() => rasterize(buffer, 1, { maxVisits: 1000 })).toThrow(RangeError);
    const { grid } = rasterize(buffer, 1);
    expect(grid.every((row) => row.every((z) => z === 49))).toBe(true);
  });

  it("leaves no missing border row or column when decimal coordinates make u, v inexact", () => {
    const resolution = 0.1;
    const { grid } = rasterize(asciiStl(latticeFan(0.3, 0.7, 30, resolution)), resolution);
    expect(grid).toHaveLength(301);
    expect(grid[0]).toHaveLength(301);
    expect(countNaN(grid)).toBe(0);
    expect(grid[300]!.every(Number.isFinite)).toBe(true);
    expect(grid.every((row) => Number.isFinite(row[300]!))).toBe(true);
  });

  it("reproduces a plane with a non-dyadic decimal UTM origin (vertices every 1.5 m)", () => {
    const { grid, metadata } = rasterize(asciiStl(planeMesh(350000.3, 6400000.7, 20, 1.5, 0.25)), 0.5);
    expect(metadata.grid_rows).toBe(61);
    expect(metadata.grid_cols).toBe(61);
    expect(countNaN(grid)).toBe(0);
    expect(maxPlaneError(grid, 0.5)).toBeLessThanOrEqual(1e-9);
  });

  it("reproduces a plane whose origin and resolution are not binary fractions (0.1 m nodes)", () => {
    // Without the node snap, the last row of nodes (u, v off by ~1e-14) is left empty here.
    const { grid, metadata } = rasterize(asciiStl(planeMesh(1000.1, 2000.2, 20, 1.5, 0.1)), 0.1);
    expect(metadata.grid_rows).toBe(301);
    expect(metadata.grid_cols).toBe(301);
    expect(countNaN(grid)).toBe(0);
    expect(maxPlaneError(grid, 0.1)).toBeLessThanOrEqual(1e-9);
  });

  it("snaps a vertex within 1e-9 nodes of a node, but not one that is 1e-6 nodes away", () => {
    // The hypotenuse runs from (0, 0) to (10, y): it only passes through node (5, 5) when y is snapped to 10.
    // ASCII keeps the double value (10 - 1e-10 is not representable in float32).
    const gridWithApexY = (y: number) => rasterize(asciiStl([[[0, 0, 1], [10, 0, 1], [10, y, 1]]]), 1).grid;
    expect(gridWithApexY(10 - 1e-10)[5]![5]).toBe(1);
    expect(gridWithApexY(10 - 1e-6)[5]![5]).toBeNaN();
    expect(gridWithApexY(10 - 1e-6)[4]![5]).toBe(1);
  });
});

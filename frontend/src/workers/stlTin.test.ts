import { describe, expect, it } from "vitest";
import { gridNodeCountForSpan } from "../utils/terrainLimits";
import { generateDTM } from "./terrainDtm";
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

const SURFACE: Triangle[] = [
  [[0, 0, 0], [4, 0, 1], [4, 4, 3]],
  [[0, 0, 0], [4, 4, 3], [0, 4, 2]],
];

/** The ASCII text of `asciiStl`, to edit it before encoding. */
function asciiText(triangles: Triangle[], name = "t"): string {
  const lines = [`solid ${name}`];
  for (const triangle of triangles) {
    lines.push("facet normal 0 0 1", "outer loop");
    for (const [x, y, z] of triangle) lines.push(`vertex ${x} ${y} ${z}`);
    lines.push("endloop", "endfacet");
  }
  lines.push(`endsolid ${name}`);
  return lines.join("\n");
}

const encodeText = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** `text` with `from` replaced by `to`; fails if `from` is absent so a table row cannot silently test nothing. */
function edited(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`fixture has no '${from}'`);
  return text.replace(from, to);
}

function binaryWithHeader(triangles: Triangle[], header: string, trailingBytes = 0): ArrayBuffer {
  const buffer = binaryStl(triangles, trailingBytes);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode(header).subarray(0, 80));
  return buffer;
}

function withCount(buffer: ArrayBuffer, count: number): ArrayBuffer {
  new DataView(buffer).setUint32(80, count, true);
  return buffer;
}

function withFloat(buffer: ArrayBuffer, byteOffset: number, value: number): ArrayBuffer {
  new DataView(buffer).setFloat32(byteOffset, value, true);
  return buffer;
}

function readMessage(buffer: ArrayBuffer): string {
  try {
    const { mesh } = readStlMesh(buffer);
    return `OK ${mesh.kind} ${mesh.triangleCount}`;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("stlTin — readStlMesh: exact outcome for hostile and borderline files (DESIGN §3: messages unchanged)", () => {
  const text = asciiText(SURFACE);
  const surfaceBytes = (): ArrayBuffer => binaryWithHeader(SURFACE, "binary surface");
  // Second vertex of the second facet, third coordinate: z of vertex (4, 4, 3) in the binary layout.
  const secondFacetVertexZ = 84 + 50 + 12 + 24;
  const rows: Array<[string, () => ArrayBuffer, string]> = [
    ["valid ASCII", () => encodeText(text), "OK ascii 2"],
    ["ASCII in upper case (keywords are case-insensitive)", () => encodeText(text.toUpperCase()), "OK ascii 2"],
    ["ASCII with lone CR line ends", () => encodeText(text.replace(/\n/g, "\r")), "OK ascii 2"],
    ["ASCII with 100 blank bytes before 'solid' (more than the 80-byte header)",
      () => encodeText(" ".repeat(100) + text), "OK ascii 2"],
    ["ASCII with 252 blank bytes before 'solid' (beyond the detection prefix) reads as binary",
      () => encodeText(" ".repeat(252) + text), "Truncated binary STL: expected 26948814484 bytes, received 442"],
    ["invalid UTF-8", () => {
      const bytes = new TextEncoder().encode(text);
      bytes[8] = 0xff;
      return bytes.buffer as ArrayBuffer;
    }, "Invalid ASCII STL: file is not valid UTF-8 text"],
    ["missing 'endsolid'", () => encodeText(edited(text, "endsolid t", "")),
      "Invalid ASCII STL: missing 'endsolid' footer"],
    ["content after 'endsolid'", () => encodeText(`${text}\nbasura`),
      "Invalid ASCII STL: unexpected content after the solid footer"],
    ["two solids", () => encodeText(`${text}\n${text}`),
      "Invalid ASCII STL: unexpected content after the solid footer"],
    ["'solid' with no facets", () => encodeText("solid t\nendsolid t"), "Invalid ASCII STL: no facets found"],
    ["only 'solid'", () => encodeText("solid"), "Invalid ASCII STL: missing 'endsolid' footer"],
    ["vertex without numeric pattern ('NaN')", () => encodeText(edited(text, "vertex 4 0 1", "vertex 4 NaN 1")),
      "Invalid ASCII STL: invalid vertex value 'NaN'"],
    ["vertex in hexadecimal", () => encodeText(edited(text, "vertex 4 0 1", "vertex 0x10 0 1")),
      "Invalid ASCII STL: invalid vertex value '0x10'"],
    ["vertex that overflows to Infinity", () => encodeText(edited(text, "vertex 4 0 1", "vertex 4 1e999 1")),
      "Invalid ASCII STL: non-finite vertex value '1e999'"],
    ["vertex with four coordinates", () => encodeText(edited(text, "vertex 4 0 1", "vertex 4 0 1 9")),
      "Invalid ASCII STL: expected exactly three finite vertex coordinates"],
    ["normal that is not a number", () => encodeText(edited(text, "facet normal 0 0 1", "facet normal nan nan nan")),
      "Invalid ASCII STL: invalid normal value 'nan'"],
    ["normal with two values", () => encodeText(edited(text, "facet normal 0 0 1", "facet normal 0 0")),
      "Invalid ASCII STL: expected 'facet normal nx ny nz'"],
    ["'outer' without 'loop'", () => encodeText(edited(text, "outer loop", "outer")),
      "Invalid ASCII STL: expected 'outer loop'"],
    ["missing 'endloop'", () => encodeText(edited(text, "endloop\n", "")), "Invalid ASCII STL: expected 'endloop'"],
    ["missing 'endfacet'", () => encodeText(edited(text, "endfacet\n", "")), "Invalid ASCII STL: expected 'endfacet'"],
    ["ASCII cut in the middle of a facet", () => encodeText(text.slice(0, 120)),
      "Invalid ASCII STL: expected 'outer loop'"],
    ["empty file", () => new ArrayBuffer(0), "Invalid STL file size: binary header is truncated"],
    ["83 bytes", () => surfaceBytes().slice(0, 83), "Invalid STL file size: binary header is truncated"],
    ["binary with zero facets", () => binaryStl([]), "No usable points found in file"],
    ["binary that declares one facet more than it holds", () => withCount(surfaceBytes(), 3),
      "Truncated binary STL: expected 234 bytes, received 184"],
    ["binary that declares 0xFFFFFFFF facets", () => withCount(surfaceBytes(), 0xffffffff),
      "Truncated binary STL: expected 214748364834 bytes, received 184"],
    ["binary cut in the middle of a facet", () => surfaceBytes().slice(0, 84 + 75),
      "Truncated binary STL: expected 184 bytes, received 159"],
    ["binary that declares fewer facets than it holds (extra facets ignored)", () => withCount(surfaceBytes(), 1),
      "OK binary 1"],
    ["binary with 49 extra bytes", () => binaryStl(SURFACE, 49), "OK binary 2"],
    ["binary whose header starts with 'solid'", () => binaryWithHeader(SURFACE, "solid exported by a program"),
      "OK binary 2"],
    ["binary with a NaN vertex", () => withFloat(surfaceBytes(), secondFacetVertexZ, Number.NaN),
      "Invalid binary STL: vertex coordinates must be finite"],
    ["binary with an Infinity vertex in the first facet", () => withFloat(surfaceBytes(), 84 + 12 + 4, Infinity),
      "Invalid binary STL: vertex coordinates must be finite"],
    ["binary with a 'solid' header and a NaN vertex fails as ASCII first",
      () => withFloat(binaryWithHeader(SURFACE, "solid x"), secondFacetVertexZ, Number.NaN),
      "Invalid ASCII STL: file is not valid UTF-8 text"],
    ["binary with a 'solid' header cut at 60 bytes fails as ASCII first",
      () => binaryWithHeader(SURFACE, "solid x").slice(0, 60), "Invalid ASCII STL: missing 'endsolid' footer"],
  ];

  it.each(rows)("%s", (_name, build, expected) => {
    expect(readMessage(build())).toBe(expected);
  });

  it("reads as ASCII a valid ASCII file whose bytes 80–83 also look like a binary count (ASCII goes first)", () => {
    const header = "solid " + "n".repeat(74); // 80 bytes
    const body = [
      `${header}\u0002\u0000\u0000\u0000`, // bytes 80–83: uint32 LE = 2 (control characters, valid UTF-8)
      "facet normal 0 0 1", "outer loop", "vertex 0 0 5", "vertex 40 0 5", "vertex 40 30 5", "endloop", "endfacet",
      "facet normal 0 0 1", "outer loop", "vertex 0 0 5", "vertex 40 30 5", "vertex 0 30 5", "endloop", "endfacet",
      "endsolid",
    ].join("\n");
    const bytes = new TextEncoder().encode(body);
    expect(new DataView(bytes.buffer).getUint32(80, true)).toBe(2);
    expect(bytes.length).toBeGreaterThanOrEqual(84 + 2 * 50);

    const { mesh, extent } = readStlMesh(bytes.buffer as ArrayBuffer);
    expect(mesh.kind).toBe("ascii");
    expect(mesh.triangleCount).toBe(2);
    expect(extent).toEqual({ minX: 0, maxX: 40, minY: 0, maxY: 30, minZ: 5, maxZ: 5 });
  });
});

describe("stlTin — ASCII files larger than the initial coordinate capacity (4 096 facets)", () => {
  /** Strip of `count` triangles over 64-column rows of 0.5 m squares; dyadic z, exact in float32. */
  function strip(count: number): Triangle[] {
    const triangles: Triangle[] = [];
    const z = (x: number, y: number): number => 10 + 0.25 * x - 0.5 * y;
    for (let i = 0; triangles.length < count; i++) {
      const x = (i % 64) * 0.5;
      const y = Math.floor(i / 64) * 0.5;
      const a: Point = [x, y, z(x, y)];
      const b: Point = [x + 0.5, y, z(x + 0.5, y)];
      const c: Point = [x + 0.5, y + 0.5, z(x + 0.5, y + 0.5)];
      const d: Point = [x, y + 0.5, z(x, y + 0.5)];
      triangles.push([a, b, c]);
      if (triangles.length < count) triangles.push([a, c, d]);
    }
    return triangles;
  }

  it.each([4097, 8193])("%i facets: same coordinates, extent, count and grid bits as the binary file", (count) => {
    const triangles = strip(count);
    const fromAscii = readStlMesh(asciiStl(triangles));
    const fromBinary = readStlMesh(binaryStl(triangles));
    expect(fromAscii.mesh.kind).toBe("ascii");
    expect(fromAscii.mesh.triangleCount).toBe(count);
    expect(fromBinary.mesh.triangleCount).toBe(count);
    expect(fromAscii.extent).toEqual(fromBinary.extent);
    if (fromAscii.mesh.kind !== "ascii") throw new Error("unreachable");
    expect(Array.from(fromAscii.mesh.coords.subarray(0, count * 9))).toEqual(triangles.flat(2));
    const asciiGrid = rasterizeStlMesh(fromAscii.mesh, 0.25, fromAscii.extent).grid;
    const binaryGrid = rasterizeStlMesh(fromBinary.mesh, 0.25, fromBinary.extent).grid;
    expect(countNaN(asciiGrid)).toBe(countNaN(binaryGrid));
    expect(sameBits(asciiGrid, binaryGrid)).toBe(true);
  });
});

describe("stlTin — work budget counts rows, not only nodes", () => {
  it("finishes fast with 8 000 tall slivers that contain no node column", () => {
    const rows = 16_384;
    const top = rows - 1;
    const anchor: Triangle[] = [
      [[0, 0, 0], [1, 0, 0], [1, top, 0]],
      [[0, 0, 0], [1, top, 0], [0, top, 0]],
    ];
    // Between columns 0 and 1 (x in 0.25–0.75): spans all the rows but no node column.
    const slivers: Triangle[] = new Array(8_000).fill([[0.25, 0, 1], [0.75, 0, 1], [0.5, top, 1]]);
    const anchorVisits = 2 * rows * 2; // 2 triangles × 16 384 rows × 2 candidate columns
    const reference = readStlMesh(binaryStl(anchor));
    const expected = rasterizeStlMesh(reference.mesh, 1, reference.extent, "dtm", { maxVisits: anchorVisits }).grid;

    const { mesh, extent } = readStlMesh(binaryStl([...anchor, ...slivers]));
    const started = performance.now();
    const { grid } = rasterizeStlMesh(mesh, 1, extent, "dtm", { maxVisits: anchorVisits });
    const elapsed = performance.now() - started;
    expect(grid).toHaveLength(rows);
    expect(sameBits(grid, expected)).toBe(true);
    expect(grid.every((row) => row[0] === 0 && row[1] === 0)).toBe(true);
    // Walking every row of every sliver took ~1.2 s; skipping them takes a few ms.
    expect(elapsed).toBeLessThan(200);
  });
});

describe("stlTin — regression probes of the geometry review (geom-1…geom-4)", () => {
  // The anchor fixes minX = minY = 0.1, so node (c, r) sits at (0.1 + c, 0.1 + r).
  const ANCHOR: Triangle = [[0.1, 0.1, 10], [0.6, 0.1, 10], [0.1, 0.6, 10]];

  /** Edge function without the canonical order: the mutant «non-canonical edge». */
  function naiveEdge(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  }

  // geom-1: two triangles (A, B, C) and (B, A, D) share the edge A–B, which passes ~1e-15 from the node without
  // going exactly through it (non-dyadic decimal ends). The plain edge function is negative in both: a crack.
  const SHARED_EDGE_CASES: Array<{ node: [number, number]; A: Point; B: Point; C: Point; D: Point }> = [
    {
      node: [15, 16],
      A: [26.03898468588998, 21.26659244911899, 10],
      B: [7.067843551036084, 12.306331752809921, 10],
      C: [14.202686073995256, 17.999840831586297, 10],
      D: [17.697412616936678, 10.600619679329892, 10],
    },
    {
      node: [15, 15],
      A: [13.24265859296963, 24.866553867385417, 10],
      B: [16.76370071950017, 6.351676921269114, 10],
      C: [8.732984568439035, 13.889161298773917, 10],
      D: [18.62830694285789, 15.770991085562615, 10],
    },
    {
      node: [14, 10],
      A: [25.577402182245145, 15.811909961099726, 10],
      B: [7.221614473949961, 6.676863110773733, 10],
      C: [12.656179677950972, 13.001184827476672, 10],
      D: [15.447107364257306, 7.393148332599328, 10],
    },
  ];

  /** Local (u, v) of a vertex as `loadLocalTriangle` computes them, node snap included. */
  function localOf(point: Point, minX: number, minY: number): [number, number] {
    const snap = (coordinate: number): number => {
      const nearest = Math.round(coordinate);
      return Math.abs(coordinate - nearest) <= 1e-9 ? nearest : coordinate;
    };
    return [snap(point[0] - minX), snap(point[1] - minY)];
  }

  it.each(SHARED_EDGE_CASES.map((c, index) => [index + 1, c] as const))(
    "geom-1 case %i: the node on a shared edge is covered although the plain edge function excludes it from both",
    (_index, c) => {
      const { mesh, extent } = readStlMesh(asciiStl([[c.A, c.B, c.C], [c.B, c.A, c.D], ANCHOR]));
      const { grid, metadata } = rasterizeStlMesh(mesh, 1, extent);
      expect(extent.minX).toBe(0.1);
      expect(extent.minY).toBe(0.1);
      expect(metadata.grid_cols).toBeGreaterThan(c.node[0]);
      expect(metadata.grid_rows).toBeGreaterThan(c.node[1]);

      // Mechanism: with the plain function both triangles see the shared edge with the wrong sign.
      const [px, py] = c.node;
      const [ax, ay] = localOf(c.A, extent.minX, extent.minY);
      const [bx, by] = localOf(c.B, extent.minX, extent.minY);
      const [cx, cy] = localOf(c.C, extent.minX, extent.minY);
      const [dx, dy] = localOf(c.D, extent.minX, extent.minY);
      const areaOf = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number): number =>
        (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      const e1 = Math.sign(areaOf(ax, ay, bx, by, cx, cy)) * naiveEdge(ax, ay, bx, by, px, py);
      const e2 = Math.sign(areaOf(bx, by, ax, ay, dx, dy)) * naiveEdge(bx, by, ax, ay, px, py);
      expect(e1 < 0 && e2 < 0, `the plain edge function excludes the node from both (${e1}, ${e2})`).toBe(true);

      // Behaviour: the node is covered, and no node clearly inside either triangle (> 0.05 nodes from each side)
      // is empty.
      expect(Number.isFinite(grid[c.node[1]]![c.node[0]])).toBe(true);
      const insideWithMargin = (x: number, y: number, triangle: Point[]): boolean => {
        const v = triangle.map((q) => [q[0] - extent.minX, q[1] - extent.minY] as [number, number]);
        for (let k = 0; k < 3; k++) {
          const [x0, y0] = v[k]!;
          const [x1, y1] = v[(k + 1) % 3]!;
          const [x2, y2] = v[(k + 2) % 3]!;
          const cross = (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
          const distance = Math.abs(cross) / Math.hypot(x1 - x0, y1 - y0);
          const sameSide = Math.sign(cross) === Math.sign((x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0));
          if (!sameSide || distance <= 0.05) return false;
        }
        return true;
      };
      let interiorNodes = 0;
      let interiorNaN = 0;
      grid.forEach((row, r) => row.forEach((z, col) => {
        if (!insideWithMargin(col, r, [c.A, c.B, c.C]) && !insideWithMargin(col, r, [c.B, c.A, c.D])) return;
        interiorNodes++;
        if (Number.isNaN(z)) interiorNaN++;
      }));
      expect(interiorNodes).toBeGreaterThan(20);
      expect(interiorNaN).toBe(0);
    },
  );

  // geom-2: a single triangle whose border edge passes ~1e-15 from the node; the computed crossing of that edge
  // with the row falls one ulp beyond the node, so only the ±1 padding of the candidate columns reaches it.
  const PADDING_CASES: Array<{ node: [number, number]; A: Point; B: Point; C: Point; side: "left" | "right" }> = [
    {
      // A–B is the left border in the node's row; its crossing lands 1 ulp to the right of the node (needs the −1).
      node: [20, 8],
      A: [30.9343618620818, 11.993430471644858, 10],
      B: [9.064231784523567, 4.134192249151096, 10],
      C: [21.18897864587977, 5.069667547560748, 10],
      side: "left",
    },
    {
      // A–B is the right border in the node's row; its crossing lands 1 ulp to the left of the node (needs the +1).
      node: [5, 19],
      A: [10.141980709780041, 30.999634931381774, 10],
      B: [0.9466093462042116, 9.297536374600874, 10],
      C: [1.8154099467637037, 20.49170989559339, 10],
      side: "right",
    },
  ];

  it.each(PADDING_CASES.map((c) => [c.side, c] as const))(
    "geom-2 (%s border): the node 1 ulp from the edge crossing is covered",
    (_side, c) => {
      const { mesh, extent } = readStlMesh(asciiStl([[c.A, c.B, c.C], ANCHOR]));
      const { grid } = rasterizeStlMesh(mesh, 1, extent);
      expect(extent.minX).toBe(0.1);
      expect(extent.minY).toBe(0.1);
      const [px, py] = c.node;
      const [ax, ay] = [c.A[0] - extent.minX, c.A[1] - extent.minY];
      const [bx, by] = [c.B[0] - extent.minX, c.B[1] - extent.minY];
      expect(Math.abs((bx - ax) * (py - ay) - (by - ay) * (px - ax))).toBeLessThan(1e-10);
      const crossing = ax + ((py - ay) * (bx - ax)) / (by - ay);
      if (c.side === "left") expect(crossing > px, `crossing ${crossing} vs node ${px}`).toBe(true);
      else expect(crossing < px, `crossing ${crossing} vs node ${px}`).toBe(true);
      expect(Number.isFinite(grid[py]![px])).toBe(true);
    },
  );

  // geom-3: the budget counts candidate NODES (not rows) and the limit is strict.
  it("geom-3: the 20 m square at 1 m costs exactly 502 visits (441 nodes); the limit is strict (>)", () => {
    const square: Triangle[] = [
      [[0, 0, 1], [20, 0, 1], [20, 20, 1]],
      [[0, 0, 1], [20, 20, 1], [0, 20, 1]],
    ];
    const { mesh, extent } = readStlMesh(binaryStl(square));
    const overBudget = (maxVisits: number): boolean => {
      try {
        rasterizeStlMesh(mesh, 1, extent, "dtm", { maxVisits });
        return false;
      } catch (error) {
        if (error instanceof RangeError && BUDGET_MESSAGE.test(error.message)) return true;
        throw error;
      }
    };
    // 251 per triangle = 21 (row 0) + Σ_{r=1..20} (22 − r), worked out by hand.
    let low = 0;
    let high = 1;
    while (overBudget(high)) high *= 2;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (overBudget(mid)) low = mid + 1;
      else high = mid;
    }
    expect(low).toBe(502);
    expect(rasterizeStlMesh(mesh, 1, extent).metadata.grid_rows * 21).toBe(441);
    expect(overBudget(502)).toBe(false);
    expect(overBudget(501)).toBe(true);
  });

  // geom-3 (second half): a legitimate TIN stays far below the budget of 1 000 visits per cell.
  it("geom-3: a 1 000 × 1 000-node TIN of 221 778 triangles imports within the default budget", () => {
    const z = (x: number, y: number): number => 1 + 0.01 * x - 0.02 * y;
    const vertex = (i: number, j: number): Point => [i * 3, j * 3, z(i * 3, j * 3)];
    const triangles: Triangle[] = [];
    for (let j = 0; j < 333; j++) {
      for (let i = 0; i < 333; i++) {
        const a = vertex(i, j);
        const b = vertex(i + 1, j);
        const c = vertex(i + 1, j + 1);
        const d = vertex(i, j + 1);
        if ((i + j) % 2 === 0) triangles.push([a, b, c], [a, c, d]);
        else triangles.push([a, b, d], [b, c, d]);
      }
    }
    expect(triangles).toHaveLength(333 * 333 * 2);
    const { mesh, extent } = readStlMesh(binaryStl(triangles));
    const { grid, metadata } = rasterizeStlMesh(mesh, 1, extent);
    expect(metadata.grid_rows).toBe(1000);
    expect(metadata.grid_cols).toBe(1000);
    // The file is float32 (z quantised to ~1e-7): the node reproduces the plane to 1e-6.
    expect(Math.abs(grid[500]![500]! - (1 + 0.01 * 500 - 0.02 * 500))).toBeLessThan(1e-6);
    expect(grid.every((row) => row.every(Number.isFinite))).toBe(true);
  }, 60_000);

  // geom-4 and the numeric contracts.
  it("geom-4: terrain_id equals generateDTM's with a non-integer negative origin (floor, not trunc)", () => {
    const triangles = [...rectangle(-10.5, -3.25, 9.5, 12.75, 4), ...rectangle(-10.5, -3.25, -1.5, 2.75, 9)];
    const { mesh, extent } = readStlMesh(binaryStl(triangles));
    const { metadata } = rasterizeStlMesh(mesh, 2, extent, "dtm");
    expect(metadata.terrain_id).toBe(generateDTM(triangles.flat() as Point[], 2, extent, "dtm").metadata.terrain_id);
    expect(metadata.terrain_id).toBe("dtm--11--4-2");
    expect(metadata.bounds.min_x).toBe(-10.5);
    expect(metadata.bounds.min_y).toBe(-3.25);
  });

  it("a constant plane with a non-dyadic z (0.1) is reproduced to 1e-12 at every covered node", () => {
    const { grid } = rasterize(asciiStl(rectangle(0.3, 0.7, 23.3, 17.7, 0.1)), 1);
    let worst = 0;
    for (const row of grid) for (const z of row) if (Number.isFinite(z)) worst = Math.max(worst, Math.abs(z - 0.1));
    expect(worst).toBeLessThanOrEqual(1e-12);
  });

  it("at a node exactly on a vertex, z stays within [min z_i, max z_i] (convex combination)", () => {
    const triangle: Triangle = [[5, 5, 0.1], [12, 5, 0.3], [5, 12, 0.7]];
    const { mesh, extent } = readStlMesh(asciiStl([triangle]));
    const { grid, metadata } = rasterizeStlMesh(mesh, 1, extent);
    expect(Number.isFinite(grid[0]![0])).toBe(true);
    expect(metadata.bounds.min_z).toBe(0.1);
    expect(metadata.bounds.max_z).toBe(0.7);
    for (const row of grid) {
      for (const z of row) {
        if (!Number.isFinite(z)) continue;
        expect(z).toBeGreaterThanOrEqual(0.1 - 1e-15);
        expect(z).toBeLessThanOrEqual(0.7 + 1e-15);
      }
    }
  });

  it("binary ≡ ASCII (same float32 values) bit for bit, and order and winding do not change the grid", () => {
    const vertex = (i: number, j: number): Point => {
      const interior = i > 0 && j > 0 && i < 12 && j < 12;
      const dx = interior ? (((i * 7 + j * 3) % 5) - 2) * 0.37 : 0;
      const dy = interior ? (((i * 3 + j * 5) % 5) - 2) * 0.61 : 0;
      const x = 350000.1 + i * 10 + dx;
      const y = 6400000.2 + j * 10 + dy;
      return [x, y, 100 + 0.25 * x - 0.125 * y + 0.013 * x * y * 1e-5];
    };
    const mesh: Triangle[] = [];
    for (let j = 0; j < 12; j++) {
      for (let i = 0; i < 12; i++) {
        const a = vertex(i, j);
        const b = vertex(i + 1, j);
        const c = vertex(i + 1, j + 1);
        const d = vertex(i, j + 1);
        if ((i + j) % 2 === 0) mesh.push([a, b, c], [a, c, d]);
        else mesh.push([a, b, d], [b, c, d]);
      }
    }
    // ASCII with exactly the float32 values the binary file stores (shortest decimal that recovers the double).
    const rounded = mesh.map((t) => t.map(([x, y, z]) => [Math.fround(x), Math.fround(y), Math.fround(z)]) as Triangle);
    const binary = rasterize(binaryStl(mesh), 1);
    const ascii = rasterize(asciiStl(rounded), 1);
    expect(sameBits(binary.grid, ascii.grid)).toBe(true);
    expect(ascii.metadata).toEqual(binary.metadata);
    expect(countNaN(binary.grid)).toBe(0);

    const reversed = reverseWinding(mesh).reverse();
    const shuffled = [0, 1, 2].flatMap((residue) => mesh.filter((_, i) => i % 3 === residue));
    expect(sameBits(binary.grid, rasterize(binaryStl(reversed), 1).grid)).toBe(true);
    expect(sameBits(binary.grid, rasterize(binaryStl(shuffled), 1).grid)).toBe(true);
  });

  it("max_x/max_y = min + (n − 1)·res for a span that is not a multiple; min_z/max_z come from the vertices", () => {
    // A 90 m peak in a vertex that lies on no node (x = 3.3, y = 4.1 while the nodes are at .5).
    const peak: Triangle = [[3.3, 4.1, 90], [9.3, 4.1, 41], [3.3, 10.1, 41]];
    const triangles = [...rectangle(0.5, 2.5, 13.3, 11.7, 40), peak];
    const { mesh, extent } = readStlMesh(binaryStl(triangles));
    const { grid, metadata, warnings } = rasterizeStlMesh(mesh, 2, extent);
    const cols = gridNodeCountForSpan(13.3 - 0.5, 2);
    const rows = gridNodeCountForSpan(11.7 - 2.5, 2);
    expect(grid).toHaveLength(rows);
    expect(grid[0]).toHaveLength(cols);
    expect(metadata.bounds.max_x).toBe(0.5 + (cols - 1) * 2);
    expect(metadata.bounds.max_y).toBe(2.5 + (rows - 1) * 2);
    expect(metadata.bounds.max_x).toBeLessThan(13.3);
    expect(metadata.bounds.max_y).toBeLessThan(11.7);
    expect(metadata.bounds.min_z).toBe(40);
    expect(metadata.bounds.max_z).toBe(90);
    expect(Math.max(...grid.flat().filter(Number.isFinite))).toBeLessThan(90);
    expect(warnings).toEqual([]);
  });
});

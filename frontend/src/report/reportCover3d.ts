import * as THREE from "three";
import { LOSCellState } from "../types/api";
import { classifyQualityValue } from "../utils/qualityMetrics";
import type { ReportCoverImage, ReportModel } from "./types";

type CoverRenderer = Pick<THREE.WebGLRenderer, "domElement" | "setSize" | "render" | "dispose" | "forceContextLoss"> & { getContext(): { isContextLost(): boolean } };
type CoverOptions = { width?: number; height?: number; rendererFactory?: () => CoverRenderer };

/** Cover image slot in the landscape A4 PDF, in millimetres. */
export const REPORT_COVER_SLOT = Object.freeze({ x: 12, y: 7, width: 273, height: 119 });

// Contract §4/4b: union blues and band-center colors from ShadowOverlay;
// coverage is blended with terrain at the raster's 0.75 opacity.
const unionColors = ["#9ecae1", "#4292c6", "#08519c"];
const incidence = [[0.9, 0.1, 0.1], [1, 0.8, 0], [0, 0.9, 0.2]];
const projectionStops = [[0.5, 0, 0.5], [0.1, 0.2, 0.8], [0, 0.8, 0.8], [0, 0.9, 0.2]];

function qualityColor(model: ReportModel, index: number): THREE.Color | null {
  const radar = model.radars[0]!;
  if (radar.cellStates[index] !== LOSCellState.VISIBLE) return null;
  const band = classifyQualityValue(radar.qualityValues?.[index] ?? NaN, model.policy);
  if (!band) return new THREE.Color("#9e9e9e");
  const bandIndex = band === "low" ? 0 : band === "medium" ? 1 : 2;
  let rgb = incidence[bandIndex]!;
  if (model.metric === "PROJECTION") {
    const centers = [model.policy.mediumMin / 2, (model.policy.mediumMin + model.policy.highMin) / 2, (model.policy.highMin + 1) / 2];
    const q = centers[bandIndex]!;
    const segment = q < 0.2 ? 0 : q < 0.6 ? 1 : 2;
    const start = [0, 0.2, 0.6][segment]!;
    const t = (q - start) / [0.2, 0.4, 0.4][segment]!;
    rgb = projectionStops[segment]!.map((v, i) => v + (projectionStops[segment + 1]![i]! - v) * t);
  }
  return new THREE.Color().setRGB(rgb[0]!, rgb[1]!, rgb[2]!, THREE.SRGBColorSpace);
}

/** Render a standalone, disposable cover without accessing the application's viewer. */
export async function renderReportCover3d(model: ReportModel, opts: CoverOptions = {}): Promise<ReportCoverImage> {
  const width = opts.width ?? 2400, height = opts.height ?? Math.round(width * REPORT_COVER_SLOT.height / REPORT_COVER_SLOT.width);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error("Las dimensiones de la portada no son válidas.");
  let renderer: CoverRenderer;
  try {
    renderer = opts.rendererFactory ? opts.rendererFactory() : new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  } catch {
    throw new Error("No se pudo iniciar WebGL para la portada.");
  }
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  let lost = false;
  const onLost = (event: Event) => { event.preventDefault(); lost = true; };
  const canvas = renderer.domElement;
  const checkContext = () => { if (lost || renderer.getContext().isContextLost()) throw new Error("Se perdió el contexto WebGL de la portada."); };
  const geometry = <T extends THREE.BufferGeometry>(g: T): T => { geometries.push(g); return g; };
  const material = <T extends THREE.Material>(m: T): T => { materials.push(m); return m; };
  try {
    canvas.addEventListener("webglcontextlost", onLost);
    checkContext();
    renderer.setSize(width, height, false);
    const scene = new THREE.Scene(); scene.background = new THREE.Color("#f5f6f8");
    scene.add(new THREE.AmbientLight(0xffffff, 1.2));
    const light = new THREE.DirectionalLight(0xffffff, 1.5); light.position.set(-1, 2, -1); scene.add(light);
    const t = model.terrain, b = t.bounds;
    const cx = (b.min_x + b.max_x) / 2, cy = (b.min_y + b.max_y) / 2, cz = (b.min_z + b.max_z) / 2;
    const toWorld = (x: number, y: number, z: number) => new THREE.Vector3(x - cx, z - cz, cy - y);
    const nr = Math.min(512, t.rows), nc = Math.min(512, t.cols);
    const rows = Array.from({ length: nr }, (_, i) => nr === 1 ? 0 : Math.round(i * (t.rows - 1) / (nr - 1)));
    const cols = Array.from({ length: nc }, (_, i) => nc === 1 ? 0 : Math.round(i * (t.cols - 1) / (nc - 1)));
    const positions: number[] = [], colors: number[] = [], indices: number[] = [], framePoints: number[] = [];
    const validCells = new Uint8Array(Math.max(0, nr - 1) * Math.max(0, nc - 1));
    const base = new THREE.Color("#d7dae0");
    for (const r of rows) for (const c of cols) {
      const i = r * t.cols + c, z = t.elevations[i]!;
      const p = toWorld(b.min_x + c * t.resolution, b.min_y + r * t.resolution, Number.isFinite(z) ? z : cz);
      positions.push(p.x, p.y, p.z);
      if (Number.isFinite(z)) framePoints.push(p.x, p.y, p.z);
      const count = model.union?.visibleCount[i] ?? 0;
      const overlay = model.radars.length > 1 ? (count ? new THREE.Color(unionColors[Math.min(count, 3) - 1]!) : null) : qualityColor(model, i);
      const color = base.clone(); if (overlay) color.lerp(overlay, 0.75);
      colors.push(color.r, color.g, color.b);
    }
    for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc - 1; c++) {
      // A reduced quad is omitted if any source node beneath it is NODATA.
      let valid = true;
      for (let y = rows[r]!; y <= rows[r + 1]! && valid; y++) for (let x = cols[c]!; x <= cols[c + 1]!; x++) {
        if (!Number.isFinite(t.elevations[y * t.cols + x])) { valid = false; break; }
      }
      if (valid) {
        validCells[r * (nc - 1) + c] = 1;
        const a = r * nc + c, d = a + nc; indices.push(a, a + 1, d, a + 1, d + 1, d);
      }
    }
    const terrain = geometry(new THREE.BufferGeometry());
    terrain.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    terrain.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    terrain.setIndex(indices); terrain.computeVertexNormals();
    const mesh = new THREE.Mesh(terrain, material(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide })));
    mesh.name = "report-terrain"; scene.add(mesh);
    const span = Math.max(b.max_x - b.min_x, b.max_y - b.min_y, 1);
    const offset = span * 0.003;
    type MeshCell = { row: number; col: number; r0: number; r1: number; c0: number; c1: number };
    const intervalsAt = (samples: number[], value: number): number[] => {
      if (samples.length < 2) return [];
      const min = samples[0]!, max = samples[samples.length - 1]!;
      const epsilon = 1e-8 * Math.max(1, Math.abs(value), Math.abs(max - min));
      if (value < min - epsilon || value > max + epsilon) return [];
      const bounded = Math.max(min, Math.min(max, value));
      let low = 0, high = samples.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (samples[mid]! < bounded) low = mid + 1; else high = mid;
      }
      const exact = low < samples.length && Math.abs(samples[low]! - bounded) <= epsilon
        ? low
        : low > 0 && Math.abs(samples[low - 1]! - bounded) <= epsilon ? low - 1 : -1;
      if (exact >= 0) return [exact - 1, exact].filter((index) => index >= 0 && index < samples.length - 1);
      return low > 0 && low < samples.length ? [low - 1] : [];
    };
    const cellsAt = (fx: number, fy: number): MeshCell[] => {
      const cellRows = intervalsAt(rows, fy), cellCols = intervalsAt(cols, fx), cells: MeshCell[] = [];
      for (const row of cellRows) for (const col of cellCols) {
        if (!validCells[row * (nc - 1) + col]) continue;
        cells.push({ row, col, r0: rows[row]!, r1: rows[row + 1]!, c0: cols[col]!, c1: cols[col + 1]! });
      }
      return cells;
    };
    const elevationInCell = (cell: MeshCell, fx: number, fy: number): number => {
      const u = Math.max(0, Math.min(1, (fx - cell.c0) / (cell.c1 - cell.c0)));
      const v = Math.max(0, Math.min(1, (fy - cell.r0) / (cell.r1 - cell.r0)));
      const a = t.elevations[cell.r0 * t.cols + cell.c0]!;
      const right = t.elevations[cell.r0 * t.cols + cell.c1]!;
      const down = t.elevations[cell.r1 * t.cols + cell.c0]!;
      const diagonal = t.elevations[cell.r1 * t.cols + cell.c1]!;
      // Match the two triangles emitted above: (a, right, down) and (right, diagonal, down).
      return u + v <= 1
        ? a * (1 - u - v) + right * u + down * v
        : right * (1 - v) + diagonal * (u + v - 1) + down * (1 - u);
    };
    const elevationAtGrid = (fx: number, fy: number): number | null => {
      for (const cell of cellsAt(fx, fy)) {
        const z = elevationInCell(cell, fx, fy);
        if (Number.isFinite(z)) return z;
      }
      return null;
    };
    const elevationAt = (x: number, y: number): number | null =>
      elevationAtGrid((x - b.min_x) / t.resolution, (y - b.min_y) / t.resolution);

    const addAxisCrossings = (samples: number[], start: number, delta: number, breaks: number[]) => {
      if (delta === 0) return;
      const end = start + delta, min = Math.min(start, end), max = Math.max(start, end);
      let low = 0, high = samples.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (samples[mid]! < min) low = mid + 1; else high = mid;
      }
      for (let i = low; i < samples.length && samples[i]! <= max; i++) {
        const at = (samples[i]! - start) / delta;
        if (at > 0 && at < 1) breaks.push(at);
      }
    };
    const traceAoiSegment = (a: { x: number; y: number }, d: { x: number; y: number }, points: number[]) => {
      const ax = (a.x - b.min_x) / t.resolution, ay = (a.y - b.min_y) / t.resolution;
      const dx = (d.x - a.x) / t.resolution, dy = (d.y - a.y) / t.resolution;
      const breaks = [0, 1];
      addAxisCrossings(cols, ax, dx, breaks); addAxisCrossings(rows, ay, dy, breaks);
      breaks.sort((x, y) => x - y);
      const uniqueBreaks = breaks.filter((value, index) => index === 0 || value - breaks[index - 1]! > 1e-10);
      for (let i = 0; i < uniqueBreaks.length - 1; i++) {
        const start = uniqueBreaks[i]!, end = uniqueBreaks[i + 1]!, middle = (start + end) / 2;
        const cell = cellsAt(ax + dx * middle, ay + dy * middle)[0];
        if (!cell) continue;
        const diagonalAt = (at: number) => (ax + dx * at - cell.c0) / (cell.c1 - cell.c0)
          + (ay + dy * at - cell.r0) / (cell.r1 - cell.r0) - 1;
        const diagStart = diagonalAt(start), diagEnd = diagonalAt(end);
        const pieces = [start];
        if (diagStart * diagEnd < 0) pieces.push(start + (end - start) * (-diagStart) / (diagEnd - diagStart));
        pieces.push(end);
        for (let j = 0; j < pieces.length - 1; j++) {
          const from = pieces[j]!, to = pieces[j + 1]!;
          const fx0 = ax + dx * from, fy0 = ay + dy * from;
          const fx1 = ax + dx * to, fy1 = ay + dy * to;
          const z0 = elevationInCell(cell, fx0, fy0), z1 = elevationInCell(cell, fx1, fy1);
          const p0 = toWorld(b.min_x + fx0 * t.resolution, b.min_y + fy0 * t.resolution, z0 + offset);
          const p1 = toWorld(b.min_x + fx1 * t.resolution, b.min_y + fy1 * t.resolution, z1 + offset);
          points.push(...p0.toArray(), ...p1.toArray());
        }
      }
    };
    if (model.aoi && model.aoi.vertices.length > 1) {
      const points: number[] = [], vertices = model.aoi.vertices;
      for (let i = 0; i < vertices.length; i++) {
        const a = vertices[i]!, d = vertices[(i + 1) % vertices.length]!;
        traceAoiSegment(a, d, points);
      }
      const lineGeometry = geometry(new THREE.BufferGeometry()); lineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      const line = new THREE.LineSegments(lineGeometry, material(new THREE.LineBasicMaterial({ color: "#2b2f36" })));
      line.name = "report-aoi"; scene.add(line);
    }
    if (framePoints.length === 0) throw new Error("No hay terreno válido para la portada.");
    for (const radar of model.radars) {
      const z = elevationAt(radar.position.x, radar.position.y) ?? radar.groundZ;
      if (z === null) continue;
      const pinHeight = span * 0.055, radius = span * 0.0025;
      const group = new THREE.Group(); group.name = "report-radar"; group.position.copy(toWorld(radar.position.x, radar.position.y, z + offset));
      const pinMaterial = material(new THREE.MeshStandardMaterial({ color: radar.color, roughness: 1, metalness: 0 }));
      const stem = new THREE.Mesh(geometry(new THREE.CylinderGeometry(radius, radius, pinHeight, 8)), pinMaterial); stem.position.y = pinHeight / 2;
      const head = new THREE.Mesh(geometry(new THREE.SphereGeometry(radius * 2.5, 10, 8)), pinMaterial); head.position.y = pinHeight;
      group.add(stem, head); scene.add(group);
      const tip = group.position.clone().add(new THREE.Vector3(0, pinHeight, 0));
      const headRadius = radius * 2.5;
      // Include the extremities of the pin head, not just its centre.
      for (const [x, y, z] of [[0, headRadius, 0], [0, -headRadius, 0], [headRadius, 0, 0], [-headRadius, 0, 0], [0, 0, headRadius], [0, 0, -headRadius]]) {
        framePoints.push(tip.x + x!, tip.y + y!, tip.z + z!);
      }
    }
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.01, 1);
    const angle = THREE.MathUtils.degToRad(35);
    const direction = new THREE.Vector3(-Math.cos(angle) / Math.SQRT2, Math.sin(angle), Math.cos(angle) / Math.SQRT2);
    // Project actual finite mesh vertices and pin tips rather than empty box corners.
    camera.far = Math.max(span * 1000, Math.abs(b.max_z - b.min_z) * 1000, 1000);
    camera.updateProjectionMatrix();
    const matrix = new THREE.Matrix4();
    let minX = 0, maxX = 0, minY = 0, maxY = 0, nearest = -Infinity, radius = 0;
    for (let i = 0; i < framePoints.length; i += 3) {
      const x = framePoints[i]!, y = framePoints[i + 1]!, z = framePoints[i + 2]!;
      nearest = Math.max(nearest, x * direction.x + y * direction.y + z * direction.z);
      radius = Math.max(radius, Math.hypot(x, y, z));
    }
    const occupancy = (distance: number) => {
      camera.position.copy(direction).multiplyScalar(distance); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
      const e = matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
      minX = minY = Infinity; maxX = maxY = -Infinity;
      for (let i = 0; i < framePoints.length; i += 3) {
        const x = framePoints[i]!, y = framePoints[i + 1]!, z = framePoints[i + 2]!;
        const w = 1 / (e[3]! * x + e[7]! * y + e[11]! * z + e[15]!);
        const px = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) * w;
        const py = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) * w;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      }
      return Math.max((maxX - minX) / 2, (maxY - minY) / 2);
    };
    let low = Math.max(nearest + camera.near + 0.1, 0.1);
    let high = Math.max(low * 2, 1);
    while (occupancy(high) > .85) high *= 2;
    for (let i = 0; i < 40; i++) { const mid = (low + high) / 2; if (occupancy(mid) > .85) low = mid; else high = mid; }
    camera.far = Math.max(camera.far, high + radius + 1);
    camera.updateProjectionMatrix();
    occupancy(high);
    camera.projectionMatrix.elements[8]! += (maxX + minX) / 2;
    camera.projectionMatrix.elements[9]! += (maxY + minY) / 2;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    renderer.render(scene, camera); checkContext();
    const url = canvas.toDataURL("image/jpeg", 0.9); checkContext();
    if (!url.startsWith("data:image/jpeg;base64,")) throw new Error("No se pudo codificar la portada en JPEG.");
    const binary = atob(url.slice(url.indexOf(",") + 1));
    return { format: "JPEG", bytes: Uint8Array.from(binary, (c) => c.charCodeAt(0)), width, height };
  } finally {
    canvas.removeEventListener("webglcontextlost", onLost);
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    try { renderer.dispose(); } finally { renderer.forceContextLoss(); }
  }
}

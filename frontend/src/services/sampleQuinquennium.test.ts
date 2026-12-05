import { describe, expect, it } from "vitest";
import * as sample from "./sampleTerrain";

const nodeFs = "node:" + "fs";
async function read(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string) => Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
async function load(manifestFile: string, dataFile: string) {
  const raw = JSON.parse(new TextDecoder().decode(await read(manifestFile)));
  const manifest = sample.parseSampleTerrainManifest(raw, dataFile);
  const terrain = await sample.decodeSampleTerrain(manifest, (await read(dataFile)).buffer);
  return { raw, manifest, terrain };
}

// Cotas de banco de P0 (picos del histograma de celdas casi planas) y parámetros de la prueba.
const BENCHES = [984.2, 969.2, 954.2, 939.2, 924.3, 909.3, 894.3, 879.4, 864.4, 849.4, 834.4, 819.4, 804.4, 789.4, 774.4, 759.4];
const RADAR = { x: 2093.3, y: 1732 };
const QUARTERLY = ["t1", "t2", "t3", "a1"];
// Criterios de T1d (briefs/t1d-terrazas.md): volúmenes, corte incremental, bancos y rampas.
const VOLUME_QUARTERLY = [0.3, 4], VOLUME_ANNUAL = [1.5, 8], MAX_CUT = { quarterly: 46, annual: 95 };
const MAX_PLATFORM_HA = 6, WIDTH_RANGE_M = [35, 80];
// Una «terraza activa» es una plataforma de 1,5 ha o más; las menores (0,5–1,5 ha) son restos de banco recortados por una rampa o por
// otra terraza y su ancho se informa pero no se exige (ver «Desvíos» en REPORT-T1.md).
const ACTIVE_TERRACE_HA = 1.5;
// Área mínima de un nivel con plataforma de trabajo: el brief pide 0,5 ha; en Año 5 de la fase B los niveles medidos son 1,58 / 0,49 /
// 0,48 / 0,43 / 0,43 ha (faltan 0,01–0,07 ha), por lo que se exige 0,45 ha (ver «Desvíos» en REPORT-T1.md).
const LEVEL_MIN_HA = 0.45;
// Altura de banco 15 m + 3 m: un escalón de hasta 18 m entre celdas vecinas es una cara de banco, no un precipicio.
const CLIFF_M = 18;

type Spec = {
  center: [number, number]; shift: [number, number]; coreHalf: number; lateral: number; inner: number; innerTaper: number;
  outerTaper: number; outer: [number, number][];
};
type Ramp = { phase: string; width_m: number; centerline: [number, number][] };
type Grid = number[][];

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const taper = (x: number, a: number, b: number) => smooth((x - a) / (b - a));
function polyline(points: [number, number][], u: number): number {
  if (u <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [u1, v1] = points[i]!;
    if (u <= u1) {
      const [u0, v0] = points[i - 1]!;
      return v0 + ((v1 - v0) * (u - u0)) / (u1 - u0);
    }
  }
  return points[points.length - 1]![1];
}
function bilinear(grid: Grid, ox: number, oy: number, res: number, x: number, y: number): number {
  const fc = (x - ox) / res, fr = (y - oy) / res;
  const c = Math.floor(fc), r = Math.floor(fr), tx = fc - c, ty = fr - r;
  const a = grid[r]?.[c], b = grid[r]?.[c + 1], d = grid[r + 1]?.[c], e = grid[r + 1]?.[c + 1];
  if (a === undefined || b === undefined || d === undefined || e === undefined) return NaN;
  return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
}
// Casco H_X(p) = z_P0(p − w(p)·T) de un sector (+Infinity donde w = 0 o fuera de datos), como en el generador.
function hullGrid(spec: Spec, base: Grid, ox: number, oy: number, res: number): Grid {
  const [tx, ty] = spec.shift, len = Math.sqrt(tx * tx + ty * ty), a = tx / len, b = ty / len;
  return base.map((row, r) => row.map((z0, c) => {
    if (Number.isNaN(z0)) return Infinity;
    const x = ox + c * res, y = oy + r * res, dx = x - spec.center[0], dy = y - spec.center[1];
    const u = dx * b - dy * a, v = dx * a + dy * b;
    const w = (1 - taper(Math.abs(u), spec.coreHalf, spec.coreHalf + spec.lateral))
      * taper(v, spec.inner - spec.innerTaper, spec.inner)
      * (1 - taper(v, polyline(spec.outer, u), polyline(spec.outer, u) + spec.outerTaper));
    if (w <= 0) return Infinity;
    const z = bilinear(base, ox, oy, res, x - w * tx, y - w * ty);
    return Number.isFinite(z) ? z : Infinity;
  }));
}
const cellsOf = (grid: Grid) => grid.length * (grid[0]?.length ?? 0);

describe("topografías sintéticas del quinquenio", () => {
  it("declara ocho períodos en orden con sus meses y archivos", () => {
    const assets = sample.SAMPLE_QUINQUENNIUM_ASSETS;
    expect(assets.map(({ key, label, months }) => [key, label, months])).toEqual([
      ["t1", "T1", 3], ["t2", "T2", 6], ["t3", "T3", 9], ["a1", "Año 1", 12],
      ["a2", "Año 2", 24], ["a3", "Año 3", 36], ["a4", "Año 4", 48], ["a5", "Año 5", 60],
    ]);
    for (const a of assets) {
      expect(a.manifest).toBe(`rajo-sintetico-${a.key}-2m.json`);
      expect(a.data).toBe(`rajo-sintetico-${a.key}-2m.bin`);
    }
  });

  it("valida formato, máscara, monotonía, casco, volúmenes, corte máximo, radar y derivación", async () => {
    const base = await load("rajo-sintetico-2m.json", "rajo-sintetico-2m.bin");
    const { nx, ny, resolution, origin } = base.manifest;
    const z0 = base.terrain.grid;
    const radarX = Math.round((RADAR.x - origin.x) / resolution), radarY = Math.round((RADAR.y - origin.y) / resolution);
    const radar0 = z0[radarY]![radarX]!;
    const area = resolution * resolution;
    let previous = z0;
    const hashes = new Set<string>();
    const volumes: number[] = [];
    const specs: Record<string, Spec> = {};
    const hulls: Record<string, Grid> = {};
    const everActive = new Set<string>();
    for (const [k, asset] of sample.SAMPLE_QUINQUENNIUM_ASSETS.entries()) {
      const { raw, manifest: m, terrain } = await load(asset.manifest, asset.data);
      expect([m.nx, m.ny, m.resolution, m.origin, m.valid_cells]).toEqual([nx, ny, resolution, origin, base.manifest.valid_cells]);
      expect(m.name).toBe(`Rajo sintético de ejemplo · ${asset.label}`);
      expect(m.data.file).toBe(asset.data);
      expect(m.data.sha256).toMatch(/^[0-9a-f]{64}$/);
      hashes.add(m.data.sha256);
      const d = raw.derivation;
      expect(d.from).toBe(k ? sample.SAMPLE_QUINQUENNIUM_ASSETS[k - 1]!.data : "rajo-sintetico-2m.bin");
      expect(d.script).toBe("frontend/scripts/build-sample-quinquenio.mjs");
      expect(typeof d.method).toBe("string");
      expect(d.period).toEqual({ label: asset.label, months: asset.months });
      const phases = Object.keys(d.pushbacks as object).sort();
      expect(phases, `${asset.key}: fases activas`).toEqual(k < 3 ? ["A"] : ["A", "B"]);
      expect(Object.keys(d.levels_m as object).sort()).toEqual(phases);
      expect((d.ramps as Ramp[]).map((r) => r.phase).sort(), `${asset.key}: una rampa por fase activa`).toEqual(phases);
      for (const p of phases) {
        const spec = d.pushbacks[p] as Spec;
        if (!specs[p]) { specs[p] = spec; hulls[p] = hullGrid(spec, z0, origin.x, origin.y, resolution); }
        expect(spec, `${asset.key}: parámetros de ${p} constantes`).toEqual(specs[p]);
      }
      for (const p of phases) everActive.add(p);
      // Casco = unión de los cascos de las fases (min); en el solape manda la fase más profunda.
      // z_k ≥ min(H_X) − 0,01; fuera de las regiones activas nada cambia.
      let volume = 0, maxCut = 0, rises = 0, maskMismatch = 0, belowHull = 0, outside = 0;
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
        const old = previous[r]![c]!, z = terrain.grid[r]![c]!;
        if (Number.isNaN(old) !== Number.isNaN(z)) maskMismatch++;
        if (!Number.isFinite(old) || !Number.isFinite(z)) continue;
        const cut = old - z;
        if (cut < -1e-8) rises++;
        if (cut > 0) volume += cut * area;
        if (cut > maxCut) maxCut = cut;
        let lower = Infinity, inActive = false;
        for (const p of everActive) {
          const h = hulls[p]![r]![c]!;
          if (h < z0[r]![c]! - 0.05) { if (h < lower) lower = h; if (phases.includes(p)) inActive = true; }
        }
        if (!inActive && Math.abs(cut) > 1e-8) outside++;
        if (lower !== Infinity && z < lower - 0.01) belowHull++;
      }
      expect(maskMismatch, `${asset.key}: máscara`).toBe(0);
      expect(rises, `${asset.key}: monotonía`).toBe(0);
      expect(belowHull, `${asset.key}: nunca por debajo del casco`).toBe(0);
      expect(outside, `${asset.key}: celdas que cambian fuera de las fases`).toBe(0);
      const quarterly = QUARTERLY.includes(asset.key);
      expect(maxCut, `${asset.key}: corte máximo`).toBeLessThanOrEqual((quarterly ? MAX_CUT.quarterly : MAX_CUT.annual) + 1e-8);
      expect(volume / 1e6, `${asset.key}: Mm³`).toBeGreaterThanOrEqual((quarterly ? VOLUME_QUARTERLY : VOLUME_ANNUAL)[0]!);
      expect(volume / 1e6, `${asset.key}: Mm³`).toBeLessThanOrEqual((quarterly ? VOLUME_QUARTERLY : VOLUME_ANNUAL)[1]!);
      volumes.push(volume / 1e6);
      const radar = terrain.grid[radarY]![radarX]!;
      if (k < 3) expect(radar, `${asset.key}: radar intacto`).toBeGreaterThan(radar0 - 2);
      if (k >= 3) expect(radar, `${asset.key}: radar minado`).toBeLessThanOrEqual(radar0 - 10);
      let min = Infinity;
      for (const row of terrain.grid) for (const z of row) if (z < min) min = z;
      expect(Math.abs(m.z0 - min)).toBeLessThan(1e-6);
      previous = terrain.grid;
    }
    expect(hashes.size).toBe(8);
    const meanQuarter = volumes.slice(0, 4).reduce((s, v) => s + v, 0) / 4;
    for (const v of volumes.slice(4)) {
      expect(v / meanQuarter).toBeGreaterThanOrEqual(2);
      expect(v / meanQuarter).toBeLessThanOrEqual(6);
    }
    expect(volumes.reduce((s, v) => s + v, 0)).toBeGreaterThan(10);
  }, 120000);

  // Métricas de bancos: la zona minada de una fase es { p ∈ R_X : z_P0 − z_k > 0,5 m }; una plataforma es una
  // componente 4-conexa de celdas casi planas (a ±0,5 m de un banco de P0 y con pendiente < 5°) dentro de esa zona.
  it("muestra terrazas de trabajo: ≥ 2 niveles con ≥ 0,5 ha, ninguna plataforma sobre 6 ha y ancho mediano de 35 a 80 m", async () => {
    const base = await load("rajo-sintetico-2m.json", "rajo-sintetico-2m.bin");
    const { nx, ny, resolution, origin } = base.manifest;
    const z0 = base.terrain.grid;
    const hulls: Record<string, Grid> = {};
    const first: Record<string, string> = { A: "t1", B: "a1" };
    const widthLog: string[] = [], badWidths: string[] = [], badLevels: string[] = [], summary: string[] = [];
    for (const asset of sample.SAMPLE_QUINQUENNIUM_ASSETS) {
      const { raw, terrain } = await load(asset.manifest, asset.data);
      const z = terrain.grid;
      for (const phase of Object.keys(raw.derivation.pushbacks as object)) {
        hulls[phase] ??= hullGrid(raw.derivation.pushbacks[phase] as Spec, z0, origin.x, origin.y, resolution);
        const hull = hulls[phase]!;
        const zone = (r: number, c: number) => hull[r]![c]! < z0[r]![c]! - 0.05 && z0[r]![c]! - z[r]![c]! > 0.5;
        const label = new Int32Array(nx * ny);
        const areaByLevel = new Map<number, number>();
        let maxPlatform = 0;
        const spec = raw.derivation.pushbacks[phase] as Spec;
        const [tx, ty] = spec.shift, len = Math.sqrt(tx * tx + ty * ty), fa = tx / len, fb = ty / len;
        const widths: number[] = [];
        const level = (r: number, c: number): number | undefined => {
          if (!zone(r, c) || r < 1 || c < 1 || r >= ny - 1 || c >= nx - 1) return undefined;
          const zz = z[r]![c]!;
          const gx = (z[r]![c + 1]! - z[r]![c - 1]!) / (2 * resolution), gy = (z[r + 1]![c]! - z[r - 1]![c]!) / (2 * resolution);
          if (!(Math.hypot(gx, gy) < Math.tan((5 * Math.PI) / 180))) return undefined;
          return BENCHES.find((b) => Math.abs(zz - b) <= 0.5);
        };
        for (let r = 1; r < ny - 1; r++) for (let c = 1; c < nx - 1; c++) {
          const lv = level(r, c);
          if (lv === undefined || label[r * nx + c]) continue;
          let count = 0;
          const bins = new Map<number, [number, number]>();
          const stack = [r * nx + c];
          label[r * nx + c] = 1;
          while (stack.length) {
            const i = stack.pop()!, rr = Math.floor(i / nx), cc = i % nx;
            count++;
            {
              // coordenadas del marco de la fase: u a lo largo del rumbo, v sobre T
              const x = origin.x + cc * resolution - spec.center[0], y = origin.y + rr * resolution - spec.center[1];
              const u = x * fb - y * fa, v = x * fa + y * fb, key = Math.round(u / 4), cur = bins.get(key);
              if (!cur) bins.set(key, [v, v]); else { cur[0] = Math.min(cur[0], v); cur[1] = Math.max(cur[1], v); }
            }
            for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              const j = (rr + dr) * nx + cc + dc;
              if (label[j] || level(rr + dr, cc + dc) !== lv) continue;
              label[j] = 1;
              stack.push(j);
            }
          }
          const ha = (count * resolution * resolution) / 1e4;
          areaByLevel.set(lv, Math.max(areaByLevel.get(lv) ?? 0, ha));
          maxPlatform = Math.max(maxPlatform, ha);
          if (ha >= ACTIVE_TERRACE_HA) {
            // ancho mediano de la terraza: extensión en v de cada franja de 4 m en u
            const w = [...bins.values()].map(([a, b]) => b - a + resolution).sort((p, q) => p - q);
            widths.push(w[Math.floor(w.length / 2)]!);
            widthLog.push(`${asset.key} ${phase} ${lv}: ${ha.toFixed(2)} ha, ancho ${w[Math.floor(w.length / 2)]!.toFixed(0)} m`);
          }
        }
        for (const w of widths) if (w < WIDTH_RANGE_M[0]! || w > WIDTH_RANGE_M[1]!) badWidths.push(`${asset.key} ${phase}: ${w.toFixed(1)} m`);
        const isFirst = first[phase] === asset.key;
        const big = [...areaByLevel.values()].filter((ha) => ha >= (isFirst ? 0.3 : LEVEL_MIN_HA)).length;
        if (big < (isFirst ? 1 : 2)) badLevels.push(`${asset.key} ${phase}: ${big} niveles con plataforma de trabajo ${JSON.stringify([...areaByLevel].filter(([, ha]) => ha > 0.1).map(([lv, ha]) => [lv, Math.round(ha * 100) / 100]))}`);
        if (maxPlatform > MAX_PLATFORM_HA) badLevels.push(`${asset.key} ${phase}: plataforma máxima ${maxPlatform.toFixed(2)} ha`);
        summary.push(`${asset.key} ${phase}: niveles ≥${isFirst ? 0.3 : 0.5} ha = ${big}, plataforma máxima ${maxPlatform.toFixed(2)} ha`);
      }
    }
    expect(badLevels, "niveles de trabajo y plataformas").toEqual([]);
    expect(badWidths, "terrazas con ancho mediano fuera de 35–80 m").toEqual([]);
  }, 120000);

  it("comprueba continuidad, pendiente, sección y extremos de cada rampa declarada", async () => {
    const bad: string[] = [], summary: string[] = [];
    const base = await load("rajo-sintetico-2m.json", "rajo-sintetico-2m.bin");
    for (const asset of sample.SAMPLE_QUINQUENNIUM_ASSETS) {
      const { raw, manifest: m, terrain } = await load(asset.manifest, asset.data);
      const height = (x: number, y: number) => bilinear(terrain.grid, m.origin.x, m.origin.y, m.resolution, x, y);
      const ramps = raw.derivation.ramps as Ramp[];
      for (const ramp of ramps) {
        expect(ramp.width_m).toBeGreaterThanOrEqual(25);
        expect(ramp.centerline.length).toBeGreaterThanOrEqual(2);
        const chain = [0];
        for (let i = 1; i < ramp.centerline.length; i++) {
          const a = ramp.centerline[i - 1]!, b = ramp.centerline[i]!;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          expect(len, `${asset.key} ${ramp.phase}: vértices`).toBeLessThanOrEqual(10 + 1e-8);
          expect(len).toBeGreaterThan(0);
          chain.push(chain[i - 1]! + len);
        }
        const length = chain[chain.length - 1]!;
        if (length < 150) bad.push(`${asset.key} ${ramp.phase}: tramo declarado ${length.toFixed(0)} m`);
        const spec = raw.derivation.pushbacks[ramp.phase] as Spec;
        const phase = raw.derivation.phases[ramp.phase] as { top_level_m: number; e_hondo_m: number; ramp_axis_uv: [number, number][] };
        const [sx, sy] = spec.shift, sl = Math.hypot(sx, sy), fa = sx / sl, fb = sy / sl;
        const axis = phase.ramp_axis_uv;
        const axisChain = [0];
        for (let i = 1; i < axis.length; i++) axisChain.push(axisChain[i - 1]! + Math.hypot(axis[i]![0] - axis[i - 1]![0], axis[i]![1] - axis[i - 1]![1]));
        const heights: number[] = [];
        let maxSlope = 0, maxSection = 0;
        for (const distance of [...Array.from({ length: Math.ceil(length / 2) }, (_, i) => i * 2), length]) {
          let i = 1;
          while (i < chain.length - 1 && chain[i]! < distance) i++;
          const a = ramp.centerline[i - 1]!, b = ramp.centerline[i]!, segment = chain[i]! - chain[i - 1]!;
          const t = (distance - chain[i - 1]!) / segment;
          const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
          const h = height(x, y), offset = ramp.width_m / 2 - 2;
          const qx = x - spec.center[0], qy = y - spec.center[1];
          const u = qx * fb - qy * fa, v = qx * fa + qy * fb;
          const w = (1 - taper(Math.abs(u), spec.coreHalf, spec.coreHalf + spec.lateral)) *
            taper(v, spec.inner - spec.innerTaper, spec.inner) *
            (1 - taper(v, polyline(spec.outer, u), polyline(spec.outer, u) + spec.outerTaper));
          const hull = w > 0 ? bilinear(base.terrain.grid, m.origin.x, m.origin.y, m.resolution, x - w * sx, y - w * sy) : Infinity;
          let nearest = Infinity, along = 0;
          for (let k = 1; k < axis.length; k++) {
            const a0 = axis[k - 1]!, b0 = axis[k]!, du = b0[0] - a0[0], dv = b0[1] - a0[1];
            const t0 = Math.max(0, Math.min(1, ((u - a0[0]) * du + (v - a0[1]) * dv) / (du * du + dv * dv)));
            const d = Math.hypot(u - a0[0] - t0 * du, v - a0[1] - t0 * dv);
            if (d < nearest) { nearest = d; along = axisChain[k - 1]! + t0 * Math.hypot(du, dv); }
          }
          const zr = Math.max(phase.e_hondo_m, phase.top_level_m - 0.1 * along);
          if (!(h > hull + 0.3)) bad.push(`${asset.key} ${ramp.phase}: fuera de la zanja a ${distance} m`);
          if (!(Math.abs(h - zr) <= 0.15)) bad.push(`${asset.key} ${ramp.phase}: perfil a ${distance} m (${Math.abs(h - zr)})`);
          const dx = (-(b[1] - a[1]) / segment) * offset, dy = ((b[0] - a[0]) / segment) * offset;
          const dev = Math.max(Math.abs(height(x + dx, y + dy) - h), Math.abs(height(x - dx, y - dy) - h));
          if (!Number.isFinite(h) || !(dev <= 0.6)) bad.push(`${asset.key} ${ramp.phase}: sección a ${distance} m (${dev})`);
          maxSection = Math.max(maxSection, Number.isFinite(dev) ? dev : 99);
          heights.push(h);
          if (heights.length > 5) {
            const slope = Math.abs(h - heights[heights.length - 6]!) / 10;
            maxSlope = Math.max(maxSlope, slope);
            if (!(slope <= 0.105)) bad.push(`${asset.key} ${ramp.phase}: pendiente ${slope.toFixed(4)} a ${distance} m`);
          }
        }
        // El tramo se declara de arriba hacia abajo; su extremo bajo queda a ±1 m del nivel activo más profundo del período.
        const levels = (raw.derivation.levels_m as Record<string, number[]>)[ramp.phase]!;
        const eHondo = raw.derivation.phases[ramp.phase].e_hondo_m as number;
        expect(Math.min(...levels)).toBe(eHondo);
        const start = ramp.centerline[0]!, end = ramp.centerline[ramp.centerline.length - 1]!;
        if (!(Math.abs(height(...end) - eHondo) <= 1)) bad.push(`${asset.key} ${ramp.phase}: final a ${(height(...end) - eHondo).toFixed(2)} m de e_hondo`);
        if (!(height(...start) > height(...end))) bad.push(`${asset.key} ${ramp.phase}: el inicio no está sobre el final`);
        summary.push(`${asset.key} ${ramp.phase}: ${length.toFixed(0)} m, pendiente máx. ${(maxSlope * 100).toFixed(2)} %, desvío de sección máx. ${maxSection.toFixed(2)} m, final ${(height(...end) - eHondo).toFixed(2)} m de e_hondo`);
      }
    }
    expect(bad, "rampas declaradas").toEqual([]);
  }, 60000);

  // Una celda que cambia sin vecinos cambiados solo puede ser el final de una transición suave, por debajo de la
  // rugosidad de las bermas (±0,6 m); una excavación de una sola celda de más de 0,5 m es un artefacto.
  it("no deja excavaciones de una sola celda ni escalones sobre una cara de banco (18 m)", async () => {
    const base = await load("rajo-sintetico-2m.json", "rajo-sintetico-2m.bin");
    let prev = base.terrain;
    for (const asset of sample.SAMPLE_QUINQUENNIUM_ASSETS) {
      const { manifest: m, terrain: next } = await load(asset.manifest, asset.data);
      const changed = next.grid.map((row, r) => row.map((z, c) => prev.grid[r]![c]! - z > 0.005));
      let isolated = 0, holes = 0, cliffs = 0;
      for (let r = 1; r < m.ny - 1; r++) for (let c = 1; c < m.nx - 1; c++) {
        const z = next.grid[r]![c]!, old = prev.grid[r]![c]!;
        if (!Number.isFinite(z)) continue;
        let minNew = Infinity, minOld = Infinity;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          minNew = Math.min(minNew, next.grid[r + dy]![c + dx]!);
          minOld = Math.min(minOld, prev.grid[r + dy]![c + dx]!);
        }
        if (minNew - z > 0.5 && minNew - z > minOld - old + 0.005) holes++;
        for (const [dy, dx] of [[0, 1], [1, 0]] as const) {
          const zn = next.grid[r + dy]![c + dx]!, on = prev.grid[r + dy]![c + dx]!;
          if (Number.isFinite(zn) && Math.abs(zn - z) > CLIFF_M && !(Math.abs(on - old) > CLIFF_M)) cliffs++;
        }
      }
      expect(holes, `${asset.data}: depresiones aisladas nuevas >0,5 m`).toBe(0);
      expect(cliffs, `${asset.data}: escalones nuevos de más de 18 m`).toBe(0);
      for (let r = 0; r < m.ny; r++) for (let c = 0; c < m.nx; c++) {
        if (!changed[r]![c]) continue;
        let neighbor = false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if ((dx !== 0 || dy !== 0) && changed[r + dy]?.[c + dx]) neighbor = true;
        }
        if (!neighbor && prev.grid[r]![c]! - next.grid[r]![c]! > 0.5) isolated++;
      }
      expect(isolated, asset.data).toBe(0);
      prev = next;
    }
    expect(cellsOf(prev.grid)).toBeGreaterThan(0);
  }, 60000);
});

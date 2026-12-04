// Genera los períodos sintéticos P1–P3 del rajo de ejemplo para la planificación.
// Uso, desde frontend/: node scripts/build-sample-periods.mjs
// Privacidad: deriva exclusivamente del asset público public/samples/rajo-sintetico-2m.{bin,json};
// nunca lee el STL ni datos de un rajo real.
//
// Método (pushback por traslación de pared, avance de arriba hacia abajo):
// - Casco final de cada pushback: z_casco(p) = z_P0(p − w(p)·T), con interpolación bilineal, donde T es un vector
//   horizontal hacia afuera del rajo, perpendicular al rumbo medio de la pared, y w ∈ [0, 1] vale 1 en el núcleo del
//   sector y baja a 0 con una transición suave (smoothstep) hacia los bordes laterales, el fondo y el exterior.
//   El casco es la misma pared desplazada: mismo banco, misma cara, misma berma.
// - Período k: z_k = min(z_(k−1), max(z_casco, L_k)) por pushback activo, donde L_k es la cota de la plataforma de
//   trabajo; coincide con una cota de berma detectada en P0 y baja de 2 a 4 bancos por período.
// Determinismo: sin aleatoriedad, fechas ni trigonometría; solo aritmética IEEE (+, −, ×, ÷, sqrt).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = resolve(root, 'public/samples');
const bundled = await build({ entryPoints: [resolve(root, 'src/services/sampleTerrain.ts')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'error' });
const lib = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const manifest0 = lib.parseSampleTerrainManifest(JSON.parse(readFileSync(resolve(dir, 'rajo-sintetico-2m.json'), 'utf8')));
const data0 = readFileSync(resolve(dir, manifest0.data.file));
const terrain0 = await lib.decodeSampleTerrain(manifest0, data0.buffer.slice(data0.byteOffset, data0.byteOffset + data0.byteLength));
const { nx, ny, resolution: res } = manifest0;
const { x: ox, y: oy } = manifest0.origin;
const z0 = terrain0.grid;

// Cotas de berma de P0 (mediana de celdas casi planas): 969,2 / 954,2 / 939,2 / 924,3 / 909,4 m; banco de 15 m.
const BENCH_TOP = 969.2;
const bench = (n) => BENCH_TOP - 15 * n;

// Sectores de pared. center: punto de la pared (origen del marco local); shift: T en metros (x este, y norte).
// u: coordenada a lo largo del rumbo; v: coordenada sobre la dirección de T (v > 0 hacia afuera del rajo).
// coreHalf: semilargo del núcleo (|u|); lateral: transición lateral. inner/innerTaper: borde del núcleo hacia el
// fondo (bajo la plataforma más baja) y su transición, que termina en el fondo del lóbulo y mide ≥ 1,5·|T|.
// outer: borde exterior del núcleo como polilínea [u, v], igual a la cresta de P0 más el desplazamiento efectivo
// (|T|·w lateral), de modo que w = 1 hasta la cresta nueva y luego baja en outerTaper metros hasta el terreno natural.
const PUSHBACKS = {
  A: {
    center: [2040, 1270], shift: [74, -67], coreHalf: 230, lateral: 130, inner: 20, innerTaper: 155, outerTaper: 60,
    outer: [[-340, 30], [-300, 75], [-260, 115], [-220, 160], [-180, 184], [-100, 182], [0, 190], [100, 202], [140, 202], [220, 184], [260, 169], [300, 107], [340, 30]],
  },
  B: {
    center: [2070, 1740], shift: [100, 4], coreHalf: 110, lateral: 130, inner: -70, innerTaper: 155, outerTaper: 25,
    outer: [[-260, 30], [-180, 55], [-140, 80], [-100, 95], [-60, 95], [0, 100], [260, 100]],
  },
};
// Plataforma de trabajo por período (null = pushback inactivo).
const PERIODS = [
  { A: bench(2) },
  { A: bench(4), B: bench(3) },
  { A: bench(6), B: bench(5) },
];

// smoothstep (C¹): pendiente máxima 1,5/ancho. Con transición hacia el fondo ≥ 1,5·|T| la traslación no se pliega.
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const ramp = (x, a, b) => smooth((x - a) / (b - a));

function polyline(points, u) {
  if (u <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [u1, v1] = points[i];
    if (u <= u1) {
      const [u0, v0] = points[i - 1];
      return v0 + (v1 - v0) * (u - u0) / (u1 - u0);
    }
  }
  return points[points.length - 1][1];
}

function sample(grid, x, y) {
  const fc = (x - ox) / res, fr = (y - oy) / res;
  const c = Math.floor(fc), r = Math.floor(fr);
  if (c < 0 || r < 0 || c + 1 >= nx || r + 1 >= ny) return NaN;
  const tx = fc - c, ty = fr - r;
  const a = grid[r][c], b = grid[r][c + 1], d = grid[r + 1][c], e = grid[r + 1][c + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
}

// Casco final de un pushback sobre P0; +Infinity donde no hay casco (w = 0 o fuera de datos).
function hull(spec) {
  const [cx, cy] = spec.center, [tx, ty] = spec.shift;
  const len = Math.sqrt(tx * tx + ty * ty), nxv = tx / len, nyv = ty / len;
  const out = [];
  for (let r = 0; r < ny; r++) {
    const row = new Float64Array(nx).fill(Infinity);
    for (let c = 0; c < nx; c++) {
      if (Number.isNaN(z0[r][c])) continue;
      const dx = ox + c * res - cx, dy = oy + r * res - cy;
      const u = dx * nyv - dy * nxv, v = dx * nxv + dy * nyv;
      const w = (1 - ramp(Math.abs(u), spec.coreHalf, spec.coreHalf + spec.lateral))
        * ramp(v, spec.inner - spec.innerTaper, spec.inner)
        * (1 - ramp(v, polyline(spec.outer, u), polyline(spec.outer, u) + spec.outerTaper));
      if (w <= 0) continue;
      const z = sample(z0, ox + c * res - w * tx, oy + r * res - w * ty);
      if (Number.isFinite(z)) row[c] = z;
    }
    out.push(row);
  }
  return out;
}

const hulls = Object.fromEntries(Object.entries(PUSHBACKS).map(([k, spec]) => [k, hull(spec)]));
let previous = z0;
for (let k = 0; k < PERIODS.length; k++) {
  const levels = PERIODS[k];
  const active = Object.keys(PUSHBACKS).filter((id) => levels[id] != null);
  const grid = previous.map((row, r) => row.map((old, c) => {
    if (Number.isNaN(old)) return old;
    let z = old;
    for (const id of active) z = Math.min(z, Math.max(hulls[id][r][c], levels[id]));
    return z;
  }));
  const encoded = lib.encodeSampleTerrain(grid);
  const sha = createHash('sha256').update(encoded.bytes).digest('hex');
  const asset = lib.SAMPLE_PERIOD_ASSETS[k];
  const metadata = { ...terrain0.metadata, bounds: { ...terrain0.metadata.bounds, min_z: encoded.z0 } };
  const manifest = {
    ...lib.buildSampleTerrainManifest({ metadata, encoded, dataSha256: sha, sourceExtent: manifest0.source_extent, source: manifest0.source, name: `Rajo sintético de ejemplo P${k + 1}`, dataFile: asset.data }),
    derivation: {
      from: k ? lib.SAMPLE_PERIOD_ASSETS[k - 1].data : manifest0.data.file,
      script: 'frontend/scripts/build-sample-periods.mjs',
      method: 'pushback por traslación de pared: z_k = min(z_(k-1), max(z_P0(p - w(p)·T), L_k))',
      bank_m: 15,
      platforms_m: Object.fromEntries(active.map((id) => [id, levels[id]])),
      pushbacks: Object.fromEntries(active.map((id) => [id, PUSHBACKS[id]])),
    },
  };
  const parsed = lib.parseSampleTerrainManifest(manifest, asset.data);
  const decoded = await lib.decodeSampleTerrain(parsed, encoded.bytes.buffer);
  writeFileSync(resolve(dir, asset.data), encoded.bytes);
  writeFileSync(resolve(dir, asset.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${asset.data} ${sha} z0=${encoded.z0} valid=${encoded.validCells}`);
  previous = decoded.grid;
}

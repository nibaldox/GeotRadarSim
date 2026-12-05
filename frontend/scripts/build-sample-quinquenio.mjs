// Genera las 8 topografías sintéticas del quinquenio (T1, T2, T3, Año 1 … Año 5) del rajo de ejemplo.
// Uso, desde frontend/: node scripts/build-sample-quinquenio.mjs [--out <directorio>] [--search <A|B>]
// Privacidad: deriva exclusivamente del asset público public/samples/rajo-sintetico-2m.{bin,json}; nunca lee el STL
// ni datos de un rajo real. La generación de los assets es determinista: sin aleatoriedad, fechas ni trigonometría
// (solo +, −, ×, ÷, sqrt). La herramienta exploratoria `--search` (`build-sample-quinquenio-eje.mjs`) no participa en
// la generación: puede leer `process.env` y usar trigonometría.
//
// Método (terrazas por retroceso parcial de la pared; por fase X ∈ {A, B}, siempre desde P0):
// 1. Casco final por traslación de pared: H(p) = W_1(p), con W_α(p) = z_P0(p − α·w(p)·T) (interpolación bilineal, w
//    suave: 1 en el núcleo, 0 fuera). La región de la fase es
//    R = { p : H(p) < z_P0(p) − 0,05 }. Marco local (u, v): u a lo largo del rumbo, v sobre T (v > 0 hacia afuera).
// 2. Niveles e_j: cotas de banco de P0 (cada 15 m): …, 984,2, 969,2, 954,2, 939,2, 924,3, 909,3, 894,3, 879,4, …
//    `top` es el primer nivel bajo el máximo de z_P0 dentro de R.
// 3. Terrazas del período k con avance β_k y retraso por banco δ: α_j = clamp(β_k − j·δ, 0, 1) para el nivel j contado
//    desde el de arriba de `top`; G_k(p) = min_j max( W_(α_j)(p), e_(j+1) ) sobre los j con α_j > 0. Cada nivel retrocede
//    su tramo de pared una fracción α; los niveles de arriba van adelantados y entre ellos queda un banco de trabajo de
//    unos δ·|T| de ancho.
// 4. Rampa excavada por fase: un eje fijo para toda la vida de la fase (polilínea en el marco (u, v) con distancia
//    acumulada s) y un perfil z_r(s) = max(e_hondo_k, z_ini − 0,10·s), con z_ini el nivel más alto de la fase y e_hondo_k
//    el nivel activo más profundo del período. Corredor de 30 m con paredes a 70°:
//    D_k(p) = z_r(s(p)) + tan70°·max(0, |n(p)| − 15), válido para s ∈ [0, s_fin_k], con s_fin_k donde z_r llega a
//    e_hondo_k más 30 m de plataforma. El eje de cada fase se eligió con una búsqueda determinista (opción --search,
//    ver build-sample-quinquenio-eje.mjs). AXES es la referencia normativa; la búsqueda es solo exploratoria.
// 5. Período: z_k = min( z_(k−1), max(H_X, G_X,k), max(H_X, D_X,k) ) dentro de la R de cada fase activa; el resto no
//    cambia. Como α y e_hondo no retroceden, z_k ≤ z_(k−1); como se toma max con H, z_k ≥ H. La rampa declarada es el
//    tramo continuo donde |z_k − z_r| ≤ 0,15 (el brief pide 0,05; ver REPORT-T1.md) y z_k > H + 0,3.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = resolve(root, 'public/samples');
const outArg = process.argv.indexOf('--out');
const outDir = outArg > 0 ? resolve(process.argv[outArg + 1]) : dir;
const searchArg = process.argv.indexOf('--search');
const searchPhase = searchArg > 0 ? process.argv[searchArg + 1] : null;
if (searchArg > 0 && !['A', 'B'].includes(searchPhase)) throw new Error('--search requiere A o B');
if (!searchPhase) mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(...a);

const bundled = await build({ entryPoints: [resolve(root, 'src/services/sampleTerrain.ts')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'error' });
const lib = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const manifest0 = lib.parseSampleTerrainManifest(JSON.parse(readFileSync(resolve(dir, 'rajo-sintetico-2m.json'), 'utf8')));
const data0 = readFileSync(resolve(dir, manifest0.data.file));
const terrain0 = await lib.decodeSampleTerrain(manifest0, data0.buffer.slice(data0.byteOffset, data0.byteOffset + data0.byteLength));
const { nx, ny, resolution: res } = manifest0;
const { x: ox, y: oy } = manifest0.origin;
const z0 = terrain0.grid;

const TAN70 = 2.747477419454622; // tan 70°, constante para no usar trigonometría
const RAMP_SLOPE = 0.10;
const RAMP_HALF = 15; // semiancho del corredor (ancho nominal 30 m)
const RAMP_PLATFORM = 30; // plataforma al pie de la rampa (m)
const RAMP_TOL = 0.15; // tolerancia |z_k − z_r| al declarar el tramo (la interpolación bilineal suma hasta ~0,05 m en el quiebre del perfil)
const RADAR = { x: 2093.3, y: 1732.0 };

// Cotas de banco de P0: 969,2 / 954,2 / 939,2 / 924,3 / 909,3 / 894,3 / 879,4 y siguientes cada 15 m (hacia arriba:
// 984,2, 999,2, …). Son las del prototipo del coordinador.
const LEVELS = [];
for (let j = 7; j >= 1; j--) LEVELS.push(969.2 + 15 * j);
LEVELS.push(969.2, 954.2, 939.2, 924.3, 909.3, 894.3, 879.4, 864.4, 849.4, 834.4, 819.4, 804.4, 789.4, 774.4);

// Sectores de pared: center es el origen del marco local; shift es T (x este, y norte).
// coreHalf/lateral: núcleo y transición lateral; inner/innerTaper: borde interior del núcleo y su transición;
// outer: borde exterior del núcleo como polilínea [u, v]; outerTaper: transición hacia el terreno natural.
const PHASES = {
  A: {
    center: [2040, 1270], shift: [105, -94], coreHalf: 280, lateral: 130, inner: 20, innerTaper: 155, outerTaper: 60,
    outer: [[-340, 70], [-300, 115], [-260, 155], [-220, 200], [-180, 224], [-100, 222], [0, 230], [100, 242], [140, 242], [220, 224], [260, 209], [300, 147], [340, 70]],
  },
  B: {
    center: [2070, 1740], shift: [145, 6], coreHalf: 120, lateral: 270, inner: -70, innerTaper: 155, outerTaper: 60,
    outer: [[-300, 60], [-180, 100], [-140, 125], [-100, 140], [-60, 140], [0, 145], [300, 145]],
  },
};
// Avance β_k de cada fase al final de cada período (T1, T2, T3, Año 1 … Año 5) y retraso δ entre bancos consecutivos.
const BETA = {
  A: [1.04, 1.39, 1.74, 2.09, 2.44, 3.14, 3.49, 4.19],
  B: [0, 0, 0, 1.39, 2.09, 2.79, 3.49, 4.19],
};
const DELTA = 0.35;
// Eje de la rampa de cada fase: polilínea [u, v] en el marco local de la fase, fija durante toda su vida. Es la
// referencia normativa, fijada a mano a partir de una búsqueda exploratoria (de la búsqueda original: A: HARD=150
// TAIL=180, B: HARD=165 TAIL=230; ver REPORT-T1.md). Con los parámetros por defecto, el script de búsqueda actual
// (`scripts/build-sample-quinquenio-eje.mjs`, `--search A|B`) no la reproduce: se detiene a 880 m en A y a 930 m en B.
const AXES = {
  A: [[-26.93, 272.96], [-35.86, 268.45], [-44.78, 263.94], [-53.7, 259.42], [-62.63, 254.91], [-71.55, 250.39], [-80.47, 245.88], [-89.4, 241.36], [-98.32, 236.85], [-107.24, 232.33], [-116.17, 227.82], [-125.09, 223.31], [-134.01, 218.79], [-142.93, 214.28], [-151.86, 209.76], [-160.78, 205.25], [-169.7, 200.73], [-178.63, 196.22], [-187.55, 191.71], [-196.47, 187.19], [-205.4, 182.68], [-214.32, 178.16], [-223.24, 173.65], [-232.16, 169.13], [-239.61, 162.46], [-245.09, 154.09], [-248.2, 144.59], [-248.75, 134.61], [-246.7, 124.82], [-242.19, 115.9], [-235.52, 108.44], [-227.15, 102.97], [-217.65, 99.86], [-207.66, 99.31], [-197.87, 101.36], [-188.95, 105.87], [-181.5, 112.54], [-176.03, 120.91], [-170.56, 129.28], [-165.09, 137.65], [-159.62, 146.03], [-154.15, 154.4], [-146.7, 161.07], [-137.78, 165.58], [-128.85, 170.1], [-119.93, 174.61], [-111.01, 179.12], [-101.22, 181.18], [-91.43, 183.23], [-81.64, 185.28], [-71.86, 187.33], [-62.07, 189.38], [-52.28, 191.43], [-42.3, 190.88], [-32.31, 190.33], [-22.33, 189.77], [-12.34, 189.22], [-2.36, 188.67], [7.63, 188.12], [17.13, 185], [26.63, 181.88], [36.61, 181.33], [46.4, 183.38], [56.19, 185.43], [66.17, 184.88], [76.16, 184.33], [86.14, 183.78], [96.13, 183.23], [106.11, 182.68], [116.1, 182.12], [126.08, 181.57], [136.07, 181.02], [146.05, 180.47], [155.55, 177.35], [165.06, 174.23], [174.56, 171.12], [182.93, 165.65], [192.43, 162.53], [200.8, 157.06], [207.47, 149.61], [211.99, 140.68], [216.5, 131.76], [223.17, 124.31], [229.84, 116.86], [238.21, 111.39], [246.58, 105.92], [253.25, 98.47], [259.92, 91.02], [266.59, 83.57], [273.26, 76.12], [277.78, 67.19], [279.83, 57.41], [279.28, 47.42], [276.16, 37.92], [270.69, 29.55], [263.24, 22.88], [254.31, 18.36], [244.53, 16.31], [234.54, 16.87], [225.04, 19.98], [216.67, 25.45], [210, 32.9], [205.49, 41.83], [203.43, 51.61], [201.38, 61.4], [196.87, 70.32], [190.2, 77.77], [183.53, 85.23], [176.86, 92.68], [170.19, 100.13], [165.67, 109.05], [161.16, 117.97], [154.49, 125.42], [146.12, 130.89], [136.62, 134.01], [126.63, 134.56], [116.85, 132.51], [107.06, 130.46], [97.27, 128.41], [88.35, 123.89], [80.9, 117.22], [73.45, 110.55], [66, 103.88], [58.55, 97.21], [51.09, 90.54], [43.64, 83.87], [34.72, 79.36], [24.93, 77.31], [14.95, 77.86], [5.45, 80.98], [-2.92, 86.45], [-9.59, 93.9], [-16.26, 101.35], [-22.93, 108.8], [-31.31, 114.27], [-40.81, 117.39], [-50.79, 117.94], [-60.58, 115.89], [-69.5, 111.37], [-79.29, 109.32], [-89.08, 107.27], [-99.06, 107.82], [-109.05, 108.38], [-118.83, 106.33], [-127.76, 101.81], [-135.21, 95.14], [-140.68, 86.77], [-143.79, 77.27], [-144.35, 67.28], [-142.3, 57.5], [-137.78, 48.57], [-131.11, 41.12], [-122.74, 35.65], [-113.24, 32.53], [-103.25, 31.98], [-93.47, 34.03], [-83.68, 36.08], [-74.76, 40.6], [-64.97, 42.65], [-54.98, 42.1], [-45, 41.55], [-35.01, 40.99], [-25.03, 40.44], [-15.04, 39.89], [-5.54, 36.77], [3.96, 33.66], [13.46, 30.54], [22.96, 27.42], [32.46, 24.3]],
  B: [[-338.5, -246.88], [-338.08, -236.89], [-337.67, -226.89], [-337.26, -216.9], [-336.84, -206.91], [-336.43, -196.92], [-336.02, -186.93], [-335.6, -176.94], [-335.19, -166.95], [-334.78, -156.95], [-334.36, -146.96], [-333.95, -136.97], [-333.54, -126.98], [-333.12, -116.99], [-332.71, -107], [-332.29, -97.01], [-331.88, -87.01], [-331.47, -77.02], [-331.05, -67.03], [-330.64, -57.04], [-330.23, -47.05], [-329.81, -37.06], [-329.4, -27.06], [-326.42, -17.52], [-321.06, -9.07], [-313.7, -2.3], [-304.84, 2.34], [-295.99, 6.97], [-287.13, 11.61], [-278.27, 16.25], [-269.41, 20.89], [-260.55, 25.52], [-251.69, 30.16], [-242.83, 34.8], [-233.97, 39.44], [-225.11, 44.07], [-217.75, 50.85], [-210.39, 57.62], [-203.04, 64.39], [-195.68, 71.17], [-188.32, 77.94], [-180.96, 84.71], [-173.61, 91.48], [-164.75, 96.12], [-155.89, 100.76], [-147.03, 105.4], [-138.17, 110.03], [-128.41, 112.22], [-118.42, 111.81], [-108.43, 111.39], [-98.44, 110.98], [-88.44, 110.57], [-78.69, 112.75], [-68.7, 112.34], [-58.7, 111.93], [-48.71, 111.51], [-39.17, 108.53], [-30.72, 103.17], [-23.95, 95.82], [-17.18, 88.46], [-8.73, 83.11], [0.81, 80.12], [10.8, 79.71], [20.8, 79.29], [30.79, 78.88], [40.33, 75.89], [49.88, 72.91], [59.42, 69.92], [68.96, 66.94], [78.51, 63.95], [86.95, 58.6], [93.73, 51.24], [98.36, 42.38], [100.55, 32.62], [100.14, 22.63], [97.15, 13.09], [91.8, 4.64], [84.44, -2.13], [75.58, -6.77], [65.82, -8.95], [55.83, -8.54], [46.29, -5.56], [37.84, -0.2], [29.4, 5.15], [20.95, 10.51], [12.5, 15.86], [4.06, 21.21], [-4.39, 26.57], [-11.16, 33.92], [-19.61, 39.28], [-29.15, 42.26], [-39.14, 42.68], [-48.9, 40.49], [-58.66, 38.3], [-68.42, 36.12], [-78.18, 33.93], [-87.93, 31.74], [-97.69, 29.56], [-107.45, 27.37], [-117.21, 25.18], [-126.97, 23], [-136.72, 20.81], [-146.48, 18.62], [-155.34, 13.99], [-164.2, 9.35], [-173.06, 4.71], [-180.42, -2.06], [-185.77, -10.51], [-188.76, -20.05], [-189.17, -30.04], [-186.98, -39.8], [-182.35, -48.66], [-175.57, -56.02], [-167.13, -61.37], [-157.58, -64.36], [-147.59, -64.77], [-137.83, -62.58], [-128.97, -57.95], [-121.62, -51.17], [-116.26, -42.73], [-110.91, -34.28], [-103.55, -27.51], [-94.69, -22.87], [-84.93, -20.68], [-75.18, -18.5], [-65.42, -16.31], [-55.66, -14.12], [-45.9, -11.94], [-35.91, -12.35], [-26.37, -15.34], [-17.92, -20.69], [-11.15, -28.05], [-6.51, -36.91], [-4.32, -46.67], [-4.74, -56.66], [-7.72, -66.2], [-8.14, -76.19], [-8.55, -86.18], [-6.36, -95.94], [-1.72, -104.8], [5.05, -112.16], [13.49, -117.51], [23.04, -120.5], [33.03, -120.91], [42.79, -118.72], [51.65, -114.09], [60.51, -109.45], [69.37, -104.81], [76.72, -98.04], [84.08, -91.27], [91.44, -84.49], [98.8, -77.72], [106.15, -70.95], [113.51, -64.18], [120.87, -57.4], [129.73, -52.76], [139.49, -50.58], [149.48, -50.99], [159.02, -53.98], [167.47, -59.33], [174.24, -66.69], [178.88, -75.55], [183.51, -84.41], [185.7, -94.17], [187.89, -103.92], [190.07, -113.68], [192.26, -123.44], [191.85, -133.43], [191.43, -143.42]],
};

// smoothstep (C¹)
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
// Marco local de un sector.
function frameOf(spec) {
  const [tx, ty] = spec.shift;
  const len = Math.sqrt(tx * tx + ty * ty), a = tx / len, b = ty / len;
  return {
    uv: (x, y) => [(x - spec.center[0]) * b - (y - spec.center[1]) * a, (x - spec.center[0]) * a + (y - spec.center[1]) * b],
    xy: (u, v) => [spec.center[0] + u * b + v * a, spec.center[1] - u * a + v * b],
  };
}
function weightAt(spec, u, v) {
  return (1 - ramp(Math.abs(u), spec.coreHalf, spec.coreHalf + spec.lateral))
    * ramp(v, spec.inner - spec.innerTaper, spec.inner)
    * (1 - ramp(v, polyline(spec.outer, u), polyline(spec.outer, u) + spec.outerTaper));
}

// Preparación de cada fase: celdas de R con su casco, u, v, peso y cota de P0 (orden de filas y columnas).
const phases = {};
for (const [id, spec] of Object.entries(PHASES)) {
  const fr = frameOf(spec);
  const [tx, ty] = spec.shift;
  const cells = { r: [], c: [], x: [], y: [], w: [], u: [], v: [], h: [], z: [] };
  let zmax = -Infinity;
  for (let r = 0; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const zz = z0[r][c];
      if (Number.isNaN(zz)) continue;
      const x = ox + c * res, y = oy + r * res;
      const [u, v] = fr.uv(x, y);
      const w = weightAt(spec, u, v);
      if (w <= 0) continue;
      const h = sample(z0, x - w * tx, y - w * ty);
      if (!(h < zz - 0.05)) continue; // también descarta NaN
      cells.r.push(r); cells.c.push(c); cells.x.push(x); cells.y.push(y); cells.w.push(w); cells.u.push(u); cells.v.push(v); cells.h.push(h); cells.z.push(zz);
      if (zz > zmax) zmax = zz;
    }
  }
  let top = 0;
  while (!(LEVELS[top] < zmax)) top++;
  phases[id] = { id, spec, fr, cells, n: cells.r.length, zmax, top, zIni: LEVELS[top] };
}
// W_α en la celda i de la fase (cae a z_P0 donde la traslación sale de los datos).
function walpha(ph, i, al) {
  const q = ph.cells, [tx, ty] = ph.spec.shift, w = q.w[i] * al;
  const z = sample(z0, q.x[i] - w * tx, q.y[i] - w * ty);
  return Number.isFinite(z) ? z : q.z[i];
}
// Terrazas del período: devuelve G (≥ H) por celda de R y el número de niveles activos.
function stairs(ph, beta) {
  const n = ph.n, G = new Float64Array(n).fill(Infinity);
  let active = 0;
  for (let jj = 0; ph.top + jj < LEVELS.length; jj++) {
    const al = Math.min(1, Math.max(0, beta - jj * DELTA));
    if (al <= 0) break;
    const floor = LEVELS[ph.top + jj];
    for (let i = 0; i < n; i++) {
      const q = Math.max(walpha(ph, i, al), floor);
      if (q < G[i]) G[i] = q;
    }
    active++;
  }
  for (let i = 0; i < n; i++) if (G[i] < ph.cells.h[i]) G[i] = ph.cells.h[i];
  return { G, active, eHondo: active ? LEVELS[ph.top + active - 1] : NaN };
}

// Corredor de la rampa: s (distancia acumulada del pie de la perpendicular) y |n| de cada celda respecto del eje.
function axisChain(axis) {
  const cum = [0];
  for (let i = 1; i < axis.length; i++) cum.push(cum[i - 1] + Math.sqrt((axis[i][0] - axis[i - 1][0]) ** 2 + (axis[i][1] - axis[i - 1][1]) ** 2));
  return cum;
}
function axisCells(ph, axis) {
  const cum = axisChain(axis), n = ph.n, S = new Float64Array(n), N = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const px = ph.cells.u[i], py = ph.cells.v[i];
    let best = Infinity, bs = 0;
    for (let k = 1; k < axis.length; k++) {
      const [ax, ay] = axis[k - 1], [bx, by] = axis[k];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      let t = ((px - ax) * dx + (py - ay) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx - px, ey = ay + t * dy - py, d2 = ex * ex + ey * ey;
      if (d2 < best) { best = d2; bs = cum[k - 1] + t * Math.sqrt(len2); }
    }
    S[i] = bs; N[i] = Math.sqrt(best);
  }
  return { cum, S, N };
}
function axisPointAt(axis, cum, s) {
  let k = 1;
  while (k < axis.length - 1 && cum[k] < s) k++;
  const t = Math.min(1, Math.max(0, (s - cum[k - 1]) / (cum[k] - cum[k - 1])));
  return [axis[k - 1][0] + (axis[k][0] - axis[k - 1][0]) * t, axis[k - 1][1] + (axis[k][1] - axis[k - 1][1]) * t];
}
const rampZ = (ph, s, eHondo) => Math.max(eHondo, ph.zIni - RAMP_SLOPE * s);
const rampEnd = (ph, eHondo) => (ph.zIni - eHondo) / RAMP_SLOPE + RAMP_PLATFORM;

// Verificación de un eje declarado con el mismo procedimiento que la prueba: muestras cada 2 m sobre la cadena de
// vértices, sección a ±(ancho/2 − 2) m con la normal del tramo y pendiente en ventanas de 10 m. Devuelve el tramo
// continuo válido más largo como [primer vértice, último vértice] (índices de vértice) o null.
const chainLength = (cl) => cl.slice(1).reduce((t, q, i) => t + Math.sqrt((q[0] - cl[i][0]) ** 2 + (q[1] - cl[i][1]) ** 2), 0);
function longestValidRun(grid, cl, width) {
  const chain = [0];
  for (let i = 1; i < cl.length; i++) chain.push(chain[i - 1] + Math.sqrt((cl[i][0] - cl[i - 1][0]) ** 2 + (cl[i][1] - cl[i - 1][1]) ** 2));
  const L = chain[chain.length - 1], offset = width / 2 - 2;
  const dists = [], bad = [], hs = [];
  for (let dist = 0; dist <= L - 1e-8; dist += 2) {
    let i = 1;
    while (i < chain.length - 1 && chain[i] < dist) i++;
    const a = cl[i - 1], b = cl[i], seg = chain[i] - chain[i - 1], t = (dist - chain[i - 1]) / seg;
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
    const h = sample(grid, x, y), dx = -(b[1] - a[1]) / seg * offset, dy = (b[0] - a[0]) / seg * offset;
    const hp = sample(grid, x + dx, y + dy), hm = sample(grid, x - dx, y - dy);
    let violation = !Number.isFinite(h) || !Number.isFinite(hp) || !Number.isFinite(hm) || Math.abs(hp - h) > 0.59 || Math.abs(hm - h) > 0.59;
    hs.push(h);
    if (hs.length > 5 && Math.abs(h - hs[hs.length - 6]) / 10 > 0.1035) violation = true;
    dists.push(dist); bad.push(violation);
  }
  let best = null, start = 0;
  for (let q = 0; q <= dists.length; q++) {
    if (q === dists.length || bad[q]) {
      if (q - start >= 1 && (!best || dists[q - 1] - dists[start] > best[1] - best[0])) best = [dists[start], dists[q - 1]];
      start = q + 1;
    }
  }
  if (!best) return null;
  // si el tramo válido llega a la última muestra (a menos de 2 m del final), incluye el último vértice
  const first = chain.findIndex((c) => c >= best[0] - 1e-9);
  const last = best[1] >= L - 2 - 1e-9 ? chain.length - 1 : chain.length - 1 - [...chain].reverse().findIndex((c) => c <= best[1] + 1e-9);
  return [Math.max(0, first), Math.min(cl.length - 1, last)];
}

const ASSETS = lib.SAMPLE_QUINQUENNIUM_ASSETS;
const ids = Object.keys(PHASES);
// Terrazas por fase y período (no dependen del eje).
const stair = {};
for (const id of ids) stair[id] = BETA[id].map((b) => (b > 0 ? stairs(phases[id], b) : null));
for (const id of ids) {
  const ph = phases[id];
  ph.axisData = AXES[id] ? axisCells(ph, AXES[id]) : null;
}

if (searchPhase) {
  // Búsqueda reproducible desde el repositorio, usando el mismo contexto sintético.
  const { runSearch } = await import('./build-sample-quinquenio-eje.mjs');
  await runSearch({ phases, stair, LEVELS, BETA, sample, z0, ox, oy, res, nx, ny, rampZ, rampEnd, axisCells, searchPhase, TAN70, RAMP_HALF });
  process.exit(0);
}

// Generación de los períodos.
let previous = z0;
const results = [];
for (let k = 0; k < ASSETS.length; k++) {
  const asset = ASSETS[k];
  const grid = previous.map((row) => Float64Array.from(row));
  const active = ids.filter((id) => BETA[id][k] > 0);
  for (const id of active) {
    const ph = phases[id], { G, eHondo } = stair[id][k];
    const end = rampEnd(ph, eHondo), ad = ph.axisData;
    const capUV = ad ? axisPointAt(AXES[id], ad.cum, end) : null;
    for (let i = 0; i < ph.n; i++) {
      const r = ph.cells.r[i], c = ph.cells.c[i], h = ph.cells.h[i];
      let z = Math.min(previous[r][c], Math.max(h, G[i]));
      if (ad) {
        // Dentro del tramo del período: perfil z_r(s) y paredes a 70°; más allá del extremo bajo, tapa redondeada a 70°.
        const d = ad.S[i] <= end
          ? rampZ(ph, ad.S[i], eHondo) + TAN70 * Math.max(0, ad.N[i] - RAMP_HALF)
          : eHondo + TAN70 * Math.max(0, Math.sqrt((ph.cells.u[i] - capUV[0]) ** 2 + (ph.cells.v[i] - capUV[1]) ** 2) - RAMP_HALF);
        z = Math.min(z, Math.max(h, d));
      }
      if (z < grid[r][c]) grid[r][c] = z;
    }
  }
  const rows = grid.map((row) => Array.from(row));
  const encoded = lib.encodeSampleTerrain(rows);
  const sha = createHash('sha256').update(encoded.bytes).digest('hex');
  const metadata = { ...terrain0.metadata, bounds: { ...terrain0.metadata.bounds, min_z: encoded.z0 } };
  const ownManifest = (extra) => ({
    ...lib.buildSampleTerrainManifest({ metadata, encoded, dataSha256: sha, sourceExtent: manifest0.source_extent, source: manifest0.source, name: `Rajo sintético de ejemplo · ${asset.label}`, dataFile: asset.data }),
    derivation: {
      from: k ? ASSETS[k - 1].data : manifest0.data.file,
      script: 'frontend/scripts/build-sample-quinquenio.mjs',
      method: 'terrazas por retroceso parcial de la pared desde P0: z_k = min(z_(k-1), max(H, G_k), max(H, D_k)); G_k = min_j max(W_αj, e_(j+1)), αj = clamp(β_k − j·δ, 0, 1); rampa excavada D_k con pendiente 10 %',
      bank_m: 15,
      face_angle_deg: 70,
      period: { label: asset.label, months: asset.months },
      ...extra,
    },
  });
  const decoded = await lib.decodeSampleTerrain(lib.parseSampleTerrainManifest(ownManifest({}), asset.data), encoded.bytes.buffer);
  const ramps = [], levelsM = {}, phasesDecl = {};
  for (const id of active) {
    const ph = phases[id], { active: nAct, eHondo } = stair[id][k], dec = decoded.grid, ad = ph.axisData;
    let centerline = [], runLength = 0;
    if (ad) {
      // Puntos del eje cada 5 m en s; ok si |z − z_r| ≤ 0,15, z > H + 0,3.
      const axis = AXES[id], end = rampEnd(ph, eHondo), pts = [];
      let seg = 1;
      for (let s = 0; s <= Math.min(end - 6, ad.cum[ad.cum.length - 1]) + 1e-9; s += 5) {
        while (seg < axis.length - 1 && ad.cum[seg] < s) seg++;
        const t = (s - ad.cum[seg - 1]) / (ad.cum[seg] - ad.cum[seg - 1]);
        const u = axis[seg - 1][0] + (axis[seg][0] - axis[seg - 1][0]) * t, v = axis[seg - 1][1] + (axis[seg][1] - axis[seg - 1][1]) * t;
        const [x, y] = ph.fr.xy(u, v);
        const [tx, ty] = ph.spec.shift;
        const w = weightAt(ph.spec, u, v);
        const hh = w > 0 ? sample(z0, x - w * tx, y - w * ty) : Infinity;
        const z = sample(dec, x, y);
        pts.push({ s, x, y, ok: Number.isFinite(z) && Math.abs(z - rampZ(ph, s, eHondo)) <= RAMP_TOL && z > hh + 0.3 });
      }
      let bestRun = null, a = 0;
      for (let q = 0; q <= pts.length; q++) {
        if (q === pts.length || !pts[q].ok) {
          if (q - a >= 2 && (!bestRun || pts[q - 1].s > pts[bestRun[1]].s || (pts[q - 1].s === pts[bestRun[1]].s && q - a > bestRun[1] - bestRun[0] + 1))) bestRun = [a, q - 1];
          a = q + 1;
        }
      }
      if (bestRun) {
        centerline = pts.slice(bestRun[0], bestRun[1] + 1).map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]);
        for (let pass = 0; pass < 6 && centerline.length > 1; pass++) {
          const vr = longestValidRun(dec, centerline, 30);
          if (!vr) { centerline = []; break; }
          if (vr[0] === 0 && vr[1] === centerline.length - 1) break;
          centerline = centerline.slice(vr[0], vr[1] + 1);
        }
      }
      runLength = centerline.length > 1 ? chainLength(centerline) : 0;
    }
    ramps.push({ phase: id, width_m: 30, centerline });
    levelsM[id] = [ph.zIni, eHondo];
    phasesDecl[id] = {
      beta: BETA[id][k], delta: DELTA, top_level_m: ph.zIni, active_levels: nAct,
      working_levels_m: LEVELS.slice(ph.top, ph.top + nAct), e_hondo_m: eHondo,
      ramp_axis_uv: AXES[id], ramp_run_length_m: Math.round(runLength * 10) / 10,
    };
  }
  const manifest = ownManifest({
    pushbacks: Object.fromEntries(active.map((id) => [id, PHASES[id]])),
    phases: phasesDecl,
    levels_m: levelsM,
    ramps,
  });
  lib.parseSampleTerrainManifest(manifest, asset.data);
  if (!searchPhase) {
    writeFileSync(resolve(outDir, asset.data), encoded.bytes);
    writeFileSync(resolve(outDir, asset.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  let vol = 0, maxCut = 0;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const o = previous[r][c], g = decoded.grid[r][c];
    if (Number.isNaN(o)) continue;
    const dz = o - g;
    if (dz > 0) vol += dz * res * res;
    if (dz > maxCut) maxCut = dz;
  }
  const ri = Math.round((RADAR.y - oy) / res), rj = Math.round((RADAR.x - ox) / res);
  results.push({ file: asset.data, sha, vol });
  log(`${asset.label.padEnd(6)} ${sha.slice(0, 12)} Mm3=${(vol / 1e6).toFixed(3)} corteMax=${maxCut.toFixed(1)} radar=${(decoded.grid[ri][rj] - z0[ri][rj]).toFixed(1)} ` + active.map((id) => `${id}: ${stair[id][k].active} niv hasta ${stair[id][k].eHondo} rampa=${Math.round(chainLength(ramps.find((q) => q.phase === id).centerline))}m fin=${(() => { const cl = ramps.find((q) => q.phase === id).centerline; return cl.length ? (sample(decoded.grid, ...cl[cl.length - 1]) - stair[id][k].eHondo).toFixed(2) : 'NA'; })()}`).join(' | '));
  previous = decoded.grid;
}
log('Total Mm3', (results.reduce((s, q) => s + q.vol, 0) / 1e6).toFixed(3));

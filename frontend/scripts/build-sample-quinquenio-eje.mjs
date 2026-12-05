// Búsqueda determinista del eje de la rampa de una fase (T1d). Módulo cargado por
//   node scripts/build-sample-quinquenio.mjs --search <A|B>
// Solo usa el asset público (a través del contexto del generador). Imprime el eje como polilínea [u, v] lista para AXES.
//
// AXES del generador es la referencia normativa; esta búsqueda es solo una herramienta de exploración.
// Modelo: la rampa baja 10 % desde z_ini; en cada período k debe ser excavable en su tramo final (≥ TAIL m antes de
// s_fin_k): z_r ≤ terreno T_k (sin los surcos de rampas previas, que solo bajan) en el eje y en un disco de 13 m, el
// casco H queda ≥ 0,3 m bajo z_r, y la zanja respecto de la superficie del período previo no supera el corte máximo.
// Programación dinámica por capas de s (cada 10 m) sobre (celda de 8 m, 48 rumbos), con giros de ±7,5° por paso
// (radio ≥ 76 m); la recompensa es la cantidad de períodos en que cada nodo es excavable (menos un castigo por zanjas
// profundas y por girar).
export async function runSearch(ctx) {
  const { phases, stair, z0, ox, oy, res, nx, ny, rampZ, rampEnd, searchPhase } = ctx;
  const ph = phases[searchPhase];
  const ids = Object.keys(phases);
  const TAIL = Number(process.env.TAIL ?? 200), CAPQ = Number(process.env.CAPQ ?? 40), CAPA = Number(process.env.CAPA ?? 90);
  const TURN = Number(process.env.TURN ?? 0.15);
  const HARD = Number(process.env.HARD ?? 150), SOFTW = Number(process.env.SOFTW ?? 3), HM = Number(process.env.HM ?? 1.0);
  const TD = Number(process.env.TURNDIR ?? 0); // 1: solo giros a la izquierda, −1: solo a la derecha, 0: ambos
  const DS = 10, CELL = 8, NH = Number(process.env.NH ?? 48), RAD = Number(process.env.RAD ?? 7);
  const BIG = 1e9;
  const flat = (f) => { const g = new Float64Array(nx * ny); for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) g[r * nx + c] = f(r, c); return g; };
  const T = [];
  for (let k = 0; k < 8; k++) {
    const g = flat((r, c) => (Number.isNaN(z0[r][c]) ? -BIG : z0[r][c]));
    for (const id of ids) {
      const p = phases[id], st = stair[id][k];
      if (!st) continue;
      for (let i = 0; i < p.n; i++) {
        const j = p.cells.r[i] * nx + p.cells.c[i], q = Math.max(p.cells.h[i], st.G[i]);
        if (q < g[j]) g[j] = q;
      }
    }
    T.push(g);
  }
  const T0 = flat((r, c) => (Number.isNaN(z0[r][c]) ? -BIG : z0[r][c]));
  const Hh = flat((r, c) => (Number.isNaN(z0[r][c]) ? BIG : z0[r][c]));
  for (let i = 0; i < ph.n; i++) Hh[ph.cells.r[i] * nx + ph.cells.c[i]] = ph.cells.h[i];
  const disc = [];
  for (let dy = -RAD; dy <= RAD; dy++) disc.push([dy, Math.floor(Math.sqrt(RAD * RAD - dy * dy))]);
  const morph = (g, isMin) => {
    const out = new Float64Array(nx * ny);
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      let v = isMin ? Infinity : -Infinity;
      for (const [dy, hw] of disc) {
        const rr = r + dy; if (rr < 0 || rr >= ny) { v = isMin ? -BIG : BIG; continue; }
        for (let dx = -hw; dx <= hw; dx++) {
          const cc = c + dx; if (cc < 0 || cc >= nx) { v = isMin ? -BIG : BIG; continue; }
          const q = g[rr * nx + cc];
          if (isMin ? q < v : q > v) v = q;
        }
      }
      out[r * nx + c] = v;
    }
    return out;
  };
  const Tmin = T.map((g) => morph(g, true));
  const Hmax = morph(Hh, false);
  console.log('mapas listos');

  // Corredores que se deben evitar (ejes de otras fases ya elegidos): AVOID = {"A": [[u, v], ...]}; radio AVOIDR m.
  let avoid = null;
  if (process.env.AVOID) {
    avoid = new Uint8Array(nx * ny);
    const R = Number(process.env.AVOIDR ?? 40);
    for (const [id, ax] of Object.entries(JSON.parse(process.env.AVOID))) {
      for (let i = 1; i < ax.length; i++) for (let f = 0; f < 1; f += 0.25) {
        const [x, y] = phases[id].fr.xy(ax[i - 1][0] + (ax[i][0] - ax[i - 1][0]) * f, ax[i - 1][1] + (ax[i][1] - ax[i - 1][1]) * f);
        const c0 = Math.round((x - ox) / res), r0 = Math.round((y - oy) / res), rr = Math.ceil(R / res);
        for (let dr = -rr; dr <= rr; dr++) for (let dc = -rr; dc <= rr; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r >= 0 && c >= 0 && r < ny && c < nx && dr * dr + dc * dc <= (R / res) ** 2) avoid[r * nx + c] = 1;
        }
      }
    }
  }
  const act = [];
  for (let k = 0; k < 8; k++) if (stair[searchPhase][k]) act.push(k);
  const eH = (k) => stair[searchPhase][k].eHondo;
  const sEnd = (k) => rampEnd(ph, eH(k));
  const nLayers = Math.ceil(Math.max(...act.map(sEnd)) / DS) + 1;
  console.log('períodos', act.join(','), 's_fin', act.map((k) => sEnd(k).toFixed(0)).join(','), 'capas', nLayers);
  const quarterly = (k) => k < 4;

  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let i = 0; i < ph.n; i++) { const x = ph.cells.x[i], y = ph.cells.y[i]; if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
  xmin -= 40; ymin -= 40;
  const ncx = Math.ceil((xmax + 40 - xmin) / CELL), ncy = Math.ceil((ymax + 40 - ymin) / CELL), nS = ncx * ncy * NH;
  console.log('bbox', xmin.toFixed(0), ymin.toFixed(0), ncx, ncy, 'estados/capa', nS);
  const DIRX = [], DIRY = [];
  for (let h = 0; h < NH; h++) { const a = (h * 2 * Math.PI) / NH; DIRX.push(Math.cos(a)); DIRY.push(Math.sin(a)); }

  const zrC = act.map((k) => { const a = new Float64Array(nLayers + 1); for (let i = 0; i <= nLayers; i++) a[i] = rampZ(ph, i * DS, eH(k)); return a; });
  const sEnds = act.map(sEnd);
  function node(i, x, y) {
    const c = Math.round((x - ox) / res), r = Math.round((y - oy) / res);
    if (c < 1 || r < 1 || c >= nx - 1 || r >= ny - 1) return null;
    const j = r * nx + c, s = i * DS, hc = Hh[j];
    let gain = 0;
    for (let a = 0; a < act.length; a++) {
      const k = act[a], se = sEnds[a];
      if (s > se + DS) continue;
      const inTail = s >= se - HARD, inSoft = s >= se - TAIL;
      const zr = zrC[a][i];
      let ok = T[k][j] >= zr - 0.04 && Tmin[k][j] >= zr - 0.5 && hc <= zr - HM && Hmax[j] <= zr + 0.3 && !(avoid && avoid[j]);
      if (ok) {
        const depth = (k > 0 ? T[k - 1][j] : T0[j]) - zr;
        if (depth > (quarterly(k) ? CAPQ : CAPA)) ok = false;
        else gain += (inSoft ? SOFTW : 1) - 0.004 * Math.max(0, depth - 15);
      }
      if (inTail && !ok) return null;
    }
    return gain;
  }

  const MINGAP = 8, MINSELF2 = Number(process.env.MINSELF ?? 45) ** 2;
  const ax = new Float64Array(nLayers + 2), ay = new Float64Array(nLayers + 2);
  if (process.env.DEBUG) {
    for (const i of String(process.env.DEBUG).split(',').map(Number)) {
      const cnt = {}; let all = 0;
      for (let q = 0; q < ph.n; q++) {
        const j = ph.cells.r[q] * nx + ph.cells.c[q];
        for (let a = 0; a < act.length; a++) {
          const k = act[a], zr = zrC[a][i];
          if (i * DS > sEnds[a] + DS) continue;
          const f = { T: T[k][j] >= zr - 0.04, Tmin: Tmin[k][j] >= zr - 0.5, H: Hh[j] <= zr - 0.3, Hmax: Hmax[j] <= zr + 0.5, cap: (k > 0 ? T[k - 1][j] : T0[j]) - zr <= (quarterly(k) ? CAPQ : CAPA) };
          const ok = f.T && f.Tmin && f.H && f.Hmax && f.cap;
          const key = 'k' + k;
          cnt[key] ??= { n: 0, ok: 0, T: 0, Tmin: 0, H: 0, Hmax: 0, cap: 0 };
          cnt[key].n++; if (ok) cnt[key].ok++; for (const nm of ['T', 'Tmin', 'H', 'Hmax', 'cap']) if (f[nm]) cnt[key][nm]++;
        }
      }
      console.log('capa', i, 's', i * DS, JSON.stringify(cnt));
    }
    return;
  }
  const NEG = -1e18;
  let score = new Float32Array(nS).fill(NEG), px = new Float64Array(nS), py = new Float64Array(nS);
  const pre = [null];
  for (let cy = 0; cy < ncy; cy++) for (let cx = 0; cx < ncx; cx++) {
    const x = xmin + (cx + 0.5) * CELL, y = ymin + (cy + 0.5) * CELL;
    const g = node(0, x, y);
    if (g === null) continue;
    for (let h = 0; h < NH; h++) { const st = (cy * ncx + cx) * NH + h; score[st] = g; px[st] = x; py[st] = y; }
  }
  for (let i = 0; i + 1 < nLayers; i++) {
    const ns = new Float32Array(nS).fill(NEG), nxp = new Float64Array(nS), nyp = new Float64Array(nS), np = new Int32Array(nS).fill(-1);
    let alive = 0;
    for (let st = 0; st < nS; st++) {
      const sc = score[st];
      if (sc <= NEG / 2) continue;
      const h = st % NH, x = px[st], y = py[st];
      // posiciones de los ancestros (capas i−MINGAP … 0), recorriendo los predecesores hacia atrás
      let na = 0;
      if (i >= MINGAP) {
        let cs = st, cx0 = x, cy0 = y;
        for (let j = i; j >= 1; j--) {
          const hj = cs % NH;
          cx0 -= DS * DIRX[hj]; cy0 -= DS * DIRY[hj]; cs = pre[j][cs];
          if (j - 1 <= i - MINGAP) { ax[na] = cx0; ay[na] = cy0; na++; }
        }
      }
      for (let dh = TD === 0 ? -1 : (TD < 0 ? -1 : 0); dh <= (TD < 0 ? 0 : 1); dh++) {
        const h2 = (h + dh + NH) % NH, x2 = x + DS * DIRX[h2], y2 = y + DS * DIRY[h2];
        let clash = false;
        for (let q = 0; q < na; q++) { const ex = ax[q] - x2, ey = ay[q] - y2; if (ex * ex + ey * ey < MINSELF2) { clash = true; break; } }
        if (clash) continue;
        const cx = Math.floor((x2 - xmin) / CELL), cy = Math.floor((y2 - ymin) / CELL);
        if (cx < 0 || cy < 0 || cx >= ncx || cy >= ncy) continue;
        const g = node(i + 1, x2, y2);
        if (g === null) continue;
        const v = sc + g - (dh === 0 ? 0 : TURN);
        const st2 = (cy * ncx + cx) * NH + h2;
        if (v > ns[st2]) { ns[st2] = v; nxp[st2] = x2; nyp[st2] = y2; np[st2] = st; }
      }
    }
    for (let st = 0; st < nS; st++) if (ns[st] > NEG / 2) alive++;
    pre.push(np); score = ns; px = nxp; py = nyp;
    if (i % 25 === 0) console.log('capa', i + 1, 'vivos', alive);
    if (!alive) { console.log('sin camino factible en la capa', i + 1, 's =', (i + 1) * DS); return; }
  }
  let best = 0;
  for (let st = 1; st < nS; st++) if (score[st] > score[best]) best = st;
  console.log('mejor puntaje', score[best].toFixed(2));
  const pts = new Array(nLayers);
  let st = best;
  pts[nLayers - 1] = [px[st], py[st]];
  for (let i = nLayers - 1; i >= 1; i--) {
    const p = pre[i][st];
    const h = st % NH;
    const [x, y] = pts[i];
    pts[i - 1] = [x - DS * DIRX[h], y - DS * DIRY[h]];
    st = p;
  }
  const axis = pts.map(([x, y]) => { const [u, v] = ph.fr.uv(x, y); return [Math.round(u * 100) / 100, Math.round(v * 100) / 100]; });
  let minSelf = Infinity, turn = 0;
  for (let i = 0; i < pts.length; i++) for (let j = i + 9; j < pts.length; j++) minSelf = Math.min(minSelf, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]));
  console.log('distancia mínima entre tramos no contiguos (m):', minSelf.toFixed(1));
  console.log('AXIS', searchPhase, JSON.stringify(axis));
}

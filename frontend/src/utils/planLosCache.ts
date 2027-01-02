import { LOSCellState, type LOSResponse } from "../types/api";

/** Estados completos y pares de índices en orden de celda VISIBLE, sin cuantizar. */
type PackedLos = {
  base: Omit<LOSResponse, "flat_quality_grid" | "flat_projection_grid">;
  indices: Uint32Array;
};
export type StoredLos = LOSResponse | PackedLos;

// Patrones IEEE 754 que emiten el motor y la unión para una celda no visible.
const NO_QUALITY = 0xbf800000; // -1
const NO_PROJECTION = 0x7fc00000; // NaN

export function storeLos(los: StoredLos): StoredLos {
  if ("indices" in los) return los;
  const { cell_states: states, flat_quality_grid: q, flat_projection_grid: p } = los;
  const size = states.length;
  // Con buffers compartidos o vistas parciales, empaquetar puede retener también el original.
  if (!(q instanceof Float32Array) || !(p instanceof Float32Array) || q.length !== size || p.length !== size ||
      q.byteLength !== q.buffer.byteLength || p.byteLength !== p.buffer.byteLength ||
      q.buffer === p.buffer || states.buffer === q.buffer || states.buffer === p.buffer) return los;

  const quality = new Uint32Array(q.buffer);
  const projection = new Uint32Array(p.buffer);
  let visible = 0;
  for (let i = 0; i < size; i++) {
    if (states[i] === LOSCellState.VISIBLE) visible++;
    else if (quality[i] !== NO_QUALITY || projection[i] !== NO_PROJECTION) return los;
  }
  // Para grillas densas el ahorro no compensa empaquetar las capas.
  if (visible >= size * 0.75) return los;
  const indices = new Uint32Array(visible * 2);
  let next = 0;
  for (let i = 0; i < size; i++) {
    if (states[i] !== LOSCellState.VISIBLE) continue;
    indices[next++] = quality[i]!;
    indices[next++] = projection[i]!;
  }
  const { flat_quality_grid: _q, flat_projection_grid: _p, ...base } = los;
  return { base, indices };
}

export function restoreLos(stored: StoredLos): LOSResponse {
  if (!("indices" in stored)) return stored;
  const { base, indices } = stored;
  const states = base.cell_states;
  const quality = new Uint32Array(states.length).fill(NO_QUALITY);
  const projection = new Uint32Array(states.length).fill(NO_PROJECTION);
  let next = 0;
  for (let i = 0; i < states.length; i++) {
    if (states[i] !== LOSCellState.VISIBLE) continue;
    quality[i] = indices[next++]!;
    projection[i] = indices[next++]!;
  }
  return { ...base, flat_quality_grid: new Float32Array(quality.buffer),
    flat_projection_grid: new Float32Array(projection.buffer) };
}

export function losBuffers(stored: StoredLos): ArrayBufferLike[] {
  if ("indices" in stored) return [stored.base.cell_states.buffer, stored.indices.buffer];
  const buffers: ArrayBufferLike[] = [stored.cell_states.buffer];
  if (stored.flat_quality_grid) buffers.push(stored.flat_quality_grid.buffer);
  if (stored.flat_projection_grid) buffers.push(stored.flat_projection_grid.buffer);
  return buffers;
}

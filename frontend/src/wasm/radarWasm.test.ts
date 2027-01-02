import { describe, expect, it } from 'vitest';
import { loadRadarWasm } from './loader';

function reference(values: number[]) {
  const finite = values.filter(Number.isFinite);
  return { finite_count: finite.length, nan_count: values.length - finite.length,
    min: finite.length ? Math.min(...finite) : null,
    max: finite.length ? Math.max(...finite) : null,
    mean: finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : null };
}

describe('radar WASM', () => {
  it.each([[1, NaN, -2, Infinity, 4, -Infinity], [NaN, Infinity, -Infinity, NaN]])('matches TS for %s', async (...values) => {
    const wasm = await loadRadarWasm();
    expect(wasm.grid_summary(new Float64Array(values), 2, values.length / 2)).toEqual(reference(values));
    expect(wasm.core_version()).toBe('0.1.0');
  });
  it.each([
    [1, 2, 'INVALID_DIMENSIONS'],
    [16385, 2, 'LIMIT_EXCEEDED'],
    [2, 2, 'LENGTH_MISMATCH'],
  ] as const)('returns typed error %s %s', async (rows, cols, code) => {
    const wasm = await loadRadarWasm();
    try { wasm.grid_summary(new Float64Array(0), rows, cols); throw new Error('no error'); }
    catch (error) { expect(error).toBeInstanceOf(Error); expect((error as Error).message).toBe(code); expect((error as Error & { code: string }).code).toBe(code); }
  });
});

describe('resident LOS terrain WASM binding', () => {
  it('owns the uploaded elevations and reproduces independent one-shot analyses', async () => {
    const wasm = await loadRadarWasm();
    const values = new Float64Array([1, 2, 7, 1, 2, NaN]);
    const grid = [2, 3, 100, -50, 2] as const;
    const terrain = new wasm.LosTerrain(values, ...grid);
    try {
      const original = values.slice();
      values.fill(0);
      const radarConfigurations: Parameters<typeof terrain.compute_analysis>[] = [
        [100, -50, 8, 0, 40, -90, 90, false, NaN, NaN, 120_000],
        [104, -48, 12, 0, 3, -90, 90, true, 205, 290, 120_000],
      ];
      for (const radar of radarConfigurations) {
        expect(terrain.compute_analysis(...radar)).toEqual(wasm.compute_los_analysis(original, ...grid, ...radar));
      }
    } finally {
      terrain.free();
    }
  });

  it.each([
    [0, 1, 1, 0, 'LOS_EMPTY_GRID'],
    [16_385, 1, 1, 0, 'LOS_GRID_DIMENSION_LIMIT'],
    [1001, 1000, 1, 0, 'LOS_GRID_CELL_LIMIT'],
    [2, 2, 1, 1, 'LOS_GRID_NOT_RECTANGULAR'],
    [1, 1, Number.MIN_VALUE, 1, 'LOS_RESOLUTION_AREA_UNREPRESENTABLE'],
    [2, 2, 1e154, 4, 'LOS_TOTAL_AREA_NOT_FINITE'],
  ] as const)('rejects terrain %s × %s at resolution %s during construction', async (rows, cols, resolution, length, code) => {
    const wasm = await loadRadarWasm();
    expect(() => new wasm.LosTerrain(new Float64Array(length), rows, cols, 0, 0, resolution)).toThrow(
      expect.objectContaining({ code }),
    );
  });
});

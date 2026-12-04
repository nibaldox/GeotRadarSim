import { describe, expect, it } from "vitest";
import { buildSampleTerrainManifest, decodeSampleTerrain, encodeSampleTerrain, parseSampleTerrainManifest, SAMPLE_TERRAIN_DATA_FILE, SAMPLE_PERIOD_ASSETS } from "./sampleTerrain";

const nodeFs = "node:fs";
async function read(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string) => Uint8Array };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(`${cwd}/public/samples/${name}`));
}
async function manifest(name: string) {
  return JSON.parse(new TextDecoder().decode(await read(name)));
}

describe("contrato de manifiestos de períodos", () => {
  it("admite solo el nombre esperado explícitamente", async () => {
    const base = await manifest("rajo-sintetico-2m.json");
    const p1 = { ...base, data: { ...base.data, file: "rajo-sintetico-p1-2m.bin" } };
    expect(() => parseSampleTerrainManifest(p1)).toThrow(/data.file/);
    expect(parseSampleTerrainManifest(p1, "rajo-sintetico-p1-2m.bin").data.file).toBe("rajo-sintetico-p1-2m.bin");
    expect(() => parseSampleTerrainManifest({ ...p1, data: { ...p1.data, file: "../evil.bin" } }, "rajo-sintetico-p1-2m.bin")).toThrow(/data.file/);
  });
  it("construye con nombre opcional sin cambiar el valor predeterminado", async () => {
    const m = parseSampleTerrainManifest(await manifest("rajo-sintetico-2m.json"));
    const t = await decodeSampleTerrain(m, (await read(m.data.file)).buffer);
    const input = { metadata: t.metadata, encoded: encodeSampleTerrain(t.grid), dataSha256: m.data.sha256, sourceExtent: m.source_extent, source: m.source };
    expect(buildSampleTerrainManifest(input).data.file).toBe(SAMPLE_TERRAIN_DATA_FILE);
    expect(buildSampleTerrainManifest({ ...input, dataFile: "x.bin" }).data.file).toBe("x.bin");
    expect(SAMPLE_PERIOD_ASSETS.map((x) => x.data)).toEqual(["rajo-sintetico-p1-2m.bin", "rajo-sintetico-p2-2m.bin", "rajo-sintetico-p3-2m.bin"]);
  });
});

describe("períodos sintéticos", () => {
  it("valida hash, grilla, máscara, monotonía y radar", async () => {
    const m0 = parseSampleTerrainManifest(await manifest("rajo-sintetico-2m.json"));
    const terrains = [await decodeSampleTerrain(m0, (await read(m0.data.file)).buffer)];
    const hashes = new Set<string>();
    for (const asset of SAMPLE_PERIOD_ASSETS) {
      const m = parseSampleTerrainManifest(await manifest(asset.manifest), asset.data);
      expect([m.nx, m.ny, m.resolution, m.origin, m.valid_cells]).toEqual([m0.nx, m0.ny, m0.resolution, m0.origin, m0.valid_cells]);
      hashes.add(m.data.sha256);
      const current = await decodeSampleTerrain(m, (await read(asset.data)).buffer);
      const previous = terrains[terrains.length - 1]!;
      for (let y = 0; y < m.ny; y++) for (let x = 0; x < m.nx; x++) {
        const z = current.grid[y]![x]!, p = previous.grid[y]![x]!;
        expect(Number.isNaN(z)).toBe(Number.isNaN(p));
        if (Number.isFinite(z)) expect(z).toBeLessThanOrEqual(p + 1e-8);
      }
      terrains.push(current);
    }
    expect(hashes.size).toBe(3);
    const x = Math.round((2093.3 - m0.origin.x) / m0.resolution), y = Math.round((1732 - m0.origin.y) / m0.resolution);
    const z = terrains.map((t) => t.grid[y]![x]!);
    expect(z[1]!).toBeGreaterThan(z[0]! - 2);
    expect(z[2]!).toBeLessThanOrEqual(z[0]! - 15);
    expect(z[3]!).toBeLessThanOrEqual(z[0]! - 15);
  }, 30000);

  it("excava entre 2 y 15 Mm³ por período, con corte máximo de 4 bancos más 5 m", async () => {
    const m0 = parseSampleTerrainManifest(await manifest("rajo-sintetico-2m.json"));
    let prev = await decodeSampleTerrain(m0, (await read(m0.data.file)).buffer);
    const cellArea = m0.resolution * m0.resolution;
    for (const asset of SAMPLE_PERIOD_ASSETS) {
      const m = parseSampleTerrainManifest(await manifest(asset.manifest), asset.data);
      const next = await decodeSampleTerrain(m, (await read(asset.data)).buffer);
      let volume = 0, maxCut = 0;
      for (let r = 0; r < m.ny; r++) for (let c = 0; c < m.nx; c++) {
        const cut = prev.grid[r]![c]! - next.grid[r]![c]!;
        if (cut > 0) volume += cut * cellArea;
        if (cut > maxCut) maxCut = cut;
      }
      expect(volume / 1e6, `${asset.data}: Mm³`).toBeGreaterThanOrEqual(2);
      expect(volume / 1e6, `${asset.data}: Mm³`).toBeLessThanOrEqual(15);
      expect(maxCut, `${asset.data}: corte máximo`).toBeLessThanOrEqual(65);
      prev = next;
    }
  }, 30000);

  // Una celda que cambia sin vecinos cambiados solo puede ser el final de una transición suave, por debajo de la
  // rugosidad de las bermas (±0,6 m); una excavación de una sola celda de más de 0,5 m es un artefacto.
  it("no deja excavaciones de una sola celda", async () => {
    const base = parseSampleTerrainManifest(await manifest("rajo-sintetico-2m.json"));
    let prev = await decodeSampleTerrain(base, (await read(base.data.file)).buffer);
    for (const asset of SAMPLE_PERIOD_ASSETS) {
      const m = parseSampleTerrainManifest(await manifest(asset.manifest), asset.data);
      const next = await decodeSampleTerrain(m, (await read(asset.data)).buffer);
      const changed = next.grid.map((row, r) => row.map((z, c) => prev.grid[r]![c]! - z > 0.005));
      let isolated = 0;
      let holes = 0;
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
      }
      expect(holes, `${asset.data}: depresiones aisladas nuevas >0,5 m`).toBe(0);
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
  });
});

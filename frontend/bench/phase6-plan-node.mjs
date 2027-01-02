import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { availableParallelism, cpus, loadavg, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [baselineInput, candidateInput, pairsInput] = process.argv.slice(2);
const pairs = Number(pairsInput ?? 5);
assert.ok(baselineInput && candidateInput && Number.isSafeInteger(pairs) && pairs > 0 && process.platform === "linux",
  "Usage on Linux: node phase6-plan-node.mjs <baseline-repo> <candidate-repo> [pairs=5]");
const baseline = resolve(baselineInput);
const candidate = resolve(candidateInput);
const bench = dirname(fileURLToPath(import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), "geot-plan-phase6-"));
const scenarios = ["control", "cold-4", "cold-48", "warm-4", "warm-48"];
const startLoad = loadavg();

async function build(repo, variant) {
  const root = join(repo, "frontend");
  const esbuild = await import(pathToFileURL(join(root, "node_modules/esbuild/lib/main.js")).href);
  const outfile = join(scratch, `${variant}.mjs`);
  const cache = join(root, "src/utils/planAreaCache.ts");
  await esbuild.build({
    entryPoints: [join(bench, "phase6-plan-fixture.ts")],
    absWorkingDir: root,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: { "@src": join(root, "src") },
    outfile,
    plugins: [{
      name: "optional-plan-area-cache",
      setup(plugin) {
        plugin.onResolve({ filter: /^@plan-area-cache$/ }, () => existsSync(cache)
          ? { path: cache } : { namespace: "pre-cache", path: cache });
        plugin.onLoad({ filter: /.*/, namespace: "pre-cache" }, () => ({ contents: "export const planAreaCache = undefined;" }));
      },
    }],
  });
  const sources = ["types/api.ts", "types/plan.ts", "utils/planCalc.ts", "utils/planAreaCache.ts",
    "utils/aoi/aoiMask.ts", "utils/aoi/aoiCoverage.ts", "utils/aoi/aoiPolygon.ts", "utils/qualityMetrics.ts",
    "utils/planLos.ts", "utils/planLosCache.ts", "utils/losMerge.ts"];
  const digest = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");
  const files = sources.filter((path) => existsSync(join(root, "src", path)));
  return {
    outfile,
    provenance: {
      bundle: await digest(outfile),
      sources: Object.fromEntries(await Promise.all(files.map(async (file) => [file, await digest(join(root, "src", file))]))),
    },
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

try {
  const bundles = {
    baseline: await build(baseline, "baseline"),
    candidate: await build(candidate, "candidate"),
  };
  const comparisons = {};
  for (const scenario of scenarios) {
    const measurements = { baseline: [], candidate: [] };
    for (let pair = 0; pair < pairs; pair++) {
      const order = pair % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"];
      for (const variant of order) {
        const resultPath = join(scratch, "sample.json");
        const file = await open(resultPath, "w");
        try {
          execFileSync(process.execPath, ["--expose-gc", bundles[variant].outfile, scenario],
            { stdio: ["ignore", file.fd, "inherit"] });
        } finally {
          await file.close();
        }
        const sample = JSON.parse(await readFile(resultPath, "utf8"));
        measurements[variant].push(sample);
      }
    }
    const digests = Object.values(measurements).flat().map(({ digest }) => digest);
    assert.ok(digests.every((digest) => digest === digests[0]), `Different results for ${scenario}`);
    const summary = Object.fromEntries(Object.entries(measurements).map(([name, samples]) => [
      name, {
        medianWallMs: median(samples.map(({ samples }) => median(samples.map(({ wallMs }) => wallMs)))),
        medianCpuMs: median(samples.map(({ samples }) => median(samples.map(({ cpuMs }) => cpuMs)))),
        medianProcessPeakRssBytes: median(samples.map(({ afterGc }) => afterGc.peakRss)),
        medianRssAfterGcBytes: median(samples.map(({ afterGc }) => afterGc.rss)),
        medianArrayBuffersAfterGcBytes: median(samples.map(({ afterGc }) => afterGc.arrayBuffers)),
        maskBytes: samples[0].afterGc.maskBytes,
      },
    ]));
    comparisons[scenario] = { summary, measurements, identicalResults: true };
    console.error(`${scenario}: ${summary.baseline.medianWallMs.toFixed(2)} → ${summary.candidate.medianWallMs.toFixed(2)} ms`);
  }
  console.log(JSON.stringify({
    date: new Date().toISOString(), pairs,
    environment: { node: process.version, v8: process.versions.v8, kernel: release(),
      cpu: cpus()[0]?.model, availableParallelism: availableParallelism(), startLoad, endLoad: loadavg() },
    provenance: Object.fromEntries(Object.entries(bundles).map(([variant, { provenance }]) => [variant, provenance])),
    comparisons,
  }, null, 2));
} finally {
  await rm(scratch, { recursive: true, force: true });
}

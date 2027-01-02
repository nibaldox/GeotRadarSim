// Usage: node frontend/bench/phase7-los.mjs path/to/base/pkg path/to/phase7/pkg
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const side = 192;
const repetitions = 3;
const pairs = 3;
const scenes = ["flat", "ring"];
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const wasm = (dir) => readFileSync(join(dir, "radar_wasm_bg.wasm"));

function fingerprint(output) {
  const hash = createHash("sha256");
  for (const key of Object.keys(output).sort()) {
    const value = output[key];
    hash.update(key);
    if (ArrayBuffer.isView(value)) {
      hash.update(value.constructor.name);
      hash.update(String(value.length));
      hash.update(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    } else {
      assert.equal(typeof value, "number");
      hash.update(Buffer.from(Float64Array.of(value).buffer));
    }
  }
  return hash.digest("hex");
}

async function sample(dir, scene) {
  const { initSync, LosTerrain } = await import(pathToFileURL(join(dir, "radar_wasm.js")));
  initSync({ module: wasm(dir) });
  const values = new Float64Array(side * side);
  const x = side / 2 + 0.25;
  const y = side / 2 + 0.625;
  if (scene === "ring") {
    for (let i = 0; i < values.length; i++) {
      const d = Math.max(Math.abs(i % side - x), Math.abs(Math.floor(i / side) - y));
      if (d >= 6 && d < 7) values[i] = 20;
    }
  }

  const terrain = new LosTerrain(values, side, side, 0, 0, 1);
  const residentKiB = process.memoryUsage.rss() / 1024;
  const timesMs = [];
  const run = () => terrain.compute_analysis(x, y, 2, 0, 10000, -90, 90, false, 0, 0, 120000);
  try {
    const warmup = run();
    const digest = fingerprint(warmup);
    const counts = [warmup.visible_count, warmup.shadow_count, warmup.unknown_ray_count];
    const visible = scene === "flat" ? values.length : 194;
    assert.deepEqual(counts, [visible, values.length - visible, 0]);
    for (let i = 0; i < repetitions; i++) {
      const start = performance.now();
      const result = run();
      timesMs.push(performance.now() - start);
      assert.equal(fingerprint(result), digest);
    }
    return { timesMs, residentKiB, peakKiB: process.resourceUsage().maxRSS, counts, digest };
  } finally {
    terrain.free();
  }
}

function compare(before, after) {
  const dirs = { before: resolve(before), after: resolve(after) };
  const launch = (variant, scene) => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(import.meta.url), "--child", dirs[variant], scene,
  ], { encoding: "utf8" }));
  const result = {
    node: process.version, v8: process.versions.v8, cpu: cpus()[0].model,
    os: [process.platform, release(), process.arch],
    beforeWasmSha256: sha256(wasm(dirs.before)), afterWasmSha256: sha256(wasm(dirs.after)),
    side, pairs, repetitions, scenarios: {},
  };
  assert.notEqual(result.beforeWasmSha256, result.afterWasmSha256);
  for (const scene of scenes) {
    const samples = [];
    let outputSha256;
    let counts;
    for (let i = 0; i < pairs; i++) {
      const pair = {};
      for (const variant of i % 2 ? ["after", "before"] : ["before", "after"]) {
        const { digest, counts: measured, ...metrics } = launch(variant, scene);
        outputSha256 ??= digest;
        counts ??= measured;
        assert.equal(digest, outputSha256, scene + " output mismatch");
        assert.deepEqual(measured, counts);
        pair[variant] = metrics;
      }
      samples.push(pair);
    }
    const summary = (variant) => ({
      medianMs: median(samples.map((pair) => median(pair[variant].timesMs))),
      medianPeakKiB: median(samples.map((pair) => pair[variant].peakKiB)),
    });
    result.scenarios[scene] = {
      counts, outputSha256, before: summary("before"), after: summary("after"),
      medianReductionPct: median(samples.map(({ before, after }) =>
        100 * (1 - median(after.timesMs) / median(before.timesMs)))),
      samples,
    };
  }
  return result;
}

const [first, second, scene] = process.argv.slice(2);
if (!first || !second) throw new Error("Expected two WASM package directories");
const report = first === "--child" ? await sample(second, scene) : compare(first, second);
console.log(JSON.stringify(report, null, 2));

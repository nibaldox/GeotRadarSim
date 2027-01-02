// Linux, two prebuilt WASM packages, production Vite bundles and real blob workers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { availableParallelism, cpus, release, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { startChromiumMemory } from "./los-worker-memory.mjs";

const [before, after, rounds = "3"] = process.argv.slice(2);
const pairs = Number(rounds);
assert.ok(before && after && Number.isInteger(pairs) && pairs > 0,
  "Usage: node phase8-optimizer-chromium.mjs <before-frontend> <after-frontend> [pairs=3]");
assert.equal(process.platform, "linux", "Requires /proc for renderer PSS");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const driver = await readFile(new URL("phase8-optimizer-browser.ts", import.meta.url), "utf8");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const base = "/GeotRadarSim/";
const scratch = await mkdtemp(join(tmpdir(), "geot-optimizer-"));

async function buildBenchmark(frontend, dist, variant) {
  const root = resolve(frontend);
  const { build } = await import(pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")));
  const entryUrl = "/bench/phase8-optimizer-browser.ts";
  const entryId = join(root, entryUrl);
  await build({
    root, configFile: join(root, "vite.config.ts"), configLoader: "runner", logLevel: "warn",
    build: { outDir: dist, emptyOutDir: true, copyPublicDir: false },
    plugins: [{
      name: "optimizer-benchmark-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          assert.ok(html.includes('src="/src/main.tsx"'), "Application entry changed");
          return html.replace('src="/src/main.tsx"', 'src="' + entryUrl + '"');
        },
      },
      resolveId: (id) => id === entryUrl ? entryId : null,
      load: (id) => id === entryId ? driver : null,
    }],
  });
  const html = await readFile(join(dist, "index.html"), "utf8");
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/u)?.[1];
  assert.ok(policy?.replaceAll("&#39;", "'").includes("worker-src 'self' blob:"), "Missing production CSP");
  const files = await readdir(join(dist, "assets"));
  const hashes = {};
  for (const file of files.filter((f) => /^(?:index|optimizer.*Worker|radar_wasm_bg)-.+\.(?:js|wasm)$/u.test(f))) {
    hashes[file] = sha256(await readFile(join(dist, "assets", file)));
  }
  const wasm = sha256(await readFile(join(root, "src/wasm/pkg/radar_wasm_bg.wasm")));
  assert.ok(Object.values(hashes).includes(wasm), "Bundled WASM does not match the local module");
  assert.ok(Object.keys(hashes).some((key) => key.startsWith("optimizerWorker-")));
  const sources = [
    "package-lock.json", "src/placement/suggestPositions.ts", "src/workers/optimizerWorker.ts",
    "src/utils/optimizer/optimize.ts", "../rust/radar-core/src/los.rs", "../rust/radar-wasm/src/lib.rs",
    ...(variant === "after" ? [
      "src/workers/optimizerParallel.ts", "src/workers/optimizerCandidateWorker.ts", "src/workers/optimizerScoring.ts",
    ] : []),
  ];
  const sourcesSha256 = {};
  for (const file of sources) sourcesSha256[file] = sha256(await readFile(join(root, file)));
  return { wasm, csp: sha256(policy), hashes, sourcesSha256 };
}

async function serve(dist) {
  const mime = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
  const wasmServed = new Set();
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    const file = resolve(dist, path.slice(base.length) || "index.html");
    if (!path.startsWith(base) || !file.startsWith(dist + sep)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(file);
      if (extname(file) === ".wasm") wasmServed.add(sha256(bytes));
      response.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream" }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: "http://127.0.0.1:" + server.address().port + base, wasmServed };
}

// A fresh browser contains only the benchmark page and its worker tree.
async function observeWorkers(browser) {
  const session = await browser.newBrowserCDPSession();
  const workers = new Map();
  const active = new Set();
  let peak = 0;
  function observe({ targetInfo }) {
    if (targetInfo.type !== "worker") return;
    if (!workers.has(targetInfo.targetId)) active.add(targetInfo.targetId);
    workers.set(targetInfo.targetId, targetInfo);
    peak = Math.max(peak, active.size);
  }
  session.on("Target.targetCreated", observe);
  session.on("Target.targetInfoChanged", observe);
  session.on("Target.targetDestroyed", ({ targetId }) => active.delete(targetId));
  await session.send("Target.setDiscoverTargets", { discover: true });
  return async () => {
    const { targetInfos } = await session.send("Target.getTargets");
    await session.detach();
    assert.ok(workers.size > 0 && [...workers.values()].every(({ url }) => url.startsWith("blob:")));
    const live = targetInfos.filter(({ targetId }) => workers.has(targetId)).length;
    assert.equal(live, 0, "Optimizer workers survived the idle interval");
    return { created: workers.size, peak, live };
  };
}

async function measure(host, scene, mode) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
  let memory;
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (/content security policy/iu.test(message.text())) errors.push(message.text());
    });
    const diagnostics = await observeWorkers(browser);
    assert.ok((await page.goto(host.url))?.ok());
    memory = await startChromiumMemory(browser, { interval_ms: 30, retained_delay_ms: 1000 });
    await memory.begin();
    const { elapsedMs, timing, figures, violations, hardwareConcurrency } = await page.evaluate(
      ([withPolygon, mode]) => window.benchmarkOptimizer(withPolygon, mode), [scene === "polygon", mode],
    );
    await memory.finish();
    const pss = memory.results();
    assert.deepEqual(pss.errors, []);
    assert.ok(pss.evaluation_samples > 0, "Missing renderer PSS samples");
    assert.deepEqual(errors, []);
    assert.deepEqual(violations, []);
    assert.equal(figures.status, "OK");
    assert.deepEqual(figures.reduced, {});
    assert.equal(figures.coarse.candidates.length, figures.coarse.candidateValues.length);
    assert.ok(figures.coarse.greedy.selected.length > 0);
    assert.equal(Boolean(figures.coarse.aoi), scene === "polygon");
    const workers = await diagnostics();
    assert.equal(workers.created, timing.workers ?? 1, "Unexpected worker fallback");
    assert.ok(workers.peak <= (mode === "eco" ? 2 : 12));
    return {
      figures, hardwareConcurrency, chromium: browser.version(), elapsedMs, timing, workers,
      pssMiB: {
        intervalMs: pss.interval_ms, retainedDelayMs: pss.retained_delay_ms, samples: pss.evaluation_samples,
        baseline: pss.baseline.pss_mib, peak: pss.peak_evaluation_pss_mib, retained: pss.retained.pss_mib,
        trace: pss.samples.map(({ time_ms, pss_mib }) => [time_ms, pss_mib]),
      },
    };
  } finally {
    await memory?.close();
    await browser.close();
  }
}

const median = (numbers) => {
  const sorted = numbers.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

function summarize(samples, variant) {
  const sessions = samples.map((pair) => pair[variant]);
  return {
    medianMs: median(sessions.map((s) => s.elapsedMs)),
    medianPeakMiB: median(sessions.map((s) => s.pssMiB.peak)),
    medianRetainedMiB: median(sessions.map((s) => s.pssMiB.retained)),
    peakWorkers: Math.max(...sessions.map((s) => s.workers.peak)),
  };
}

const hosts = {};
try {
  const assets = {};
  for (const [variant, root] of Object.entries({ before, after })) {
    const dist = join(scratch, variant);
    assets[variant] = await buildBenchmark(root, dist, variant);
    hosts[variant] = await serve(dist);
  }
  assert.equal(assets.before.csp, assets.after.csp);
  assert.equal(assets.before.sourcesSha256["package-lock.json"], assets.after.sourcesSha256["package-lock.json"]);
  assert.notEqual(assets.before.wasm, assets.after.wasm);
  const result = {
    pairs, node: process.version, os: release(), cpu: cpus()[0].model, logicalCores: availableParallelism(),
    driverSha256: sha256(driver), assets, scenarios: {},
  };
  for (const scene of ["full", "polygon"]) {
    let reference;
    const samples = [];
    async function run(variant, mode = "auto") {
      const host = hosts[variant];
      host.wasmServed.clear();
      const { figures, ...session } = await measure(host, scene, mode);
      assert.deepEqual([...host.wasmServed], [assets[variant].wasm]);
      reference ??= figures;
      assert.deepEqual(figures, reference, "Changed candidates, scores or selection in " + scene);
      if (variant === "after" && session.hardwareConcurrency >= 4) {
        assert.ok(session.workers.created >= 2, "Expected parallel optimization on this hardware");
      }
      console.error(scene, variant, mode, session.elapsedMs.toFixed(1), "ms", session.workers.created, "workers");
      return session;
    }
    for (let i = 0; i < pairs; i++) {
      const pair = {};
      for (const variant of i % 2 ? ["after", "before"] : ["before", "after"]) pair[variant] = await run(variant);
      samples.push(pair);
    }
    const coarse = reference.coarse;
    result.scenarios[scene] = {
      objective: coarse.objective, grid: coarse.coarse, targets: coarse.aoi?.coarseCellCount,
      candidates: coarse.candidates.length, candidateValues: coarse.candidateValues, greedy: coarse.greedy,
      figuresSha256: sha256(JSON.stringify(reference)), figuresIdentical: true,
      before: summarize(samples, "before"), after: summarize(samples, "after"),
      medianReductionPct: median(samples.map(({ before, after }) => 100 * (1 - after.elapsedMs / before.elapsedMs))),
      samples,
      ...(scene === "full" && { controls: { eco: await run("after", "eco"), max: await run("after", "max") } }),
    };
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  for (const { server } of Object.values(hosts)) server.close();
  await rm(scratch, { recursive: true, force: true });
}

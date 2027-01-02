import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { availableParallelism, cpus, loadavg, release, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { traceLOSWorkers } from "./los-worker-trace.mjs";
import { startChromiumMemory } from "./los-worker-memory.mjs";
import { coldMemoryCheckpoints } from "./plan-memory-checkpoints.mjs";

const args = process.argv.slice(2);
const parallelPlan = args.includes("--parallel-plan");
const ecoControl = args.includes("--eco-control");
const phase5 = args.includes("--phase5");
const phase7 = args.includes("--phase7");
const memoryDiagnostic = args.includes("--memory-diagnostic");
const compareWasm = phase5 || phase7;
const [baselineInput, candidateFrontend = "--baseline-only", pairsArgument, finalFrontend] =
  args.filter((argument) => !["--parallel-plan", "--eco-control", "--phase5", "--phase7", "--memory-diagnostic"].includes(argument));
assert.ok(!ecoControl || (parallelPlan && candidateFrontend !== "--baseline-only"),
  "--eco-control requires a candidate in --parallel-plan mode");
const expectedPeak = process.env.PLAN_BENCH_EXPECTED_PEAK
  ? Number(process.env.PLAN_BENCH_EXPECTED_PEAK) : undefined;
assert.ok(expectedPeak === undefined || (Number.isSafeInteger(expectedPeak) && expectedPeak >= 2 && expectedPeak <= 12),
  "PLAN_BENCH_EXPECTED_PEAK must be an integer between 2 and 12");
const reuseBaseline = baselineInput?.endsWith(".json");
const savedBaseline = reuseBaseline ? JSON.parse(await readFile(baselineInput, "utf8")) : null;
const pairs = Number(pairsArgument ?? savedBaseline?.pairs ?? 3);
assert.ok(baselineInput && Number.isSafeInteger(pairs) && pairs > 0,
  "Usage: node plan-los-chromium.mjs <baseline-frontend|baseline.json> <candidate-frontend|--baseline-only> [pairs=3] [--parallel-plan] [--eco-control] [--phase5|--phase7]");
assert.ok(!phase5 || (!parallelPlan && !reuseBaseline && candidateFrontend !== "--baseline-only" && process.platform === "linux"),
  "--phase5 requires Linux, two local frontends, and fresh paired measurements");
assert.ok(!phase7 || (!phase5 && !parallelPlan && !reuseBaseline &&
  candidateFrontend !== "--baseline-only" && process.platform === "linux"),
  "--phase7 requires Linux, local frontends, and fresh paired measurements");
assert.ok(memoryDiagnostic ? phase7 && finalFrontend : !finalFrontend,
  "For memory diagnostics, provide <phase6-frontend> <phase7-frontend> <rounds> <phase8-frontend> --phase7 --memory-diagnostic");
if (savedBaseline) {
  assert.ok(candidateFrontend !== "--baseline-only" && !savedBaseline.assets.candidate &&
    savedBaseline.sessions.baseline.length === pairs && savedBaseline.figures_identical_across_sessions,
  "A saved baseline must come from --baseline-only and have the same session count");
  assert.equal(parallelPlan, savedBaseline.scenario === "parallel-plan", "Different baseline scenario");
}
const require = createRequire(import.meta.url);
const playwrightModule = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = require(playwrightModule);
const driver = await readFile(new URL("plan-los-browser.ts", import.meta.url), "utf8");
const scratch = await mkdtemp(join(tmpdir(), "geot-plan-los-chromium-"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const base = "/GeotRadarSim/";

async function buildBenchmark(frontend, dist, variant) {
  const root = resolve(frontend);
  const { build } = await import(pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")).href);
  const entryUrl = "/bench/plan-los-browser.ts";
  const entryId = join(root, entryUrl);
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    configLoader: "runner",
    logLevel: "warn",
    build: { outDir: dist, emptyOutDir: true },
    plugins: [{
      name: "benchmark-plan-los-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          assert.ok(html.includes('src="/src/main.tsx"'), "Application entry changed");
          return html.replace('src="/src/main.tsx"', `src="${entryUrl}"`);
        },
      },
      resolveId: (id) => id === entryUrl ? entryId : null,
      load: (id) => id === entryId ? driver : null,
    }],
  });
  const html = await readFile(join(dist, "index.html"), "utf8");
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\s*\/?\s*>/u)?.[1];
  assert.ok(policy, "Missing production CSP");
  const assets = await readdir(join(dist, "assets"));
  const hashAsset = async (pattern) => {
    const file = assets.find((name) => pattern.test(name));
    assert.ok(file, `Missing asset matching ${pattern}`);
    return sha256(await readFile(join(dist, "assets", file)));
  };
  const sampleNames = (await readdir(join(dist, "samples"))).filter((file) => /\.(bin|json)$/u.test(file));
  assert.equal(sampleNames.length, 18, "Expected nine DEM and metadata pairs");
  const samples = await Promise.all(sampleNames.map(async (file) => [file, sha256(await readFile(join(dist, "samples", file)))]));
  const wasm_sha256 = await hashAsset(/^radar_wasm_bg-.+\.wasm$/u);
  let provenance;
  if (compareWasm) {
    const sourceWasm = await readFile(join(root, "src/wasm/pkg/radar_wasm_bg.wasm"));
    assert.equal(wasm_sha256, sha256(sourceWasm), "Bundled WASM differs from local generated WASM");
    const paths = [
      "frontend/package-lock.json", "frontend/src/services/planEvaluation.ts", "frontend/src/store/planStore.ts",
      "frontend/src/workers/planWorker.ts", "frontend/src/utils/planCalc.ts",
      "rust/Cargo.lock", "rust/radar-core/src/los.rs", "rust/radar-wasm/src/lib.rs",
    ];
    if (variant === "candidate" && pairs >= 3) paths.push("frontend/src/utils/planLosCache.ts");
    if (phase7) paths.push("frontend/src/utils/planAreaCache.ts", "frontend/src/utils/qualityMetrics.ts");
    provenance = {
      wasm_bytes: sourceWasm.byteLength,
      sources_sha256: Object.fromEntries(await Promise.all(paths.map(async (file) =>
        [file, sha256(await readFile(join(root, "..", file)))]))),
    };
  }
  return {
    entry_sha256: await hashAsset(/^index-.+\.js$/u),
    plan_worker_sha256: await hashAsset(/^planWorker-.+\.js$/u),
    ...(parallelPlan && {
      plan_evaluation_source_sha256: sha256(await readFile(join(root, "src/services/planEvaluation.ts"))),
      plan_store_source_sha256: sha256(await readFile(join(root, "src/store/planStore.ts"))),
    }),
    wasm_sha256,
    ...provenance,
    csp_sha256: sha256(policy),
    samples_sha256: Object.fromEntries(samples),
  };
}

async function serve(dist) {
  const mime = new Map([[".html", "text/html"], [".js", "text/javascript"], [".json", "application/json"],
    [".wasm", "application/wasm"]]);
  const wasmServed = new Set();
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const path = resolve(dist, pathname.slice(base.length) || "index.html");
    if (!pathname.startsWith(base) || !path.startsWith(`${dist}${sep}`)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(path);
      if (compareWasm && extname(path) === ".wasm") wasmServed.add(sha256(bytes));
      response.writeHead(200, { "Content-Type": mime.get(extname(path)) ?? "application/octet-stream" }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}${base}`, wasmServed };
}

function expectedLos(periods, radars = ["R1", "R2"]) {
  return periods.flatMap((period) => radars.map((radar) => ({ period, radar })));
}

async function observeWorkers(browser, context, page) {
  const pageSession = await context.newCDPSession(page);
  const { targetInfo } = await pageSession.send("Target.getTargetInfo");
  await pageSession.detach();
  const discovery = await browser.newBrowserCDPSession();
  const workers = new Map();
  const live = new Set();
  let peak = 0;
  let nestedPeak = 0;
  const remember = ({ targetInfo: worker }) => {
    if (worker.type !== "worker" || worker.browserContextId !== targetInfo.browserContextId) return;
    if (!workers.has(worker.targetId)) live.add(worker.targetId);
    workers.set(worker.targetId, worker);
    peak = Math.max(peak, live.size);
    nestedPeak = Math.max(nestedPeak, [...live].filter((id) => workers.has(workers.get(id).parentId)).length);
  };
  discovery.on("Target.targetCreated", remember);
  discovery.on("Target.targetInfoChanged", remember);
  discovery.on("Target.targetDestroyed", ({ targetId }) => live.delete(targetId));
  await discovery.send("Target.setDiscoverTargets", { discover: true });
  return {
    close: () => discovery.detach(),
    async reset() {
      // Synchronize discovery after the automatically evaluated first period.
      await discovery.send("Target.getTargets");
      peak = live.size;
      nestedPeak = 0;
    },
    async diagnostics() {
      const { targetInfos } = await discovery.send("Target.getTargets");
      assert.ok(workers.size && [...workers.values()].every(({ url }) => url.startsWith("blob:")),
        "Missing blob workers in CDP discovery");
      return {
        workers_created: workers.size,
        workers_peak_live: peak,
        nested_workers_peak_live: nestedPeak,
        workers_alive_at_end: targetInfos.filter((target) => workers.has(target.targetId)).length,
      };
    },
  };
}

function compareLos(actual, expected) {
  const ordered = parallelPlan || compareWasm ? [...actual].sort((a, b) =>
    a.period.localeCompare(b.period) || a.radar.localeCompare(b.radar)) : actual;
  assert.deepEqual(ordered, expected);
}

async function measurePlanWithMemory(browser, page) {
  const phases = {};
  const figures = {};
  for (const name of ["example_load", "cold", "thresholds", "metric", "radar_move"]) {
    if (name === "cold") await page.evaluate(() => window.prepareColdPlanLos());
    const memory = await startChromiumMemory(browser, { interval_ms: 50, retained_delay_ms: 1000 });
    try {
      const before = await page.evaluate(() => window.retainedPlanLosBytes());
      if (name === "cold") assert.equal(before, 0, "Cold phase began with retained LOS");
      await memory.begin();
      const { phase, figures: phaseFigures } = name === "example_load"
        ? { phase: await page.evaluate(() => window.loadExample()) }
        : await page.evaluate((name) => window.benchmarkEvaluationPhase(name), name);
      await memory.finish();
      const pss = memory.results();
      assert.deepEqual(pss.errors, [], "PSS sampling did not complete");
      if (name === "cold") assert.ok(pss.evaluation_samples > 0, "No PSS samples during the cold phase");
      phases[name] = {
        ...phase, renderer_pss: pss, retained_los_bytes_before: before,
        retained_los_bytes: await page.evaluate(() => window.retainedPlanLosBytes()),
      };
      if (memoryDiagnostic && name === "cold") phases[name].diagnostic_memory = await coldMemoryCheckpoints(browser, page);
      if (phaseFigures) figures[name] = phaseFigures;
    } finally {
      await memory.close();
    }
  }
  return { phases, figures, ...await page.evaluate(() => window.planLosEnvironment()) };
}

async function measure(browser, url, candidate) {
  const context = await browser.newContext();
  let discovery;
  try {
    const page = await context.newPage();
    const workers = [];
    const errors = [];
    page.on("worker", (worker) => workers.push(worker.url()));
    page.on("pageerror", (error) => errors.push(error.message));
    if (parallelPlan || compareWasm) discovery = await observeWorkers(browser, context, page);
    const response = await page.goto(url);
    assert.ok(response?.ok(), `Unable to open ${url}`);
    const { phases, figures, csp_violations, hardware_concurrency, performance_mode } =
      compareWasm ? await measurePlanWithMemory(browser, page) : await page.evaluate(() => window.benchmarkPlanLos());
    assert.deepEqual(errors, []);
    assert.deepEqual(csp_violations, []);
    assert.ok(workers.length > 0 && workers.every((url) => url.startsWith("blob:")), "Missing blob workers");
    const periods = Array.from({ length: 9 }, (_, i) => `P${i + 1}`);
    for (const phase of Object.values(figures)) {
      assert.deepEqual(phase.map(({ id }) => id), periods);
      for (const { radars, union, operationalCount } of phase) {
        assert.equal(operationalCount, 2);
        assert.deepEqual(radars.map(({ radarId }) => radarId), ["R1", "R2"]);
        assert.ok(union && radars.every(({ status, coverage }) => status === "OPERATIONAL" && coverage));
      }
    }
    const retainedLos = candidate || parallelPlan || compareWasm;
    compareLos(phases.example_load.completed_los, expectedLos(["P1"]));
    compareLos(phases.cold.completed_los, expectedLos(periods));
    compareLos(phases.thresholds.completed_los, retainedLos ? [] : expectedLos(periods));
    compareLos(phases.metric.completed_los, retainedLos ? [] : expectedLos(periods));
    compareLos(phases.radar_move.completed_los, expectedLos(["P9"], retainedLos ? ["R1"] : ["R1", "R2"]));
    assert.notDeepEqual(figures.thresholds, figures.cold, "Thresholds did not change any figures");
    assert.notDeepEqual(figures.metric, figures.thresholds, "Metric did not change any figures");
    assert.notDeepEqual(figures.radar_move[8].radars[0], figures.metric[8].radars[0], "Radar move did not change R1 figures");
    assert.deepEqual(figures.radar_move[8].radars[1], figures.metric[8].radars[1]);
    assert.deepEqual(figures.radar_move.slice(0, 8), figures.metric.slice(0, 8));
    const diagnostics = await discovery?.diagnostics();
    let retainedGridHashes;
    if (compareWasm) {
      assert.equal(performance_mode, "auto");
      assert.ok(diagnostics.workers_peak_live <= 12, "Exceeded the 12-worker budget in Chromium");
      assert.equal(diagnostics.workers_alive_at_end, 0, "Workers still active after post-phase rest");
      for (const phase of Object.values(phases)) {
        assert.ok(phase.retained_los_bytes > 0 && phase.retained_los_bytes <= 128 * 1024 * 1024);
      }
      retainedGridHashes = await page.evaluate(() => window.hashRetainedPlanGrids());
    }
    if (parallelPlan) {
      assert.equal(performance_mode, "auto");
      const maxPartitions = Math.max(...phases.cold.partitions_used);
      if (!candidate) assert.equal(maxPartitions, 1);
      else {
        const p1Partitions = Math.max(...phases.example_load.partitions_used);
        assert.ok(p1Partitions >= 2 && p1Partitions <= 12, "Initial P1 LOS did not use 2–12 partitions");
        assert.ok(maxPartitions >= 2 && maxPartitions <= 12, "Cold plan LOS did not use 2–12 partitions");
        if (expectedPeak !== undefined) {
          assert.equal(p1Partitions, expectedPeak);
          assert.equal(maxPartitions, expectedPeak);
        }
      }
      assert.ok(diagnostics.workers_peak_live <= 12, "Exceeded the 12-worker budget in Chromium");
    }
    return {
      figures,
      retainedGridHashes,
      phases: Object.fromEntries(Object.entries(phases).map(([key, phase]) => [key, {
        ...phase, los_count: phase.completed_los.length,
      }])),
      hardware_concurrency,
      workers_created: workers.length,
      ...((parallelPlan || compareWasm) && { performance_mode, ...diagnostics, workers_observed_by_playwright: workers.length }),
    };
  } finally {
    await discovery?.close();
    await context.close();
  }
}

async function diagnoseCold(browser, url, figures, expectedWorkers, mode = "auto") {
  const context = await browser.newContext();
  let discovery;
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    discovery = await observeWorkers(browser, context, page);
    assert.ok((await page.goto(url))?.ok());
    if (mode === "eco") {
      await page.evaluate(() => localStorage.setItem("geotradarsim.los-performance", "eco"));
    }
    // Do the example load outside the diagnostic trace and keep the DEMs resident.
    await page.evaluate(async () => { await window.loadExampleForColdPlanLos(); });
    await discovery.reset();
    let result;
    const run = async () => { result = await page.evaluate(() => window.benchmarkColdPlanLos()); };
    const trace = mode === "auto" ? await traceLOSWorkers(browser, run) : await run();
    const workers = await discovery.diagnostics();
    assert.deepEqual(errors, []);
    assert.deepEqual(result.csp_violations, []);
    assert.deepEqual(result.figures, figures.cold);
    compareLos(result.phase.completed_los, expectedLos(figures.cold.map(({ id }) => id)));
    assert.equal(Math.max(...result.phase.partitions_used), expectedWorkers);
    assert.equal(workers.workers_peak_live, expectedWorkers);
    assert.equal(workers.nested_workers_peak_live, expectedWorkers - 1);
    if (trace) assert.ok(trace.concurrent_cpu_verified, "No overlapping LOS CPU time in Chromium trace");
    return { performance_mode: mode, ...workers, ...trace, cold: result.phase };
  } finally {
    await discovery?.close();
    await context.close();
  }
}

function distribution(values) {
  const samples = [...values].sort((a, b) => a - b);
  const lo = samples[Math.floor((samples.length - 1) / 2)];
  const hi = samples[Math.floor(samples.length / 2)];
  return { median: (lo + hi) / 2, min: samples[0], max: samples.at(-1) };
}

function summary(sessions) {
  return Object.fromEntries(Object.keys(sessions[0].phases).map((name) => {
    const phases = sessions.map((session) => session.phases[name]);
    const { median, min, max } = distribution(phases.map(({ elapsed_ms }) => elapsed_ms));
    return [name, {
      median_ms: median, min_ms: min, max_ms: max,
      completed_los_per_session: phases.map(({ los_count }) => los_count),
      ...(compareWasm && {
        renderer_baseline_pss_mib: distribution(phases.map(({ renderer_pss }) => renderer_pss.baseline.pss_mib)),
        renderer_peak_pss_mib: distribution(phases.map(({ renderer_pss }) => renderer_pss.peak_evaluation_pss_mib)),
        renderer_retained_pss_mib: distribution(phases.map(({ renderer_pss }) => renderer_pss.retained.pss_mib)),
        retained_los_bytes: distribution(phases.map((phase) => phase.retained_los_bytes)),
      }),
      ...(memoryDiagnostic && name === "cold" && {
        renderer_after_6s_pss_mib: distribution(phases.map(({ diagnostic_memory }) =>
          diagnostic_memory.after_6s.renderer_pss.pss_mib)),
        renderer_after_major_gc_pss_mib: distribution(phases.map(({ diagnostic_memory }) =>
          diagnostic_memory.after_major_gc.renderer_pss.pss_mib)),
      }),
    }];
  }));
}

let browser;
const servers = [];
try {
  const variants = savedBaseline ? {} : { baseline: baselineInput };
  if (candidateFrontend !== "--baseline-only") variants.candidate = candidateFrontend;
  if (memoryDiagnostic) variants.final = finalFrontend;
  const assets = savedBaseline?.assets ?? {};
  const urls = {};
  const served = {};
  const sessions = savedBaseline?.sessions ?? {};
  for (const [variant, frontend] of Object.entries(variants)) {
    const dist = join(scratch, variant);
    assets[variant] = await buildBenchmark(frontend, dist, variant);
    const { server, url, wasmServed } = await serve(dist);
    servers.push(server);
    urls[variant] = url;
    served[variant] = wasmServed;
    sessions[variant] = [];
  }
  if (assets.candidate) {
    for (const key of compareWasm ? ["csp_sha256", "samples_sha256"] : ["wasm_sha256", "csp_sha256", "samples_sha256"]) {
      assert.deepEqual(assets.candidate[key], assets.baseline[key], `Different ${key}`);
    }
    if (phase5 && pairs >= 3) {
      assert.notEqual(assets.candidate.wasm_sha256, assets.baseline.wasm_sha256, "Phase 5 requires independent WASM builds");
      assert.equal(assets.baseline.sources_sha256["rust/radar-core/src/los.rs"],
        "1c97d1c945f501f5fc77a6faf17fa5b2facbc18df7a70378367d7fac2b8b5c8c", "Baseline LOS source is not from abd6e9f");
      assert.notEqual(assets.candidate.sources_sha256["rust/radar-core/src/los.rs"],
        assets.baseline.sources_sha256["rust/radar-core/src/los.rs"], "Candidate lacks changes in LOS source");
    }
  }
  if (phase7) {
    assert.equal(assets.baseline.sources_sha256["rust/radar-core/src/los.rs"],
      "27f451576f77f0bf3af4f69dade7573dbf80579b65f645da53db82f40e576ead", "Baseline LOS source is not from 2697045");
    assert.notEqual(assets.candidate.sources_sha256["rust/radar-core/src/los.rs"],
      assets.baseline.sources_sha256["rust/radar-core/src/los.rs"], "Candidate lacks changes in LOS source");
    if (memoryDiagnostic) {
      for (const key of ["csp_sha256", "samples_sha256"]) {
        assert.deepEqual(assets.final[key], assets.baseline[key], `Different ${key} for final frontend`);
      }
    }
    const hashes = Object.values(assets).map((variant) => variant.wasm_sha256);
    assert.equal(new Set(hashes).size, hashes.length, "Expected distinct WASM builds");
  }
  const executablePath = process.env.CHROMIUM_EXECUTABLE;
  const launch = () => chromium.launch({ headless: true, ...(executablePath && { executablePath }) });
  if (!compareWasm) browser = await launch();
  let chromiumVersion = browser?.version();
  const cpu = cpus()[0]?.model;
  const logicalCores = availableParallelism();
  if (savedBaseline) {
    assert.equal(browser.version(), savedBaseline.chromium);
    assert.equal(process.version, savedBaseline.node);
    assert.equal(cpu, savedBaseline.cpu);
    assert.equal(logicalCores, savedBaseline.logical_cores);
  }
  const initialLoad = loadavg();
  const order = [];
  let figures = savedBaseline?.figures;
  let retainedGridHashes;
  for (let i = 0; i < pairs; i++) {
    const sequence = Object.keys(variants);
    if (memoryDiagnostic) sequence.push(...sequence.splice(0, i % sequence.length));
    else if (i % 2) sequence.reverse();
    order.push(sequence);
    for (const variant of sequence) {
      console.error(`Measuring Chromium session ${i + 1}/${pairs}, ${variant}`);
      if (compareWasm) browser = await launch();
      try {
        chromiumVersion ??= browser.version();
        assert.equal(browser.version(), chromiumVersion);
        served[variant].clear();
        const { figures: runFigures, retainedGridHashes: runGridHashes, ...session } =
          await measure(browser, urls[variant], variant === "candidate");
        figures ??= runFigures;
        assert.deepEqual(runFigures, figures, `Period and radar figures differ for session ${i + 1}, ${variant}`);
        if (compareWasm) {
          session.wasm_served_sha256 = [...served[variant]];
          assert.deepEqual(session.wasm_served_sha256, [assets[variant].wasm_sha256]);
          retainedGridHashes ??= runGridHashes;
          assert.deepEqual(runGridHashes, retainedGridHashes, `Retained LOS layers differ for session ${i + 1}, ${variant}`);
        }
        sessions[variant].push(session);
      } finally {
        if (compareWasm) {
          await browser.close();
          browser = undefined;
        }
      }
    }
  }
  const byVariant = Object.fromEntries(Object.keys(sessions).map((variant) => [variant, summary(sessions[variant])]));
  const baseline = byVariant.baseline;
  const candidate = byVariant.candidate;
  const speedup = candidate && Object.fromEntries(Object.keys(baseline).map((name) =>
    [name, baseline[name].median_ms / candidate[name].median_ms]));
  let trace;
  let eco;
  if (parallelPlan && candidate) {
    console.error("Tracing worker CPU during a separate cold candidate evaluation");
    trace = await diagnoseCold(browser, urls.candidate, figures,
      Math.max(...sessions.candidate[0].phases.cold.partitions_used));
    if (ecoControl) {
      console.error("Measuring a separate cold candidate evaluation in the Eco profile");
      eco = await diagnoseCold(browser, urls.candidate, figures, 2, "eco");
    }
  }
  console.log(JSON.stringify({
    ...(parallelPlan && { scenario: "parallel-plan" }),
    ...(phase5 && {
      scenario: "phase5", pilot: pairs < 3, baseline_commit: "abd6e9fcc5ebbb1640c240386ffdedca5cac31ab",
      kernel: release(), retained_grids_identical_across_sessions: true, retained_grid_hashes: retainedGridHashes,
    }),
    ...(phase7 && {
      scenario: memoryDiagnostic ? "plan-memory-diagnostic" : "phase7", pilot: pairs < 3,
      baseline_commit: "2697045f983494bf21c224ef4f5661ca3331b00b", baseline_includes_phase6: true,
      kernel: release(), retained_grids_identical_across_sessions: true, retained_grid_hashes: retainedGridHashes,
      ...(memoryDiagnostic && { versions: { baseline: "phase6", candidate: "phase7", final: "phase8" } }),
    }),
    chromium: chromiumVersion, node: process.version, cpu, logical_cores: logicalCores,
    load_average_before: initialLoad, load_average_after: loadavg(), pairs, order, assets, sessions, summary: byVariant,
    ...(savedBaseline && { baseline_run: { order: savedBaseline.order, load_average_before: savedBaseline.load_average_before,
      load_average_after: savedBaseline.load_average_after } }),
    ...(candidate && { candidate_speedup: speedup }),
    ...(trace && { cold_candidate_worker_trace: trace }),
    ...(eco && { cold_candidate_eco_control: eco }),
    figures_identical_across_sessions: true, figures,
  }, null, 2));
} finally {
  await browser?.close();
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  await rm(scratch, { recursive: true, force: true });
}

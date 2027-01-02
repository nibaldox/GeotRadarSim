import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { availableParallelism, cpus, loadavg, platform, release, tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startChromiumMemory } from "./los-worker-memory.mjs";
import { traceLOSWorkers } from "./los-worker-trace.mjs";

const [before, after, pairCount = "2", repeatedCount = "4", mode] = process.argv.slice(2);
const pairs = Number(pairCount);
const repetitions = Number(repeatedCount);
assert.ok(before && after && Number.isSafeInteger(pairs) && pairs > 0 &&
  Number.isSafeInteger(repetitions) && repetitions > 0 && [undefined, "--resident-dem", "--parallel", "--adaptive"].includes(mode),
"Usage: node los-worker-chromium.mjs <before-frontend> <after-frontend> [pairs=2] [repeats=4] [--resident-dem|--parallel|--adaptive]");
const residentDEM = mode === "--resident-dem";
const parallelLOS = mode === "--parallel";
const adaptiveLOS = mode === "--adaptive";
const inspectWorkers = parallelLOS || adaptiveLOS;

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const driver = await readFile(new URL("los-worker-browser.ts", import.meta.url), "utf8");
const scratch = await mkdtemp(join(tmpdir(), "geot-los-chromium-"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function buildBenchmark(frontend, dist, adaptiveCandidate) {
  const root = resolve(frontend);
  const vitePath = join(root, "node_modules/vite/dist/node/index.js");
  const { build } = await import(pathToFileURL(vitePath).href);
  const entryUrl = "/bench/geot-bench-los.ts";
  const entryId = join(root, entryUrl);
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    configLoader: "runner",
    logLevel: "warn",
    build: { outDir: dist, emptyOutDir: true },
    plugins: [{
      name: "benchmark-los-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          assert.ok(html.includes('src="/src/main.tsx"'), "Application entry changed");
          return html.replace('src="/src/main.tsx"', `src="${entryUrl}"`);
        },
      },
      resolveId: (id) => id === entryUrl ? entryId : null,
      load(id) {
        if (id !== entryId) return null;
        if (!adaptiveLOS) return driver;
        const measureMemory = `
          hooks.beforeAnalyses = () => window.benchmarkMemoryBegin();
          hooks.afterAnalyses = () => window.benchmarkMemoryEnd();
        `;
        if (!adaptiveCandidate) return driver + measureMemory;
        return driver + measureMemory + `
          import { getLOSPerformanceMode, setLOSPerformanceMode } from "../src/services/losPerformance";
          hooks.setMode = setLOSPerformanceMode;
          hooks.getMode = getLOSPerformanceMode;
        `;
      },
    }],
  });

  const html = await readFile(join(dist, "index.html"), "utf8");
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\s*\/?\s*>/u)?.[1];
  assert.ok(policy, "Missing production CSP");
  const assets = await readdir(join(dist, "assets"));
  const entry = assets.find((file) => /^index-.+\.js$/u.test(file));
  const worker = assets.find((file) => /^losWorker-.+\.js$/u.test(file));
  const wasm = assets.find((file) => /^radar_wasm_bg-.+\.wasm$/u.test(file));
  assert.ok(entry && worker && wasm, "Missing benchmark entry, LOS Worker, or WASM");
  const partitionWorker = assets.find((file) => /^losPartitionWorker-.+\.js$/u.test(file));
  return {
    entry_sha256: sha256(await readFile(join(dist, "assets", entry))),
    los_worker_sha256: sha256(await readFile(join(dist, "assets", worker))),
    wasm_sha256: sha256(await readFile(join(dist, "assets", wasm))),
    dem_sha256: sha256(await readFile(join(dist, "samples/rajo-sintetico-2m.bin"))),
    ...(inspectWorkers && { csp_sha256: sha256(policy) }),
    ...(partitionWorker && { los_partition_worker_sha256: sha256(await readFile(join(dist, "assets", partitionWorker))) }),
  };
}

async function serve(dist) {
  const base = "/GeotRadarSim/";
  const mime = new Map([
    [".html", "text/html"], [".js", "text/javascript"], [".svg", "image/svg+xml"],
    [".json", "application/json"], [".bin", "application/octet-stream"], [".wasm", "application/wasm"],
  ]);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const path = resolve(dist, pathname.slice(base.length) || "index.html");
    const local = relative(dist, path);
    if (!pathname.startsWith(base) || !local || local.startsWith("..") || isAbsolute(local)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(path);
      response.writeHead(200, { "Content-Type": mime.get(extname(path)) ?? "application/octet-stream" }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((respond, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", respond);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}${base}?engine=wasm` };
}

async function benchmarkPage(browser, url, maxRange, { repeat = repetitions, trace, profile } = {}) {
  const context = await browser.newContext();
  let discovery;
  let memory;
  try {
    const page = await context.newPage();
    const workers = [];
    const errors = [];
    page.on("worker", (worker) => workers.push(worker.url()));
    page.on("pageerror", (error) => errors.push(error.message));
    const dedicatedWorkers = new Map();
    if (inspectWorkers) {
      const pageSession = await context.newCDPSession(page);
      const { targetInfo: pageTarget } = await pageSession.send("Target.getTargetInfo");
      await pageSession.detach();
      discovery = await browser.newBrowserCDPSession();
      const rememberWorker = ({ targetInfo }) => {
        if (targetInfo.type === "worker" && targetInfo.browserContextId === pageTarget.browserContextId) {
          dedicatedWorkers.set(targetInfo.targetId, targetInfo);
        }
      };
      discovery.on("Target.targetCreated", rememberWorker);
      discovery.on("Target.targetInfoChanged", rememberWorker);
      await discovery.send("Target.setDiscoverTargets", { discover: true });
    }
    if (adaptiveLOS) {
      memory = await startChromiumMemory(browser);
      await page.exposeBinding("benchmarkMemoryBegin", memory.begin);
      await page.exposeBinding("benchmarkMemoryEnd", memory.finish);
    }
    const response = await page.goto(url);
    assert.ok(response?.ok(), `Unable to open ${url}`);
    let executionContext;
    if (inspectWorkers) {
      const headers = response.headers();
      assert.equal(headers["cross-origin-opener-policy"], undefined);
      assert.equal(headers["cross-origin-embedder-policy"], undefined);
      executionContext = await page.evaluate(() => {
        window.cspViolations = [];
        addEventListener("securitypolicyviolation", (event) => window.cspViolations.push(event.violatedDirective));
        return {
          cross_origin_isolated: crossOriginIsolated,
          shared_array_buffer: typeof SharedArrayBuffer !== "undefined",
          logical_cores: navigator.hardwareConcurrency,
          device_memory_gib: navigator.deviceMemory ?? null,
        };
      });
      assert.equal(executionContext.cross_origin_isolated, false);
      assert.equal(executionContext.shared_array_buffer, false);
    }
    const run = () => page.evaluate(({ count, maxRange, compareAllBytes, profile }) =>
      window.benchmarkLOS(count, maxRange, compareAllBytes, profile),
    { count: repeat, maxRange, compareAllBytes: inspectWorkers, profile });
    const result = trace ? await traceLOSWorkers(browser, run) : await run();
    assert.deepEqual(errors, []);
    assert.ok(workers.length && workers.every((url) => url.startsWith("blob:")), "Missing blob-bootstrapped workers");
    if (!inspectWorkers) return { ...result, workers_created: workers.length };
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    const workerTargets = [...dedicatedWorkers.values()];
    assert.ok(workerTargets.length >= workers.length && workerTargets.every(({ url }) => url.startsWith("blob:")),
      "Unexpected dedicated Worker targets");
    let liveWorkers;
    if (adaptiveLOS) {
      const { targetInfos } = await discovery.send("Target.getTargets");
      const liveIds = new Set(targetInfos.map(({ targetId }) => targetId));
      liveWorkers = workerTargets.filter(({ targetId }) => liveIds.has(targetId)).length;
    }
    return {
      ...result,
      workers_created: workerTargets.length,
      nested_workers_created: workerTargets.filter(({ parentId }) => dedicatedWorkers.has(parentId)).length,
      workers_observed_by_playwright: workers.length,
      execution_context: executionContext,
      ...(adaptiveLOS && { workers_alive_at_end: liveWorkers, memory: memory.results() }),
    };
  } finally {
    await discovery?.detach();
    await memory?.close();
    await context.close();
  }
}

function statistics(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const lower = sorted[Math.floor((sorted.length - 1) / 2)];
  const upper = sorted[Math.floor(sorted.length / 2)];
  return { median_ms: (lower + upper) / 2, min_ms: sorted[0], max_ms: sorted.at(-1) };
}

function summarize(assets, sessions) {
  return {
    assets, sessions,
    first: statistics(sessions.map((session) => session.first_ms)),
    repeated: statistics(sessions.flatMap((session) => session.repeated_ms)),
    first_post: statistics(sessions.map((session) => session.posts[0].ms)),
    repeated_post: statistics(sessions.flatMap((session) => session.posts.slice(1).map((post) => post.ms))),
    workers_created: sessions.reduce((total, session) => total + session.workers_created, 0),
    ...(parallelLOS && {
      nested_workers_created: sessions.reduce((total, session) => total + session.nested_workers_created, 0),
    }),
    dem_transmissions: sessions.flatMap((session) => session.posts).filter((post) => post.dem).length,
  };
}

function checkParity(expected, { summary, radar, states_base64, binary_outputs }, label) {
  const states = Buffer.from(states_base64, "base64");
  expected.states ??= states;
  expected.summary ??= summary;
  expected.radar ??= radar;
  assert.ok(states.equals(expected.states), `LOS cell states differ in ${label}`);
  assert.deepEqual(summary, expected.summary);
  assert.deepEqual(radar, expected.radar);
  if (!inspectWorkers) return;
  const bytes = Object.fromEntries(Object.entries(binary_outputs).map(([name, base64]) =>
    [name, Buffer.from(base64, "base64")]));
  expected.bytes ??= bytes;
  assert.deepEqual(Object.keys(bytes), Object.keys(expected.bytes));
  for (const [name, current] of Object.entries(bytes)) {
    assert.ok(current.equals(expected.bytes[name]), `LOS ${name} bytes differ in ${label}`);
  }
}

function describeParity({ states, summary: expectedSummary, radar, bytes }) {
  const { coverage_polygon, shadow_zones, ...summary } = expectedSummary;
  return {
    radar,
    result: {
      ...summary,
      cells_compared_per_run: states.length,
      cell_states_sha256: sha256(states),
      coverage_polygon_sha256: sha256(JSON.stringify(coverage_polygon)),
      shadow_zones_sha256: sha256(JSON.stringify(shadow_zones)),
      ...(bytes && { binary_parity: Object.fromEntries(Object.entries(bytes).map(([name, output]) =>
        [name, { bytes: output.length, sha256: sha256(output) }])) }),
    },
  };
}

async function compare(browser, scenarios, label, maxRange) {
  const sessions = { before: [], after: [] };
  const expected = {};
  for (let pair = 0; pair < pairs; pair++) {
    const order = pair % 2 === 0 ? ["before", "after"] : ["after", "before"];
    for (const version of order) {
      const { summary, radar, states_base64, binary_outputs, ...session } =
        await benchmarkPage(browser, scenarios[version].url, maxRange);
      checkParity(expected, { summary, radar, states_base64, binary_outputs }, `${version}, pair ${pair + 1}`);
      if (residentDEM || parallelLOS) {
        if (residentDEM || version === "before" || maxRange === 100) {
          assert.equal(session.workers_created, 1, `${version} did not reuse a single Worker`);
        } else {
          assert.ok(session.nested_workers_created > 0, "Missing nested parallel Workers for long LOS jobs");
          assert.equal(session.workers_created - session.nested_workers_created, 1, "Unexpected LOS coordinator restart");
        }
        const expectedDEMPosts = [true, ...Array(repetitions).fill(residentDEM && version === "before")];
        assert.deepEqual(session.posts.map((post) => post.dem), expectedDEMPosts,
          `Unexpected DEM transmissions in ${version}, pair ${pair + 1}`);
      }
      sessions[version].push(session);
      console.error(`${label} ${version} ${pair + 1}/${pairs}: ${session.workers_created} workers, ${session.first_ms.toFixed(1)} ms first`);
    }
  }
  return {
    ...describeParity(expected),
    before: summarize(scenarios.before.assets, sessions.before),
    after: summarize(scenarios.after.assets, sessions.after),
  };
}

async function compareProfiles(scenarios, maxRange, browserOptions) {
  const profiles = ["previous", "auto", "eco", "max"];
  const orders = Array.from({ length: pairs }, (_, index) => index % 2 === 0 ? profiles : [...profiles].reverse());
  const samples = Object.fromEntries(profiles.map((profile) => [profile, []]));
  const expected = {};
  let version;

  for (const [round, order] of orders.entries()) {
    for (const profile of order) {
      const previous = profile === "previous";
      const scenario = previous ? scenarios.before : scenarios.after;
      const start_load = loadavg();
      const browser = await chromium.launch(browserOptions);
      try {
        version ??= browser.version();
        assert.equal(browser.version(), version);
        const label = `${maxRange} m, ${profile}, round ${round + 1}`;
        const { summary, radar, states_base64, binary_outputs, ...session } = await benchmarkPage(
          browser, scenario.url, maxRange, { profile: previous ? undefined : profile },
        );
        checkParity(expected, { summary, radar, states_base64, binary_outputs }, label);
        assert.deepEqual(session.posts.map((post) => post.dem), [true, ...Array(repetitions).fill(false)]);
        assert.equal(session.workers_created - session.nested_workers_created, 1, `${label}: expected one coordinator`);
        if (session.worker_counts_by_analysis) {
          assert.ok(session.workers_created >= Math.max(...session.worker_counts_by_analysis),
            `${label}: fewer CDP Workers than used by LOS`);
        }
        if (maxRange === 100) assert.equal(session.workers_created, 1, `${label}: unexpected parallel work`);
        samples[profile].push({ round: round + 1, ...session, start_load, end_load: loadavg() });
        console.error(`${label}: ${session.workers_created} workers, ${session.first_ms.toFixed(1)} ms first, ` +
          `${statistics(session.repeated_ms).median_ms.toFixed(1)} ms repeat, ${session.memory.peak_pss_mib.toFixed(1)} MiB peak PSS`);
      } finally {
        await browser.close();
      }
    }
  }
  return {
    chromium: version,
    orders,
    ...describeParity(expected),
    profiles: Object.fromEntries(Object.entries(samples).map(([profile, sessions]) => [
      profile,
      summarize(profile === "previous" ? scenarios.before.assets : scenarios.after.assets, sessions),
    ])),
  };
}

async function compareVersions(browser, scenarios, startLoad) {
  const short = residentDEM || parallelLOS ? await compare(browser, scenarios, "short", 100) : undefined;
  const full = await compare(browser, scenarios, "full", parallelLOS ? 2500 : undefined);
  const endLoad = loadavg();
  let workerDiagnostics;
  if (parallelLOS) {
    workerDiagnostics = {};
    for (const version of ["before", "after"]) {
      workerDiagnostics[version] = await benchmarkPage(browser, scenarios[version].url, 2500, { repeat: 0, trace: true });
      console.error(`${version} trace: ${workerDiagnostics[version].compute_threads.length} compute threads, ` +
        `${workerDiagnostics[version].overlapping_thread_cpu_ms_lower_bound ?? "unknown"} ms concurrent CPU lower bound`);
    }
    assert.equal(workerDiagnostics.before.compute_threads.length, 1, "Expected one compute thread in the baseline");
    assert.ok(workerDiagnostics.after.concurrent_cpu_verified, "No overlapping LOS execution on CPU detected");
  }
  return {
    chromium: browser.version(),
    environment: { os: platform(), release: release(), cpu: cpus()[0]?.model, startLoad, endLoad,
      ...(parallelLOS && { available_parallelism: availableParallelism() }) },
    pairs,
    repetitions_per_page: repetitions,
    ...(short ? { cases: { full, short } } : full),
    ...(workerDiagnostics && { worker_diagnostics: workerDiagnostics }),
  };
}

let browser;
const servers = [];
try {
  const scenarios = {};
  for (const [label, root] of [["before", before], ["after", after]]) {
    const dist = join(scratch, label);
    const assets = await buildBenchmark(root, dist, label === "after");
    const { server, url } = await serve(dist);
    servers.push(server);
    scenarios[label] = { url, assets };
  }
  const { before: baseline, after: candidate } = scenarios;
  if (!residentDEM && !parallelLOS) {
    assert.equal(candidate.assets.wasm_sha256, baseline.assets.wasm_sha256, "WASM differs");
  }
  assert.equal(candidate.assets.dem_sha256, baseline.assets.dem_sha256, "DEM differs");
  if (inspectWorkers) assert.equal(candidate.assets.csp_sha256, baseline.assets.csp_sha256, "Production CSP differs");

  const browserOptions = {
    chromiumSandbox: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  };
  const startLoad = loadavg();
  if (adaptiveLOS) {
    const full = await compareProfiles(scenarios, 2500, browserOptions);
    const short = await compareProfiles(scenarios, 100, browserOptions);
    assert.equal(full.chromium, short.chromium);
    console.log(JSON.stringify({
      chromium: full.chromium,
      environment: { os: platform(), release: release(), cpu: cpus()[0]?.model,
        available_parallelism: availableParallelism(), startLoad, endLoad: loadavg() },
      rounds: pairs,
      repetitions_per_page: repetitions,
      cases: { full, short },
    }, null, 2));
  } else {
    browser = await chromium.launch(browserOptions);
    console.log(JSON.stringify(await compareVersions(browser, scenarios, startLoad), null, 2));
  }
} finally {
  await browser?.close();
  await Promise.all(servers.map((server) => new Promise((respond) => server.close(respond))));
  await rm(scratch, { recursive: true, force: true });
}

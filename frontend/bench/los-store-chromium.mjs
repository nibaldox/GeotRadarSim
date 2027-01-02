import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { availableParallelism, cpus, loadavg, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const [baseline, candidate, roundsArg = "3"] = process.argv.slice(2);
const rounds = Number(roundsArg);
assert.ok(baseline && candidate && Number.isSafeInteger(rounds) && rounds > 0,
  "Uso: node los-store-chromium.mjs <frontend-base> <frontend-candidato|--baseline-only> [rondas=3]");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const driver = await readFile(new URL("los-store-browser.ts", import.meta.url), "utf8");
const scratch = await mkdtemp(join(tmpdir(), "geot-los-store-"));
const base = "/GeotRadarSim/";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const scenarios = { plan: 2, multi_long: 2, single_short: 1, multi_short: 2 };

async function buildBenchmark(frontend, dist) {
  const root = resolve(frontend);
  const { build } = await import(pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")));
  const entry = "/bench/los-store-browser.ts";
  const id = join(root, entry);
  await build({
    root, configFile: join(root, "vite.config.ts"), configLoader: "runner", logLevel: "warn",
    build: { outDir: dist, emptyOutDir: true },
    plugins: [{
      name: "benchmark-los-store-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          assert.ok(html.includes('src="/src/main.tsx"'), "Application entry changed");
          return html.replace('src="/src/main.tsx"', `src="${entry}"`);
        },
      },
      resolveId: (path) => path === entry ? id : null,
      load: (path) => path === id ? driver : null,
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
  return {
    entry: await hashAsset(/^index-.+\.js$/u),
    plan_worker: await hashAsset(/^planWorker-.+\.js$/u),
    viewer_worker: await hashAsset(/^losWorker-.+\.js$/u),
    wasm: await hashAsset(/^radar_wasm_bg-.+\.wasm$/u),
    csp: sha256(policy),
    dem: sha256(await readFile(join(dist, "samples/rajo-sintetico-2m.bin"))),
    manifest: sha256(await readFile(join(dist, "samples/rajo-sintetico-2m.json"))),
  };
}

async function serve(dist) {
  const mime = new Map([[".html", "text/html"], [".js", "text/javascript"], [".json", "application/json"],
    [".wasm", "application/wasm"]]);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const path = resolve(dist, pathname.slice(base.length) || "index.html");
    if (!pathname.startsWith(base) || !path.startsWith(`${dist}${sep}`)) {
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
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}${base}?engine=wasm` };
}

async function measure(browser, url, scenario) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    assert.ok((await page.goto(url)).ok());
    const result = await page.evaluate((name) => window.benchmarkLOSStore(name), scenario);
    assert.deepEqual(errors, []);
    assert.deepEqual(result.violations, []);
    assert.equal(result.performance_mode, "auto");
    assert.equal(result.replies.length, scenarios[scenario]);
    assert.ok(result.after_last_los_reply_ms >= 0);
    return result;
  } finally {
    await context.close();
  }
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const variants = { baseline, ...(candidate === "--baseline-only" ? {} : { candidate }) };
const servers = [];
const builds = {};
const samples = {};
const order = [];
const reference = {};
let browser;
try {
  for (const [variant, frontend] of Object.entries(variants)) {
    const dist = join(scratch, variant);
    const assets = await buildBenchmark(frontend, dist);
    const { server, url } = await serve(dist);
    servers.push(server);
    builds[variant] = { assets, url };
    samples[variant] = Object.fromEntries(Object.keys(scenarios).map((name) => [name, []]));
  }
  if (builds.candidate) {
    for (const key of ["wasm", "csp", "dem", "manifest"]) {
      assert.equal(builds.candidate.assets[key], builds.baseline.assets[key], `Different ${key}`);
    }
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
  const initialLoad = loadavg();
  for (let round = 0; round < rounds; round++) {
    const sequence = Object.keys(variants);
    if (round % 2) sequence.reverse();
    order.push(sequence);
    for (const scenario of Object.keys(scenarios)) {
      for (const variant of sequence) {
        console.error(`Ronda ${round + 1}/${rounds}, ${scenario}, ${variant}`);
        const { parity, ...measurement } = await measure(browser, builds[variant].url, scenario);
        reference[scenario] ??= parity;
        assert.deepEqual(parity, reference[scenario], `LOS reproduction failed for ${scenario}, ${variant}`);
        samples[variant][scenario].push(measurement);
      }
    }
  }
  const summary = Object.fromEntries(Object.entries(samples).map(([variant, measurements]) => [variant,
    Object.fromEntries(Object.entries(measurements).map(([scenario, rows]) => [scenario, {
      median_ms: median(rows.map((row) => row.elapsed_ms)),
      median_after_last_los_reply_ms: median(rows.map((row) => row.after_last_los_reply_ms)),
    }]))]));
  console.log(JSON.stringify({
    chromium: browser.version(), node: process.version, cpu: cpus()[0]?.model, logical_cores: availableParallelism(),
    load_average_before: initialLoad, load_average_after: loadavg(), order, rounds,
    assets: Object.fromEntries(Object.entries(builds).map(([variant, { assets }]) => [variant, assets])),
    samples, summary, exact_result_parity: true,
  }, null, 2));
} finally {
  await browser?.close();
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  await rm(scratch, { recursive: true, force: true });
}

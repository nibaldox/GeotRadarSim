import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, loadavg, release } from "node:os";
import { extname, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const [beforeDist, afterDist, pairArgument = "4"] = process.argv.slice(2);
const pairs = Number(pairArgument);
assert.ok(beforeDist && afterDist && Number.isSafeInteger(pairs) && pairs > 0,
  "Uso: node viewer-render-chromium.mjs <dist-base> <dist-candidato> [pares=4]");

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = "/GeotRadarSim/";
const geometryIndices = 638980 * 3;
const viewport = { width: 1440, height: 1000 };
const durations = { warmup: 6000, idle: 6500, orbit: 3000, settle: 3000, finalIdle: 2500 };
const orbitMoves = 90;
const gpuSampleMs = 500;
const backend = process.env.WEBGL_BACKEND || "egl";
const backends = {
  egl: ["--use-angle=gl", "--ozone-platform=headless"],
  swiftshader: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
};
const args = backends[backend];
assert.ok(args, "WEBGL_BACKEND debe ser egl o swiftshader");

async function identifyBuild(directory) {
  const dist = resolve(directory);
  const names = await readdir(resolve(dist, "assets"));
  const hash = async (name) => createHash("sha256").update(await readFile(resolve(dist, name))).digest("hex");
  const asset = (expression) => {
    const name = names.find((file) => expression.test(file));
    assert.ok(name, `Falta el recurso ${expression} en ${dist}`);
    return hash(`assets/${name}`);
  };
  return {
    entry: await asset(/^index-[A-Za-z0-9_-]+\.js$/u),
    wasm: await asset(/^radar_wasm_bg-.+\.wasm$/u),
    dem: await hash("samples/rajo-sintetico-2m.bin"),
    manifest: await hash("samples/rajo-sintetico-2m.json"),
  };
}

async function serve(directory) {
  const dist = resolve(directory);
  const types = {
    ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
    ".svg": "image/svg+xml", ".woff": "font/woff", ".woff2": "font/woff2", ".wasm": "application/wasm",
  };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    const file = resolve(dist, path.slice(base.length) || "index.html");
    if (!path.startsWith(base) || !file.startsWith(dist + sep)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(file);
      response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}${base}` };
}

// Only instrument WebGL2 draws for the terrain mesh and the matrix that actually reaches that draw.
function instrumentTerrain(indexCount) {
  const gl2 = WebGL2RenderingContext.prototype;
  const names = new WeakMap();
  const programs = new WeakMap();
  const matrices = new WeakMap();
  const probe = { draws: [], moves: [], gpu: null };
  window.viewerRenderBench = probe;
  const getUniformLocation = gl2.getUniformLocation;
  const useProgram = gl2.useProgram;
  const uniformMatrix4fv = gl2.uniformMatrix4fv;
  const drawElements = gl2.drawElements;

  gl2.getUniformLocation = function (program, name) {
    const location = getUniformLocation.call(this, program, name);
    if (location) names.set(location, name);
    return location;
  };
  gl2.useProgram = function (program) {
    programs.set(this, program);
    return useProgram.call(this, program);
  };
  gl2.uniformMatrix4fv = function (location, transpose, value, ...rest) {
    const program = programs.get(this);
    if (program && names.get(location) === "modelViewMatrix") matrices.set(program, Array.from(value));
    return uniformMatrix4fv.call(this, location, transpose, value, ...rest);
  };
  gl2.drawElements = function (mode, count, ...rest) {
    if (mode === this.TRIANGLES && count === indexCount) {
      const matrix = matrices.get(programs.get(this));
      probe.draws.push({ at: performance.now(), matrix });
      if (probe.gpu === null) {
        const debug = this.getExtension("WEBGL_debug_renderer_info");
        probe.gpu = debug ? this.getParameter(debug.UNMASKED_RENDERER_WEBGL) : "unavailable";
      }
    }
    return drawElements.call(this, mode, count, ...rest);
  };
  window.addEventListener("pointermove", (event) => {
    if (event.buttons === 1) probe.moves.push(event.timeStamp);
  }, { capture: true, passive: true });
}

async function processSnapshot(cdp) {
  return { at: performance.now(), processes: (await cdp.send("SystemInfo.getProcessInfo")).processInfo };
}

function cpuPhase(start, end) {
  const initial = new Map(start.processes.map(({ id, cpuTime }) => [id, cpuTime]));
  const final = new Set(end.processes.map(({ id }) => id));
  assert.ok(start.processes.every(({ id }) => final.has(id)), "Un proceso de Chromium terminó durante la fase");
  const elapsedMs = end.at - start.at;
  const cpuSeconds = end.processes.reduce((sum, { id, cpuTime }) => sum + cpuTime - (initial.get(id) ?? 0), 0);
  return { elapsedMs, cpuSeconds, oneCorePercent: cpuSeconds * 100000 / elapsedMs };
}

async function proportionalMemory(cdp) {
  const { processes } = await processSnapshot(cdp);
  const pss = await Promise.all(processes.map(async ({ type, id }) => {
    const rollup = await readFile(`/proc/${id}/smaps_rollup`, "utf8");
    const kib = Number(rollup.match(/^Pss:\s+(\d+)\s+kB$/mu)?.[1]);
    assert.ok(Number.isFinite(kib), `No se pudo leer PSS del proceso ${id}`);
    return { type, mib: kib / 1024 };
  }));
  return { totalMiB: pss.reduce((sum, { mib }) => sum + mib, 0), processes: pss };
}

function monitorGpu() {
  const index = process.env.NVIDIA_GPU_INDEX;
  const samples = [];
  if (index === undefined) return { samples, stop() {}, enabled: false };
  const child = spawn("nvidia-smi", [
    "-i", index, "--query-gpu=utilization.gpu,power.draw,memory.used,clocks.current.graphics,clocks.current.memory,pstate",
    "--format=csv,noheader,nounits", `--loop-ms=${gpuSampleMs}`,
  ], { stdio: ["ignore", "pipe", "inherit"] });
  child.once("error", (error) => console.error(error.message));
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const values = line.split(",").map((field) => field.trim());
    if (values.length !== 6) return;
    const numeric = values.slice(0, 5).map((field) => field && Number.isFinite(Number(field)) ? Number(field) : null);
    const [utilizationPercent, powerWatts, vramMiB, graphicsMHz, memoryMHz] = numeric;
    samples.push({ at: performance.now(), utilizationPercent, powerWatts, vramMiB, graphicsMHz, memoryMHz, pstate: values[5] });
  });
  return { samples, stop: () => child.kill(), enabled: true, index };
}

async function drag(page, box) {
  const x = box.x + box.width * 0.45;
  const y = box.y + box.height * 0.45;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const start = performance.now();
  for (let move = 1; move <= orbitMoves; move++) {
    await delay(Math.max(0, start + move * durations.orbit / orbitMoves - performance.now()));
    await page.mouse.move(x + box.width * 0.15 * move / orbitMoves, y + box.height * 0.07 * move / orbitMoves);
  }
  await page.mouse.up();
  return performance.now() - start;
}

function percentile(values, quantile) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(quantile * sorted.length) - 1];
}

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[index] : (sorted[index - 1] + sorted[index]) / 2;
}

function framePhase(draws, start, end) {
  const frames = draws.filter(({ at }) => at >= start && at < end);
  const intervals = frames.slice(1).map(({ at }, index) => at - frames[index].at);
  return {
    draws: frames.length,
    drawsPerSecond: frames.length * 1000 / (end - start),
    p50IntervalMs: percentile(intervals, 0.5),
    p95IntervalMs: percentile(intervals, 0.95),
  };
}

function gpuPhase(monitor, start, end) {
  return monitor.samples.filter(({ at }) => at >= start.at && at < end.at).map(({ at, ...sample }) => ({
    offsetMs: at - start.at, ...sample,
  }));
}

async function measure(url, monitor) {
  const browser = await chromium.launch({
    headless: true, chromiumSandbox: true, executablePath: process.env.CHROMIUM_EXECUTABLE, args,
  });
  try {
    const root = await browser.newBrowserCDPSession();
    const info = await root.send("SystemInfo.getInfo");
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, locale: "es-CL" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(instrumentTerrain, geometryIndices);
    assert.ok((await page.goto(url)).ok());
    await page.getByRole("button", { name: "Terreno sintético", exact: true }).click();
    await page.waitForFunction(() => window.viewerRenderBench.draws.length > 0, undefined, { timeout: 15000 });
    const box = await page.locator("canvas").first().boundingBox();
    assert.ok(box);
    assert.ok(await page.getByText("680 × 536 · 2 m", { exact: true }).isVisible());
    const at = () => page.evaluate(() => performance.now());

    await delay(durations.warmup);
    const idleStart = await processSnapshot(root);
    const idlePageStart = await at();
    await delay(durations.idle);
    const idlePageEnd = await at();
    const idleEnd = await processSnapshot(root);
    const pss = await proportionalMemory(root);
    const orbitStart = await processSnapshot(root);
    const orbitPageStart = await at();
    const gestureMs = await drag(page, box);
    const orbitPageEnd = await at();
    const orbitEnd = await processSnapshot(root);
    await delay(durations.settle);
    const finalIdlePageStart = await at();
    const finalIdleStart = await processSnapshot(root);
    await delay(durations.finalIdle);
    const finalIdlePageEnd = await at();
    const finalIdleEnd = await processSnapshot(root);

    const { draws, moves, gpu } = await page.evaluate(() => window.viewerRenderBench);
    assert.deepEqual(errors, []);
    const expectedGpu = backend === "swiftshader" ? /swiftshader/iu.test(gpu)
      : gpu && !/unavailable|swiftshader|software|llvmpipe/iu.test(gpu);
    assert.ok(expectedGpu, `WebGL inesperado: ${gpu}`);
    assert.equal(moves.length, orbitMoves);
    const initialMatrix = draws.findLast(({ at }) => at < orbitPageStart)?.matrix;
    const finalMatrix = draws.at(-1)?.matrix;
    assert.equal(initialMatrix?.length, 16);
    assert.equal(finalMatrix?.length, 16);
    const firstChangedDraw = draws.find(({ at, matrix }) =>
      at >= moves[0] && at < orbitPageEnd &&
        matrix?.some((value, index) => Math.abs(value - initialMatrix[index]) > 1e-5));
    assert.ok(firstChangedDraw, "La cámara no cambió durante la órbita");
    assert.notDeepEqual(initialMatrix, finalMatrix);

    return {
      browser: browser.version(), renderer: gpu, devices: info.gpu.devices, canvas: { width: box.width, height: box.height },
      idle: {
        ...framePhase(draws, idlePageStart, idlePageEnd),
        cpu: cpuPhase(idleStart, idleEnd), pss, gpu: gpuPhase(monitor, idleStart, idleEnd),
      },
      orbit: {
        ...framePhase(draws, orbitPageStart, orbitPageEnd), moves: moves.length, gestureMs,
        firstChangedDrawMs: firstChangedDraw.at - moves[0], initialMatrix, finalMatrix,
        cpu: cpuPhase(orbitStart, orbitEnd), gpu: gpuPhase(monitor, orbitStart, orbitEnd),
      },
      settle: {
        ...framePhase(draws, orbitPageEnd, finalIdlePageStart),
        cpu: cpuPhase(orbitEnd, finalIdleStart), gpu: gpuPhase(monitor, orbitEnd, finalIdleStart),
      },
      finalIdle: {
        ...framePhase(draws, finalIdlePageStart, finalIdlePageEnd),
        cpu: cpuPhase(finalIdleStart, finalIdleEnd), gpu: gpuPhase(monitor, finalIdleStart, finalIdleEnd),
      },
    };
  } finally {
    await browser.close();
  }
}

const builds = { before: await identifyBuild(beforeDist), after: await identifyBuild(afterDist) };
for (const entry of ["wasm", "dem", "manifest"]) assert.equal(builds.before[entry], builds.after[entry]);
assert.notEqual(builds.before.entry, builds.after.entry, "Ambas compilaciones web son iguales");
const monitor = monitorGpu();
const servers = {};
const samples = [];
const startLoad = loadavg();
const startedAt = new Date().toISOString();
try {
  servers.before = await serve(beforeDist);
  servers.after = await serve(afterDist);
  for (let pair = 0; pair < pairs; pair++) {
    const order = pair % 2 ? ["after", "before"] : ["before", "after"];
    for (const variant of order) {
      console.error(`Par ${pair + 1}/${pairs}, ${variant}`);
      samples.push({ pair: pair + 1, variant, ...await measure(servers[variant].url, monitor) });
    }
  }
  assert.equal(new Set(samples.map(({ renderer }) => renderer)).size, 1);
  assert.equal(new Set(samples.map(({ canvas }) => JSON.stringify(canvas))).size, 1);
  const initialMatrix = samples[0].orbit.initialMatrix;
  const finalMatrix = samples[0].orbit.finalMatrix;
  const maxFinalMatrixDifference = Math.max(...samples.map(({ orbit }) =>
    Math.max(...orbit.finalMatrix.map((value, i) => Math.abs(value - finalMatrix[i])))));
  for (const sample of samples) {
    assert.deepEqual(sample.orbit.initialMatrix, initialMatrix);
    assert.ok(sample.orbit.draws > 0);
    if (monitor.enabled) assert.ok(sample.idle.gpu.length > 0, "No llegaron muestras NVIDIA de reposo");
  }
  // The inertia stops at a threshold in demand mode, so the final matrices can differ slightly.
  assert.ok(maxFinalMatrixDifference < 0.05, `La órbita terminó en una vista distinta: ${maxFinalMatrixDifference}`);
  const summary = Object.fromEntries(["before", "after"].map((variant) => {
    const rows = samples.filter((sample) => sample.variant === variant);
    const aggregate = (pick) => median(rows.map(pick));
    const gpuBoard = Object.fromEntries(["idle", "orbit", "settle", "finalIdle"].map((phase) => [
      phase, Object.fromEntries(["utilizationPercent", "powerWatts", "vramMiB", "graphicsMHz", "memoryMHz"].map((metric) => [
        metric, aggregate((row) => median(row[phase].gpu.map((point) => point[metric]))),
      ])),
    ]));
    return [variant, {
      idleDraws: aggregate((row) => row.idle.draws),
      idleCpuOneCorePercent: aggregate((row) => row.idle.cpu.oneCorePercent),
      idlePssMiB: aggregate((row) => row.idle.pss.totalMiB),
      orbitDraws: aggregate((row) => row.orbit.draws),
      orbitDrawsPerSecond: aggregate((row) => row.orbit.drawsPerSecond),
      orbitP95IntervalMs: aggregate((row) => row.orbit.p95IntervalMs),
      firstChangedDrawMs: aggregate((row) => row.orbit.firstChangedDrawMs),
      orbitCpuOneCorePercent: aggregate((row) => row.orbit.cpu.oneCorePercent),
      settleDraws: aggregate((row) => row.settle.draws),
      finalIdleDraws: aggregate((row) => row.finalIdle.draws),
      finalIdleCpuOneCorePercent: aggregate((row) => row.finalIdle.cpu.oneCorePercent),
      gpuBoard,
    }];
  }));
  console.log(JSON.stringify({
    startedAt, completedAt: new Date().toISOString(), backend, launchArgs: args,
    kernel: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, startLoad, endLoad: loadavg(),
    viewport, durations, geometryIndices, builds, maxFinalMatrixDifference,
    nvidiaBoardIndex: monitor.index ?? null, nvidiaSampleMs: monitor.enabled ? gpuSampleMs : null, summary, samples,
  }, null, 2));
} finally {
  monitor.stop();
  for (const { server } of Object.values(servers)) server.close();
}

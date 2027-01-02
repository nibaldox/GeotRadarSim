import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function stopTrace(session) {
  const completed = new Promise((resolve) => session.once("Tracing.tracingComplete", resolve));
  await session.send("Tracing.end");
  const { stream, dataLossOccurred } = await completed;
  assert.ok(stream && !dataLossOccurred, "Incomplete Chromium worker trace");
  const chunks = [];
  try {
    for (;;) {
      const chunk = await session.send("IO.read", { handle: stream });
      chunks.push(Buffer.from(chunk.data, chunk.base64Encoded ? "base64" : "utf8"));
      if (chunk.eof) return JSON.parse(Buffer.concat(chunks).toString("utf8")).traceEvents;
    }
  } finally {
    await session.send("IO.close", { handle: stream });
  }
}

function workerTasks(events) {
  const names = new Map(events.filter((event) => event.name === "thread_name")
    .map((event) => [`${event.pid}/${event.tid}`, event.args.name]));
  const workerThreads = new Map();
  for (const event of events) {
    const id = `${event.pid}/${event.tid}`;
    if (!/DedicatedWorker/u.test(names.get(id) ?? "") || event.ph !== "X" ||
        !["RunTask", "ThreadControllerImpl::RunTask", "FunctionCall", "RunMicrotasks"].includes(event.name) ||
        event.dur < 50_000) continue;
    const current = workerThreads.get(id);
    if (!current || event.dur > current.dur) workerThreads.set(id, event);
  }
  return [...workerThreads.values()].sort((a, b) => a.ts - b.ts);
}

function activeWallTime(tasks) {
  let activeWall = 0;
  let end = 0;
  for (const task of tasks) {
    const taskEnd = task.ts + task.dur;
    activeWall += Math.max(0, taskEnd - Math.max(end, task.ts));
    end = Math.max(end, taskEnd);
  }
  return activeWall;
}

async function collectMemory(session, samples) {
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const renderers = processInfo.filter((process) => process.type === "renderer");
  const rssByRenderer = await Promise.all(renderers.map(async ({ id }) => {
    const status = await readFile(`/proc/${id}/status`, "utf8").catch(() => "");
    const rssKiB = status.match(/^VmRSS:\s+(\d+) kB$/mu)?.[1];
    return [id, rssKiB ? Number(rssKiB) : undefined];
  }));
  samples.push(new Map(rssByRenderer));
}

export async function traceLOSWorkers(browser, run) {
  const session = await browser.newBrowserCDPSession();
  const memorySamples = [];
  let memoryRead;
  let memoryError;
  let timer;
  let events;
  try {
    await session.send("Tracing.start", {
      transferMode: "ReturnAsStream",
      traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "toplevel"] },
    });
    try {
      await collectMemory(session, memorySamples);
      timer = setInterval(() => {
        if (memoryRead) return;
        memoryRead = collectMemory(session, memorySamples)
          .catch((error) => { memoryError = error; })
          .finally(() => { memoryRead = undefined; });
      }, 200);
      await run();
    } finally {
      clearInterval(timer);
      await memoryRead;
      events = await stopTrace(session);
    }
    if (memoryError) throw memoryError;
    await collectMemory(session, memorySamples);
    const tasks = workerTasks(events);
    assert.ok(tasks.length, "Chromium trace had no long computation in a dedicated Worker");
    const baseTime = tasks[0].ts;
    const pids = [...new Set(tasks.map((task) => task.pid))];
    const sampledRss = memorySamples.map((sample) => pids.reduce((sum, pid) => sum + (sample.get(pid) ?? 0), 0));
    const activeWall = activeWallTime(tasks);
    const measuredCPU = tasks.every((task) => Number.isFinite(task.tdur));
    // CPU time exceeding the union of the tasks' wall-clock intervals requires simultaneous execution.
    const concurrentCpu = measuredCPU ? Math.max(0, tasks.reduce((total, task) => total + task.tdur, 0) - activeWall) : null;
    return {
      compute_threads: tasks.map((task) => ({
        renderer_pid: task.pid,
        thread_id: task.tid,
        trace_event: task.name,
        started_ms: (task.ts - baseTime) / 1000,
        wall_ms: task.dur / 1000,
        cpu_ms: Number.isFinite(task.tdur) ? task.tdur / 1000 : null,
      })),
      active_task_wall_ms: activeWall / 1000,
      overlapping_thread_cpu_ms_lower_bound: concurrentCpu === null ? null : concurrentCpu / 1000,
      concurrent_cpu_verified: concurrentCpu > 1000,
      renderer_rss_sample_interval_ms: 200,
      renderer_rss_kib_samples: sampledRss,
      renderer_rss_kib_peak: Math.max(...sampledRss) || null,
    };
  } finally {
    await session.detach();
  }
}

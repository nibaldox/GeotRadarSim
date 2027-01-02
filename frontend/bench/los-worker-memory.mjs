import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

// Read proportional set size for all renderers in a fresh Chromium instance.
// The benchmark page and its dedicated workers may share a renderer process.
export async function startChromiumMemory(browser, {
  interval_ms = 100,
  retained_delay_ms = 100,
} = {}) {
  const session = await browser.newBrowserCDPSession();
  const samples = [];
  const errors = [];
  let start;
  let timer;
  let pending;
  let polling = false;
  let baseline;
  let end;
  let retained;

  async function capture() {
    const started = performance.now();
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    const renderer_pids = processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id);
    if (renderer_pids.length === 0) throw new Error("Chromium reported no renderer processes");
    const totals = await Promise.all(renderer_pids.map(async (pid) => {
      const rollup = await readFile(`/proc/${pid}/smaps_rollup`, "utf8");
      const pss = rollup.match(/^Pss:\s+(\d+)\s+kB$/mu);
      if (!pss) throw new Error(`PSS unavailable for renderer ${pid}`);
      return Number(pss[1]);
    }));
    const sample = {
      time_ms: started - start,
      duration_ms: performance.now() - started,
      pss_mib: totals.reduce((sum, kib) => sum + kib, 0) / 1024,
      renderer_pids,
    };
    samples.push(sample);
    return sample;
  }

  function poll(wait = interval_ms) {
    timer = setTimeout(async () => {
      const started = performance.now();
      pending = capture().catch((error) => { errors.push(error.message); });
      await pending;
      if (polling) poll(Math.max(0, interval_ms - (performance.now() - started)));
    }, wait);
  }

  async function stopPolling() {
    polling = false;
    clearTimeout(timer);
    await pending;
  }

  return {
    async begin() {
      start = performance.now();
      baseline = await capture();
      polling = true;
      poll();
    },
    async finish() {
      const finishedAt = performance.now();
      await stopPolling();
      end = await capture();
      const wait = retained_delay_ms - (performance.now() - finishedAt);
      if (wait > 0) await delay(wait);
      retained = await capture();
    },
    results() {
      const evaluation = samples.filter((sample) => sample !== baseline && sample !== retained);
      return {
        interval_ms, retained_delay_ms, baseline, end, retained,
        peak_pss_mib: Math.max(...samples.filter((sample) => sample !== retained).map(({ pss_mib }) => pss_mib)),
        peak_evaluation_pss_mib: Math.max(...evaluation.map(({ pss_mib }) => pss_mib)),
        evaluation_samples: evaluation.filter((sample) => sample !== end).length,
        samples, errors,
      };
    },
    async close() {
      await stopPolling();
      await session.detach();
    },
  };
}

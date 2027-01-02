import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

/** Snapshots after the standard 1 s sample, first naturally and then after a V8 collection. */
export async function coldMemoryCheckpoints(browser, page) {
  const control = await browser.newBrowserCDPSession();
  const heap = await page.context().newCDPSession(page);
  async function capture() {
    const { targetInfos } = await control.send("Target.getTargets");
    assert.equal(targetInfos.filter(({ type }) => type === "worker").length, 0);
    const { processInfo } = await control.send("SystemInfo.getProcessInfo");
    const renderer_pids = processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id);
    assert.ok(renderer_pids.length > 0);
    const pss_kib = await Promise.all(renderer_pids.map(async (pid) => {
      const rollup = await readFile(`/proc/${pid}/smaps_rollup`, "utf8");
      const match = rollup.match(/^Pss:\s+(\d+)\s+kB$/mu);
      assert.ok(match, `PSS unavailable for renderer ${pid}`);
      return Number(match[1]);
    }));
    return {
      renderer_pss: { pss_mib: pss_kib.reduce((sum, kib) => sum + kib, 0) / 1024, renderer_pids },
      heap: await heap.send("Runtime.getHeapUsage"),
    };
  }
  try {
    await delay(5000);
    const after_6s = await capture();
    await heap.send("HeapProfiler.collectGarbage");
    await delay(1000);
    return { after_6s, after_major_gc: await capture() };
  } finally {
    await Promise.all([control.detach(), heap.detach()]);
  }
}

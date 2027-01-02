/// <reference lib="webworker" />

import { loadRadarWasm } from "../wasm/loader";
import {
  createOptimizerScorer, isLosDeadlineError, OptimizerTimeout, type OptimizerBatch, type OptimizerReply,
} from "./optimizerScoring";

self.onmessage = async ({ data }: MessageEvent<OptimizerBatch>) => {
  try {
    const engine = createOptimizerScorer(await loadRadarWasm(), data.terrain);
    try {
      for (const { index, radar } of data.tasks) {
        const score = engine.score(radar);
        const transfer = [score.mask.buffer, score.visible.buffer, score.nodata.buffer];
        if (score.projection) transfer.push(score.projection.buffer);
        self.postMessage({ index, score } satisfies OptimizerReply, transfer);
      }
    } finally {
      engine.dispose();
    }
  } catch (error) {
    const deadline = isLosDeadlineError(error) || error instanceof OptimizerTimeout;
    self.postMessage({ error: deadline ? "deadline" : "failed" } satisfies OptimizerReply);
  }
};

import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { percentile95 } from "./search.mjs";

async function boot(size) {
  const start = performance.now();
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    workerData: { size },
  });
  await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  return { worker, startupMs: performance.now() - start };
}
function request(worker, mode, requestId) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const fail = (error) => {
      worker.off("message", done);
      reject(error);
    };
    const done = (reply) => {
      worker.off("error", fail);
      resolve({ ...reply, roundTripMs: performance.now() - start });
    };
    worker.once("error", fail);
    worker.once("message", done);
    worker.postMessage({ mode, requestId });
  });
}
export async function benchmark(size = 32768, samples = 40) {
  const workers = [];
  try {
    const initialStart = performance.now();
    let initialResponseMs = Number.POSITIVE_INFINITY;
    workers.push(await boot(size));
    workers.push(await boot(size));
    const beforeRss = process.memoryUsage().rss;
    let peakRss = beforeRss;
    const rows = [];
    for (let i = 0; i <= samples; i++) {
      const pair = await Promise.all(
        workers.map(async ({ worker }, n) => {
          const reply = await request(
            worker,
            n === 0 ? "infer" : "calculate",
            i,
          );
          if (i === 0 && n === 0)
            initialResponseMs = performance.now() - initialStart;
          return reply;
        }),
      );
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
      rows.push(pair);
    }
    const summarize = (n) => ({
      cold: rows[0][n],
      warmP95Ms: percentile95(rows.slice(1).map((r) => r[n].roundTripMs)),
      computeP95Ms: percentile95(rows.slice(1).map((r) => r[n].computeMs)),
      cpuP95Micros: percentile95(
        rows.slice(1).map((r) => r[n].cpuMicros.user + r[n].cpuMicros.system),
      ),
      peakHeapBytes: Math.max(...rows.map((r) => r[n].heapUsed)),
    });
    const inference = summarize(0);
    inference.cold.result = {
      ...inference.cold.result,
      survivors: inference.cold.result.survivors.length,
    };
    return {
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu: cpus()[0].model,
        logicalCpus: cpus().length,
      },
      workload: { size, samples, synthetic: true, concurrentWorkers: 2 },
      startupMs: workers.map((w) => w.startupMs),
      initialResponseMs,
      inference,
      calculation: summarize(1),
      memory: {
        beforeRss,
        peakRss,
        note: "process-wide RSS includes both workers; sampled after replies",
      },
      targets: {
        initial500ms: initialResponseMs <= 500,
        detail2000ms: inference.warmP95Ms <= 2000,
        otherModes:
          "not evaluated: checksum is not damage calculation or cache",
      },
    };
  } finally {
    await Promise.all(workers.map(({ worker }) => worker.terminate()));
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await benchmark(), null, 2));

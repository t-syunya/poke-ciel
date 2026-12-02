import { parentPort, workerData } from "node:worker_threads";
import { fixture, search } from "./search.mjs";

const candidates = fixture(workerData.size);
parentPort.postMessage({ ready: true });
parentPort.on("message", ({ requestId, mode }) => {
  const start = performance.now();
  const cpu = process.threadCpuUsage();
  let result;
  if (mode === "infer")
    result = search(candidates, { damage: 73, verified: true });
  else {
    let checksum = 0;
    for (const c of candidates) for (const roll of c.rolls) checksum += roll;
    result = { checksum };
  }
  parentPort.postMessage({
    requestId,
    result,
    computeMs: performance.now() - start,
    cpuMicros: process.threadCpuUsage(cpu),
    heapUsed: process.memoryUsage().heapUsed,
  });
});

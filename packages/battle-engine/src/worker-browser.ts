/// <reference path="./worker-assets.d.ts" />
import { versionsSchema, type WorkerResponse } from "../../domain/src/index";
import type { DamageOptions } from "./calculation";
import type { DamageMaster } from "./damage";
import { createWorkerBatch } from "./worker-batch";
import CalculationWorker from "./worker-entry?worker";
import CalculationWorkerV1 from "./worker-entry-v1?worker";
import { connectCalculationWorker } from "./worker-transport";

/** Internal browser launcher. A dedicated Worker receives a pinned snapshot;
 * no network data or executable engine URLs are accepted from callers.
 */
export function startCalculationWorker(
  master: DamageMaster,
  inputVersions: unknown,
  receive: (response: WorkerResponse) => void,
  failed: (code: "WORKER_CRASHED" | "POST_FAILED") => void,
  create?: () => Worker,
  options: DamageOptions & { summarizeKO?: boolean } = {},
) {
  const versions = versionsSchema.parse(inputVersions);
  if (
    master.dataVersion !== versions.dataVersion ||
    !master.rulesets.some((rule) => rule.id === versions.rulesetId)
  )
    throw new RangeError("Pinned master mismatch");
  const distribution = options.distribution;
  if (
    distribution !== undefined &&
    distribution !== "conditional" &&
    distribution !== "unconditional"
  )
    throw new RangeError("Unknown damage distribution mode");
  // A stable, content-hashed script URL lets the browser reuse its script cache
  // across cold Workers. Inline Workers create a different Blob URL each time.
  // Each host still owns a fresh Worker and an isolated master snapshot.
  const worker = create
    ? create()
    : versions.engineVersion === "m02-v1"
      ? new CalculationWorkerV1()
      : new CalculationWorker();
  // Ordered Worker messages guarantee bootstrap runs before calculations.
  try {
    worker.postMessage({
      kind: "initialize-calculation",
      master,
      versions,
      distribution,
      ...(options.summarizeKO ? { summarizeKO: true } : {}),
    });
  } catch (error) {
    worker.terminate();
    throw error;
  }
  let closed = false;
  const bootstrap = (event: MessageEvent) => {
    if (event.data?.kind === "calculation-ready") {
      try {
        const actual = versionsSchema.parse(event.data.versions);
        if (
          actual.engineVersion !== versions.engineVersion ||
          actual.dataVersion !== versions.dataVersion ||
          actual.rulesetId !== versions.rulesetId
        )
          throw new RangeError("Worker version mismatch");
        worker.removeEventListener("message", bootstrap);
      } catch {
        dispose();
        failed("WORKER_CRASHED");
      }
    }
    if (event.data?.kind === "calculation-initialization-failed") {
      dispose();
      failed("WORKER_CRASHED");
    }
  };
  const client = connectCalculationWorker(worker, receive, (code) => {
    worker.removeEventListener("message", bootstrap);
    closed = true;
    failed(code);
  });
  const dispose = () => {
    if (closed) return;
    closed = true;
    worker.removeEventListener("message", bootstrap);
    client.dispose();
  };
  worker.addEventListener("message", bootstrap);
  return { submit: client.submit, cancel: client.cancel, dispose };
}

/** Internal matchup host; cancellation uses the active domain request identity. */
export function startMatchupWorker(
  master: DamageMaster,
  versions: unknown,
  progress: (completed: number, total: number) => void,
  create?: () => Worker,
  options: DamageOptions & { summarizeKO?: boolean } = {},
) {
  const batch = createWorkerBatch(
    (request) =>
      request.kind === "cancel" ? client.cancel() : client.submit(request),
    progress,
  );
  const client = startCalculationWorker(
    master,
    versions,
    batch.message,
    batch.crash,
    create,
    options,
  );
  let disposed = false;
  return {
    run(inputs: readonly unknown[]) {
      if (disposed) throw new Error("Worker disposed");
      return batch.run(inputs);
    },
    cancel: batch.cancel,
    dispose() {
      disposed = true;
      batch.crash();
      client.dispose();
    },
  };
}

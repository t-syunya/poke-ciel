import {
  type CalculationResult,
  type Context,
  type WorkerRequest,
  type WorkerResponse,
  workerRequestSchema,
} from "../../domain/src/index";
import { parseCalculationResponse } from "./worker-ko";

/** Internal transport adapter; calculation and inference never share a handler.
 * The host supplies a calculator bound to a verified, pinned master/engine.
 */
export function createCalculationHandler(
  calculate: (
    context: Context,
    signal: AbortSignal,
  ) => CalculationResult | Promise<CalculationResult>,
  post: (response: WorkerResponse) => void,
  schedule: (task: () => void) => void = (task) => {
    // Preserve a message-task cancellation boundary without timer clamping.
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      task();
    };
    channel.port2.postMessage(null);
  },
) {
  const pending = new Map<
    string,
    { request: WorkerRequest; controller: AbortController }
  >();
  const send = (request: WorkerRequest, body: object) =>
    post(
      parseCalculationResponse({
        protocolVersion: request.protocolVersion,
        requestId: request.requestId,
        revision: request.revision,
        versions: request.versions,
        ...body,
      }),
    );
  return (input: unknown): boolean => {
    let request: WorkerRequest;
    try {
      request = workerRequestSchema.parse(input);
    } catch {
      // An invalid header cannot safely be echoed to the client.
      return false;
    }
    if (request.kind === "cancel") {
      const targetJob = pending.get(request.payload.targetRequestId);
      const target = targetJob?.request;
      if (
        target &&
        target.revision === request.revision &&
        Object.keys(target.versions).every(
          (key) =>
            target.versions[key as keyof typeof target.versions] ===
            request.versions[key as keyof typeof request.versions],
        )
      ) {
        pending.delete(target.requestId);
        targetJob?.controller.abort();
        send(target, {
          kind: "cancelled",
          payload: { targetRequestId: target.requestId },
        });
      }
      return true;
    }
    if (request.kind !== "calculate") {
      send(request, {
        kind: "error",
        payload: { code: "CALCULATION_ONLY", retryable: false },
      });
      return true;
    }
    // Request IDs identify immutable jobs. Never replace an active job.
    if (pending.has(request.requestId)) return false;
    if (pending.size >= 144) {
      send(request, {
        kind: "error",
        payload: { code: "QUEUE_FULL", retryable: true },
      });
      return true;
    }
    const job = request;
    const entry = { request: job, controller: new AbortController() };
    pending.set(job.requestId, entry);
    try {
      send(job, {
        kind: "progress",
        payload: { explored: 0, unexplored: 1, cutoffReason: null },
      });
      schedule(() => {
        if (pending.get(job.requestId) !== entry) return;
        const finish = (payload?: CalculationResult) => {
          // Ignore late settlement after cancellation, including ID reuse.
          if (pending.get(job.requestId) !== entry) return;
          try {
            if (payload === undefined) throw new Error("Calculation failed");
            send(job, { kind: "result", payload });
          } catch {
            send(job, {
              kind: "error",
              payload: { code: "CALCULATION_FAILED", retryable: false },
            });
          } finally {
            pending.delete(job.requestId);
          }
        };
        try {
          const payload = calculate(job.payload, entry.controller.signal);
          if (payload instanceof Promise) {
            void payload.then(
              (result) => finish(result),
              () => finish(),
            );
          } else {
            finish(payload);
          }
        } catch {
          finish();
        }
      });
    } catch {
      pending.delete(job.requestId);
      send(job, {
        kind: "error",
        payload: { code: "SCHEDULING_FAILED", retryable: true },
      });
    }
    return true;
  };
}

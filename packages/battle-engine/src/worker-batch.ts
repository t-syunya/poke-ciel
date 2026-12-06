import {
  type CalculationResult,
  workerRequestSchema,
} from "../../domain/src/index";
import {
  acceptsCalculationResponse,
  parseCalculationResponse,
} from "./worker-ko";

/** Internal serial batch over the unchanged domain protocol. One outstanding
 * request at a time leaves a message-task boundary between every matchup.
 */
export function createWorkerBatch(
  post: (request: ReturnType<typeof workerRequestSchema.parse>) => boolean,
  progress: (completed: number, total: number) => void,
) {
  let active:
    | {
        requests: ReturnType<typeof workerRequestSchema.parse>[];
        results: CalculationResult[];
        cancelling: boolean;
        inFlight: boolean;
        resolve: (result: {
          status: "completed" | "cancelled" | "failed";
          results: CalculationResult[];
          total: number;
        }) => void;
      }
    | undefined;
  const finish = (status: "completed" | "cancelled" | "failed") => {
    const job = active;
    if (!job) return;
    active = undefined;
    job.resolve({ status, results: job.results, total: job.requests.length });
  };
  const send = () => {
    const job = active;
    const request = job?.requests[job.results.length];
    if (!request) {
      finish("completed");
      return;
    }
    if (!job) return;
    job.inFlight = true;
    try {
      if (!post(request)) finish("failed");
    } catch {
      finish("failed");
    }
  };
  return {
    run(inputs: readonly unknown[]) {
      if (active) throw new Error("Batch already running");
      if (!Array.isArray(inputs) || inputs.length > 144)
        throw new RangeError("At most 144 matchup requests");
      const requests = Array.from(inputs, (input) =>
        workerRequestSchema.parse(input),
      );
      if (
        requests.some((r) => r.kind !== "calculate") ||
        new Set(requests.map((r) => r.requestId)).size !== requests.length
      )
        throw new RangeError("Distinct calculation request IDs required");
      return new Promise<{
        status: "completed" | "cancelled" | "failed";
        results: CalculationResult[];
        total: number;
      }>((resolve) => {
        active = {
          requests,
          results: [],
          cancelling: false,
          inFlight: false,
          resolve,
        };
        try {
          progress(0, requests.length);
          send();
        } catch {
          finish("failed");
        }
      });
    },
    message(input: unknown) {
      const job = active;
      const request = job?.requests[job.results.length];
      if (!job || !request) return false;
      try {
        const response = parseCalculationResponse(input);
        if (!acceptsCalculationResponse(request, response)) return false;
        if (response.kind === "progress") return true;
        job.inFlight = false;
        if (job.cancelling || response.kind === "cancelled")
          finish("cancelled");
        else if (response.kind === "error") finish("failed");
        else {
          let result: CalculationResult;
          try {
            if (!("status" in response.payload))
              throw new TypeError("Calculation result required");
            result = response.payload;
          } catch {
            finish("failed");
            return true;
          }
          job.results.push(result);
          try {
            progress(job.results.length, job.requests.length);
          } catch {
            finish("failed");
            return true;
          }
          send();
        }
        return true;
      } catch {
        return false;
      }
    },
    cancel() {
      const job = active;
      const request = job?.requests[job.results.length];
      if (!job || !request || job.cancelling) return false;
      job.cancelling = true;
      if (!job.inFlight) {
        finish("cancelled");
        return true;
      }
      try {
        if (
          !post(
            workerRequestSchema.parse({
              ...request,
              kind: "cancel",
              payload: { targetRequestId: request.requestId },
            }),
          )
        )
          finish("failed");
      } catch {
        finish("failed");
      }
      return true;
    },
    crash() {
      finish("failed");
    },
  };
}

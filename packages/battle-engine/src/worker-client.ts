import {
  type WorkerRequest,
  type WorkerResponse,
  workerRequestSchema,
} from "../../domain/src/index";
import {
  acceptsCalculationResponse,
  parseCalculationResponse,
} from "./worker-ko";

/** Internal host adapter. The UI owns Worker construction and replacement. */
export function createCalculationClient(
  post: (request: WorkerRequest) => void,
  receive: (response: WorkerResponse) => void,
  failed: (code: "WORKER_CRASHED" | "POST_FAILED") => void,
) {
  let current: WorkerRequest | undefined;
  let closed = false;
  const cancel = () => {
    if (closed || !current) return false;
    try {
      post(
        workerRequestSchema.parse({
          ...current,
          kind: "cancel",
          payload: { targetRequestId: current.requestId },
        }),
      );
      return true;
    } catch {
      current = undefined;
      failed("POST_FAILED");
      return false;
    }
  };
  return {
    cancel,
    submit(input: unknown) {
      if (closed) return false;
      const request = workerRequestSchema.parse(input);
      if (request.kind !== "calculate") return false;
      current = request;
      try {
        post(request);
      } catch {
        current = undefined;
        failed("POST_FAILED");
        return false;
      }
      return true;
    },
    message(input: unknown) {
      if (closed || !current) return false;
      let response: WorkerResponse;
      try {
        response = parseCalculationResponse(input);
        if (!acceptsCalculationResponse(current, response)) return false;
      } catch {
        return false;
      }
      if (response.kind !== "progress") current = undefined;
      receive(response);
      return true;
    },
    crash() {
      if (closed) return;
      closed = true;
      const pending = current !== undefined;
      current = undefined;
      if (pending) failed("WORKER_CRASHED");
    },
    dispose() {
      closed = true;
      current = undefined;
    },
  };
}

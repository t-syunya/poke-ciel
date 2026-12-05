import type { WorkerResponse } from "../../domain/src/index";
import { createCalculationClient } from "./worker-client";

/** Internal browser transport; the caller supplies a dedicated calculation Worker. */
export function connectCalculationWorker(
  worker: Pick<
    Worker,
    "postMessage" | "addEventListener" | "removeEventListener" | "terminate"
  >,
  receive: (response: WorkerResponse) => void,
  failed: (code: "WORKER_CRASHED" | "POST_FAILED") => void,
) {
  const client = createCalculationClient(
    (request) => worker.postMessage(request),
    receive,
    (code) => terminate(code),
  );
  let disposed = false;
  const message = (event: MessageEvent) => client.message(event.data);
  const detach = () => {
    worker.removeEventListener("message", message);
    worker.removeEventListener("error", crash);
    worker.removeEventListener("messageerror", crash);
    worker.terminate();
  };
  const terminate = (code: "WORKER_CRASHED" | "POST_FAILED") => {
    if (disposed) return;
    disposed = true;
    detach();
    client.dispose();
    // Idle crashes also invalidate the browser host. A failed send must release
    // the Worker just like an error event, before notifying user callbacks.
    failed(code);
  };
  const crash = () => terminate("WORKER_CRASHED");
  worker.addEventListener("message", message);
  worker.addEventListener("error", crash);
  worker.addEventListener("messageerror", crash);
  return {
    submit: client.submit,
    cancel: client.cancel,
    dispose() {
      if (disposed) return;
      disposed = true;
      client.dispose();
      detach();
    },
  };
}

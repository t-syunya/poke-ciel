/// <reference path="../../battle-engine/src/worker-assets.d.ts" />

import { createInferenceHost } from "./host.ts";
import InferenceWorker from "./worker-entry?worker";

/** Vite bundles a separate script from the calculation Worker. */
export function startInferenceWorker(
  snapshot: Parameters<typeof createInferenceHost>[0],
  receive: Parameters<typeof createInferenceHost>[2],
  failed: Parameters<typeof createInferenceHost>[3],
) {
  return createInferenceHost(
    snapshot,
    () => new InferenceWorker(),
    receive,
    failed,
  );
}

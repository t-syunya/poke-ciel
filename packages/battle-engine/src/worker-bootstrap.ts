import { versionsSchema } from "../../domain/src/index";
import type { DamageMaster } from "./damage";
import type { workerEngineFactory } from "./worker-engine";
import { withWorkerKO } from "./worker-ko";
import { createCalculationHandler } from "./worker-runtime";

/** Private bootstrap channel. The host must supply an M01-validated master.
 * Bootstrap is accepted once; calculation messages retain the domain protocol.
 */
export function installCalculationWorker(
  scope: {
    addEventListener(
      type: "message",
      listener: (event: MessageEvent) => void,
    ): void;
    postMessage(message: unknown): void;
    close(): void;
  },
  engineFactories: ReadonlyMap<string, ReturnType<typeof workerEngineFactory>>,
) {
  let handle: ReturnType<typeof createCalculationHandler> | undefined;
  let initialized = false;
  let closed = false;
  scope.addEventListener("message", (event) => {
    if (closed) return;
    if (initialized) {
      handle?.(event.data);
      return;
    }
    initialized = true;
    try {
      const data = event.data;
      if (!data || data.kind !== "initialize-calculation")
        throw new TypeError("Initialization required");
      const versions = versionsSchema.parse(data.versions);
      const create = engineFactories.get(versions.engineVersion);
      if (!create) throw new RangeError("Exact engine version unavailable");
      const engine = create(data.master as DamageMaster, versions);
      const distribution = data.distribution;
      if (
        distribution !== undefined &&
        distribution !== "conditional" &&
        distribution !== "unconditional"
      )
        throw new RangeError("Unknown damage distribution mode");
      if (
        versions.engineVersion === "m02-v1" &&
        distribution === "unconditional"
      )
        throw new RangeError("Damage distribution mode unavailable for engine");
      handle = createCalculationHandler(
        (context) => {
          const result = engine.calculateDamage(context, { distribution });
          return data.summarizeKO === true
            ? withWorkerKO(data.master as DamageMaster, context, result)
            : result;
        },
        (response) => scope.postMessage(response),
      );
      scope.postMessage({
        kind: "calculation-ready",
        versions: engine.versions,
      });
    } catch {
      // A failed ready notification is terminal too. Never retain a calculator
      // after failed initialization, even if reporting that failure also throws.
      closed = true;
      handle = undefined;
      try {
        scope.postMessage({ kind: "calculation-initialization-failed" });
      } finally {
        scope.close();
      }
    }
  });
}

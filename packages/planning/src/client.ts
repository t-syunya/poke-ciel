import type { DamageMaster } from "../../battle-engine/src/damage.ts";
import type { PlanningInput, PlanningReport } from "./index.ts";

export type PlanningMessage =
  | { requestId: string; kind: "progress"; completed: number; total: number }
  | { requestId: string; kind: "result"; report: PlanningReport }
  | { requestId: string; kind: "failed" };
export type PlanningPort = {
  postMessage: (value: unknown) => void;
  terminate: () => void;
  onmessage: ((event: { data: PlanningMessage }) => void) | null;
  onerror: (() => void) | null;
};

/** Replacement and cancellation invalidate even callbacks already queued. */
export function createPlanningRunner(
  create: () => PlanningPort,
  publish: (message: PlanningMessage | null) => void,
) {
  let generation = 0;
  let worker: PlanningPort | undefined;
  const cancel = () => {
    generation++;
    worker?.terminate();
    worker = undefined;
  };
  return {
    cancel,
    run(master: DamageMaster, input: PlanningInput) {
      cancel();
      publish(null);
      const token = generation;
      const requestId = crypto.randomUUID();
      try {
        const host = create();
        worker = host;
        host.onmessage = ({ data }) => {
          if (generation !== token || data.requestId !== requestId) return;
          if (data.kind !== "progress") cancel();
          publish(data);
        };
        host.onerror = () => {
          if (generation !== token) return;
          cancel();
          publish({ requestId, kind: "failed" });
        };
        host.postMessage({
          requestId,
          master: structuredClone(master),
          input: structuredClone(input),
        });
      } catch {
        if (generation !== token) return;
        cancel();
        publish({ requestId, kind: "failed" });
      }
    },
  };
}

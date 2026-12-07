import type { DamageMaster } from "../../battle-engine/src/damage";
import {
  inferenceVersionsSchema,
  type WorkerRequest,
  type WorkerResponse,
  workerRequestSchema,
  workerResponseSchema,
} from "../../domain/src/index.ts";
import type { CandidateGenerationSpec } from "./candidates.ts";
import type { Candidate } from "./search.ts";

type Port = Pick<
  Worker,
  "postMessage" | "addEventListener" | "removeEventListener" | "terminate"
>;
type InferRequest = Extract<WorkerRequest, { kind: "infer" }>;
type Failure = "WORKER_CRASHED" | "POST_FAILED" | "EXPIRED";

/** A host owns one pinned inference Worker. Call dispose on battle/account or
 * environment-reference changes; cancellation alone does not release its data.
 * No observations or results are cached by this transport.
 */
export function createInferenceHost(
  snapshot: {
    master: DamageMaster;
    versions: unknown;
    pool: readonly Candidate[];
    poolComplete?: boolean;
    generation?: CandidateGenerationSpec;
    meta?: unknown;
    expiresAt: number;
  },
  create: () => Port,
  receive: (response: WorkerResponse) => void,
  failed: (code: Failure) => void,
  clock: {
    now: () => number;
    schedule: (callback: () => void, delay: number) => () => void;
  } = {
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  },
) {
  const versions = inferenceVersionsSchema.parse(snapshot.versions);
  const expiresAt = snapshot.expiresAt;
  if (
    versions.engineVersion !== "m02-v2" ||
    versions.inferenceVersion !== "m07-v1" ||
    snapshot.master.dataVersion !== versions.dataVersion ||
    !snapshot.master.rulesets.some((r) => r.id === versions.rulesetId) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= clock.now()
  )
    throw new RangeError("Invalid pinned inference snapshot");
  const sameVersions = (input: object) =>
    Object.entries(versions).every(
      ([key, value]) => (input as Record<string, unknown>)[key] === value,
    );
  const worker = create();
  let closed = false;
  let ready = false;
  let active: InferRequest | null = null;
  let latestRevision = -1;
  // Once submitted, an observation's deadline also bounds this Worker's
  // lifetime. Replacing/cancelling a request must not extend retained data.
  let retainedUntil = expiresAt;
  const submittedIds = new Set<string>();
  let cancelTimer = () => {};
  const dispose = () => {
    if (closed) return;
    closed = true;
    active = null;
    submittedIds.clear();
    cancelTimer();
    worker.removeEventListener("message", message);
    worker.removeEventListener("error", crash);
    worker.removeEventListener("messageerror", crash);
    worker.terminate();
  };
  const fail = (code: Failure) => {
    if (closed) return;
    dispose();
    failed(code);
  };
  const live = () => {
    if (!closed && clock.now() >= retainedUntil) fail("EXPIRED");
    return !closed;
  };
  const send = (request: object) => {
    try {
      worker.postMessage(request);
      return true;
    } catch {
      fail("POST_FAILED");
      return false;
    }
  };
  const message = (event: MessageEvent) => {
    if (!live()) return;
    if (event.data?.kind === "inference-initialization-failed") {
      fail("WORKER_CRASHED");
      return;
    }
    if (event.data?.kind === "inference-ready") {
      try {
        if (!sameVersions(inferenceVersionsSchema.parse(event.data.versions)))
          throw new TypeError("Worker version mismatch");
        if (!ready) {
          ready = true;
          if (active) send(active);
        }
      } catch {
        fail("WORKER_CRASHED");
      }
      return;
    }
    if (!ready || !active) return;
    let response: WorkerResponse;
    try {
      response = workerResponseSchema.parse(event.data);
    } catch {
      return;
    }
    if (
      response.requestId !== active.requestId ||
      response.revision !== active.revision ||
      !sameVersions(response.versions)
    )
      return;
    if (response.kind === "result") {
      if (!("targetPokemonId" in response.payload)) return;
      const result = response.payload;
      const limit = retainedUntil;
      if (
        result.targetPokemonId !== active.payload.targetPokemonId ||
        result.revision !== active.revision ||
        Date.parse(result.expiresAt) <= clock.now() ||
        Date.parse(result.expiresAt) > limit ||
        Date.parse(result.calculatedAt) > clock.now() ||
        result.candidates.some(
          (c) => c.build.speciesId !== active?.payload.speciesId,
        )
      )
        return;
    }
    if (response.kind === "cancelled") return;
    if (response.kind !== "progress") active = null;
    receive(response);
  };
  const crash = () => fail("WORKER_CRASHED");
  const scheduleExpiry = () => {
    if (!live()) return;
    // Browser timers clamp larger delays to 1ms. Long-lived active battles
    // therefore need another bounded timer instead of an overflowing delay.
    cancelTimer = clock.schedule(
      scheduleExpiry,
      Math.min(retainedUntil - clock.now(), 2 ** 31 - 1),
    );
  };
  worker.addEventListener("message", message);
  worker.addEventListener("error", crash);
  worker.addEventListener("messageerror", crash);
  if (
    send({
      kind: "initialize-inference",
      master: snapshot.master,
      versions,
      pool: snapshot.pool,
      generation: snapshot.generation,
      meta: snapshot.meta,
      poolComplete: snapshot.poolComplete ?? true,
      expiresAt,
    })
  )
    scheduleExpiry();
  return {
    submit(input: unknown) {
      if (!live()) return false;
      let request: WorkerRequest;
      try {
        request = workerRequestSchema.parse(input);
      } catch {
        return false;
      }
      if (
        request.kind !== "infer" ||
        request.revision < latestRevision ||
        submittedIds.has(request.requestId) ||
        !sameVersions(request.versions)
      )
        return false;
      // Do not transmit expired rows, including disabled ones: transport and
      // storage retention apply to the data itself, not its inference weight.
      if (
        request.payload.observations.some(
          (o) => Date.parse(o.expiresAt) <= clock.now(),
        )
      )
        return false;
      retainedUntil = request.payload.observations.reduce(
        (limit, o) => Math.min(limit, Date.parse(o.expiresAt)),
        retainedUntil,
      );
      cancelTimer();
      scheduleExpiry();
      latestRevision = request.revision;
      submittedIds.add(request.requestId);
      active = request;
      return !ready || send(request);
    },
    cancel() {
      if (!live() || !active) return false;
      const request = active;
      active = null;
      return (
        !ready ||
        send({
          ...request,
          kind: "cancel",
          payload: { targetRequestId: request.requestId },
        })
      );
    },
    dispose,
  };
}

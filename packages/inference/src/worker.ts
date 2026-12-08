import {
  type WorkerResponse,
  workerRequestSchema,
  workerResponseSchema,
} from "../../domain/src/index.ts";
import { infer } from "./search.ts";

/** A dedicated inference transport. One active revision; a new request aborts
 * the old job. It never shares the calculation Worker's message handler.
 */
export function createInferenceHandler(
  pool:
    | Parameters<typeof infer>[1]
    | ((controls: {
        signal: AbortSignal;
        assertLive: () => void;
        progress: (visited: number, candidates: number) => void;
      }) => Promise<{
        pool: Parameters<typeof infer>[1];
        complete: boolean;
        scope?: NonNullable<
          Extract<WorkerResponse, { kind: "progress" }>["payload"]["generation"]
        >;
      }>),
  calculate: Parameters<typeof infer>[2],
  options: (
    request: Extract<
      ReturnType<typeof workerRequestSchema.parse>,
      { kind: "infer" }
    >,
  ) => Parameters<typeof infer>[3],
  post: (response: WorkerResponse) => void,
) {
  let active: {
    id: string;
    revision: number;
    versions: object;
    controller: AbortController;
  } | null = null;
  let latestRevision = -1;
  const submittedIds = new Set<string>();
  return (input: unknown) => {
    let request: ReturnType<typeof workerRequestSchema.parse>;
    try {
      request = workerRequestSchema.parse(input);
    } catch {
      return false;
    }
    const send = (body: object) =>
      post(
        workerResponseSchema.parse({
          protocolVersion: 1,
          requestId: request.requestId,
          revision: request.revision,
          versions: request.versions,
          ...body,
        }),
      );
    if (request.kind === "cancel") {
      if (
        active?.id === request.payload.targetRequestId &&
        active.revision === request.revision &&
        JSON.stringify(active.versions) === JSON.stringify(request.versions)
      ) {
        active.controller.abort();
        active = null;
        send({ kind: "cancelled", payload: request.payload });
      }
      return true;
    }
    if (request.kind !== "infer") return false;
    if (
      request.revision < latestRevision ||
      submittedIds.has(request.requestId)
    )
      return false;
    submittedIds.add(request.requestId);
    latestRevision = request.revision;
    active?.controller.abort();
    const job = {
      id: request.requestId,
      revision: request.revision,
      versions: request.versions,
      controller: new AbortController(),
    };
    active = job;
    const run = async () => {
      try {
        const initial = options(request);
        const deadline = request.payload.observations
          .filter((o) => o.enabled && Date.parse(o.expiresAt) > initial.now)
          .reduce(
            (expiry, o) => Math.min(expiry, Date.parse(o.expiresAt)),
            initial.expiresAt,
          );
        const assertLive = () => {
          const live = options(request);
          if (live.now >= Math.min(deadline, live.expiresAt))
            throw new RangeError("Inference expired while searching");
        };
        assertLive();
        const generated =
          typeof pool === "function"
            ? await pool({
                signal: job.controller.signal,
                assertLive,
                progress(visited) {
                  assertLive();
                  if (active === job)
                    send({
                      kind: "progress",
                      payload: {
                        explored: visited,
                        unexplored: 0,
                        cutoffReason: "candidate-generation",
                      },
                    });
                },
              })
            : {
                pool,
                complete: initial.poolComplete !== false,
                scope: undefined,
              };
        if (active !== job || job.controller.signal.aborted) return;
        assertLive();
        if (generated.scope)
          send({
            kind: "progress",
            payload: {
              explored: generated.scope.visited,
              unexplored: 0,
              cutoffReason: "candidate-generation",
              generation: generated.scope,
            },
          });
        const report = await infer(request, generated.pool, calculate, {
          ...initial,
          poolComplete: generated.complete && initial.poolComplete !== false,
          signal: job.controller.signal,
          progress(explored, unexplored) {
            assertLive();
            if (active === job)
              send({
                kind: "progress",
                payload: { explored, unexplored, cutoffReason: null },
              });
          },
        });
        if (active !== job) return;
        assertLive();
        if (generated.scope) report.result.search.generation = generated.scope;
        send({ kind: "result", payload: report.result });
      } catch {
        if (active !== job) return;
        send({
          kind: "error",
          payload: { code: "INFERENCE_FAILED", retryable: false },
        });
      } finally {
        if (active === job) active = null;
      }
    };
    void run();
    return true;
  };
}

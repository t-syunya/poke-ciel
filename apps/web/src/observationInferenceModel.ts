import {
  ABANDONMENT_MS,
  assertTemporaryEnvelopeLive,
  RETENTION_MS,
  type RevealedInfo,
  revealedInfoSchema,
  type TemporaryEnvelope,
  type WorkerResponse,
} from "../../../packages/domain/src/index.ts";
import { productCandidateProfiles } from "../../../packages/inference/src/candidates.ts";
import type { createInferenceHost } from "../../../packages/inference/src/host.ts";
import { applyMetaPrior } from "../../../packages/inference/src/meta-prior.ts";
import { parseMetaResponse } from "../../../packages/meta/src/response.ts";

type Start = typeof createInferenceHost;
export type ProductSearchScope = {
  kind: "finite-profiles" | "saved-build";
  visited: number;
  candidates: number;
  complete: boolean;
};

/** Release the preparation frame even if a loader ignores cancellation.
 * The catalog operation may finish independently; its late value is unused.
 */
async function untilStopped<T>(pending: Promise<T>, signal: AbortSignal) {
  if (signal.aborted) throw new Error("Inference stopped");
  let detach = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(new Error("Inference stopped"));
    signal.addEventListener("abort", stop, { once: true });
    detach = () => signal.removeEventListener("abort", stop);
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    detach();
  }
}

/** Cancel also revokes asynchronous catalog loads and queued callbacks. */
export function runObservationInference(
  input: TemporaryEnvelope,
  load: (version: string) => Promise<{ dataVersion: string; master: unknown }>,
  start: (
    snapshot: Parameters<Start>[0],
    receive: Parameters<Start>[2],
    failed: Parameters<Start>[3],
  ) => ReturnType<Start>,
  receive: (response: WorkerResponse) => void,
  failed: () => void,
  now = Date.now,
  requestId = () => crypto.randomUUID(),
  loadMeta?: (input: {
    battleId: string;
    revision: number;
    speciesId: string;
    signal: AbortSignal;
  }) => Promise<unknown>,
  reportScope?: (scope: ProductSearchScope) => void,
  schedule: (callback: () => void, delay: number) => () => void = (
    callback,
    delay,
  ) => {
    const timer = setTimeout(callback, delay);
    // Native unit callers must not keep Node alive for a browser lifetime.
    if (typeof timer === "object") timer.unref();
    return () => clearTimeout(timer);
  },
  revealedInput?: RevealedInfo,
  maxVisits = 128,
) {
  let stopped = false;
  const controller = new AbortController();
  let host: ReturnType<Start> | null = null;
  let cancelExpiry = () => {};
  const stop = () => {
    stopped = true;
    cancelExpiry();
    controller.abort();
    host?.dispose();
    host = null;
  };
  void (async () => {
    try {
      if (![128, 1024, 4096].includes(maxVisits))
        throw new RangeError("Invalid product generation budget");
      const envelope = assertTemporaryEnvelopeLive(input, input.ownerId, now());
      const payload = envelope.payload;
      const observation =
        payload && "eventId" in payload
          ? (({ savedInference: _saved, ...source }) => source)(payload)
          : payload;
      if (!observation || !("eventId" in observation))
        throw new TypeError("Observation required");
      // Capture constraints before catalog/reference loading can yield.
      const revealedInfo = revealedInfoSchema.parse(
        revealedInput ?? {
          schemaVersion: 1,
          revision: 0,
          pokemonId: observation.targetPokemonId,
          moves: [],
          abilityId: null,
          itemId: { kind: "unknown" },
        },
      );
      if (revealedInfo.pokemonId !== observation.targetPokemonId)
        throw new TypeError("Revealed target mismatch");
      const expiresAt = Math.min(
        (envelope.finishedAt ?? envelope.lastAcceptedEditAt + ABANDONMENT_MS) +
          RETENTION_MS,
        Date.parse(observation.expiresAt),
      );
      // Authority also bounds preparation, before a Worker exists. A hung
      // catalog/reference request must not keep the UI's result or scope live.
      const checkExpiry = () => {
        if (stopped) return;
        const remaining = expiresAt - now();
        if (remaining <= 0) {
          stop();
          failed();
          return;
        }
        cancelExpiry = schedule(checkExpiry, Math.min(remaining, 2 ** 31 - 1));
      };
      checkExpiry();
      if (stopped) return;
      const builds = [
        observation.context.attacker,
        observation.context.defender,
      ];
      const matches = builds.filter(
        (b) => b.id === observation.targetPokemonId,
      );
      if (matches.length !== 1) throw new TypeError("Ambiguous target role");
      const build = matches[0];
      if (!build) throw new TypeError("Missing target");
      const versions = {
        ...observation.context.versions,
        inferenceVersion: "m07-v1",
        metaVersion: null as string | null,
      };
      const catalog = await untilStopped(
        load(versions.dataVersion),
        controller.signal,
      );
      if (stopped) return;
      // Loading a catalog must never extend or revive the authority.
      assertTemporaryEnvelopeLive(envelope, envelope.ownerId, now());
      if (catalog.dataVersion !== versions.dataVersion)
        throw new TypeError("Catalog version mismatch");
      let meta: unknown = null;
      if (loadMeta) {
        try {
          meta = await untilStopped(
            loadMeta({
              battleId: envelope.battleId,
              revision: envelope.revision,
              speciesId: build.speciesId,
              signal: controller.signal,
            }),
            controller.signal,
          );
          versions.metaVersion = parseMetaResponse(
            meta,
            build.speciesId,
          ).version;
        } catch {
          // An unavailable reference cannot remove otherwise legal candidates.
        }
      }
      if (stopped) return;
      assertTemporaryEnvelopeLive(envelope, envelope.ownerId, now());
      // Only describe the finite search here; enumeration runs in the Worker.
      const prior = applyMetaPrior(
        [{ build, usage: null, stage: "unlisted" }],
        build.speciesId,
        versions.metaVersion,
        meta,
      );
      host = start(
        {
          master: catalog.master as Parameters<Start>[0]["master"],
          versions,
          pool: prior.pool,
          generation: {
            speciesId: build.speciesId,
            profiles: productCandidateProfiles(
              catalog.master as Parameters<typeof productCandidateProfiles>[0],
              versions.rulesetId,
              build,
            ),
            listed: [{ build, usage: 0 }],
            options: { maxVisits },
          },
          meta,
          expiresAt,
        },
        (response) => {
          if (stopped) return;
          if (now() >= expiresAt) {
            stop();
            failed();
            return;
          }
          if (response.kind === "progress" && response.payload.generation)
            reportScope?.(response.payload.generation);
          if (!stopped) receive(response);
        },
        () => {
          if (stopped) return;
          stop();
          failed();
        },
      );

      if (stopped) {
        host.dispose();
        host = null;
        return;
      }
      if (
        !host.submit({
          protocolVersion: 1,
          requestId: requestId(),
          revision: envelope.revision,
          versions,
          kind: "infer",
          payload: {
            targetPokemonId: observation.targetPokemonId,
            speciesId: build.speciesId,
            revealedInfo,
            observations: [observation],
          },
        })
      )
        throw new Error("Submission rejected");
    } catch {
      if (stopped) return;
      stop();
      failed();
    }
  })();
  return stop;
}

import {
  assertTemporaryEnvelopeLive,
  type InferenceResult,
  inferenceResultSchema,
  type Observation,
  observationSchema,
  type RevealedInfo,
  revealedInfoSchema,
  type TemporaryEnvelope,
} from "../../../packages/domain/src/index.ts";
import { packInference } from "../../../packages/domain/src/inference-cache.ts";

/** Cache an inference without replacing the observation that produced it. */
export async function attachObservationInference(
  envelope: TemporaryEnvelope,
  result: InferenceResult,
  revealedInfo: RevealedInfo,
  now = Date.now(),
): Promise<Observation> {
  envelope = assertTemporaryEnvelopeLive(envelope, envelope.ownerId, now);
  result = inferenceResultSchema.parse(result);
  revealedInfo = revealedInfoSchema.parse(revealedInfo);
  const payload = envelope.payload;
  if (
    !payload ||
    !("eventId" in payload) ||
    !payload.enabled ||
    envelope.finishedAt !== null
  )
    throw new Error("active observation required");
  if (
    result.revision !== envelope.revision ||
    now >= Date.parse(result.expiresAt)
  )
    throw new Error("stale inference");
  const { savedInference: _saved, ...source } = payload;
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([source])),
  );
  const hash = Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== result.observationHash) throw new Error("observation changed");
  return observationSchema.parse({
    ...source,
    savedInference: {
      source: JSON.stringify(source),
      revealedInfo,
      result: packInference(result),
    },
  });
}

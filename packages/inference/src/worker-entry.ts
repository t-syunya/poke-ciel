import { calculateDamage } from "../../battle-engine/src/calculation";
import type { DamageMaster } from "../../battle-engine/src/damage";
import { inferenceVersionsSchema } from "../../domain/src/index.ts";
import type { CandidateGenerationSpec } from "./candidates.ts";
import { observedSpeedConstraints } from "./observed-speed.ts";
import { supplyProductCandidates } from "./product-supply.ts";
import type { Candidate } from "./search.ts";
import { createInferenceHandler } from "./worker.ts";

// Only bundled engine code executes here. No remote module URLs, scripts or
// main-thread callbacks are accepted. The browser owns an independent Worker.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(value: unknown): void;
};
let initialized = false;
scope.onmessage = (event) => {
  if (initialized || event.data?.kind !== "initialize-inference") return;
  try {
    const versions = inferenceVersionsSchema.parse(event.data.versions);
    const { rulesetId, dataVersion, engineVersion } = versions;
    const calculationVersions = { rulesetId, dataVersion, engineVersion };
    const master: DamageMaster = event.data.master;
    const pool: Candidate[] = event.data.pool;
    const generation: CandidateGenerationSpec | undefined =
      event.data.generation;
    const expiresAt: number = event.data.expiresAt;
    const poolComplete = event.data.poolComplete ?? true;
    if (
      versions.engineVersion !== "m02-v2" ||
      versions.inferenceVersion !== "m07-v1" ||
      master.dataVersion !== versions.dataVersion ||
      !master.rulesets.some((rule) => rule.id === versions.rulesetId) ||
      !Array.isArray(pool) ||
      typeof poolComplete !== "boolean" ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now()
    )
      throw new TypeError("Invalid pinned inference snapshot");
    initialized = true;
    const handler = createInferenceHandler(
      generation
        ? (controls) =>
            supplyProductCandidates(
              { master, versions, pool, generation, meta: event.data.meta },
              controls,
            )
        : pool,
      (context) => calculateDamage(master, calculationVersions, context),
      (request) => ({
        now: Date.now(),
        expiresAt,
        poolComplete,
        rounding: "half-up",
        // P00-07's policy is still a hypothesis. The bootstrap has no switch
        // allowing untrusted callers to promote it to verified.
        roundingVerified: false,
        speed: observedSpeedConstraints(master, request, Date.now()),
      }),
      (response) => scope.postMessage(response),
    );
    scope.onmessage = (message) => {
      try {
        const requestVersions = inferenceVersionsSchema.parse(
          message.data?.versions,
        );
        if (
          Object.entries(versions).some(
            ([key, value]) =>
              requestVersions[key as keyof typeof versions] !== value,
          )
        )
          return;
        handler(message.data);
      } catch {
        // Malformed headers cannot be safely echoed.
      }
    };
    scope.postMessage({ kind: "inference-ready", versions });
  } catch {
    scope.postMessage({ kind: "inference-initialization-failed" });
  }
};

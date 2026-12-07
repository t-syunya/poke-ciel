import type { DamageMaster } from "../../battle-engine/src/damage";
import type { Infer, inferenceVersionsSchema } from "../../domain/src/index.ts";
import {
  type CandidateGenerationSpec,
  generateCandidatesAsync,
} from "./candidates.ts";
import { applyMetaPrior, metaCandidateOrdering } from "./meta-prior.ts";
import type { Candidate } from "./search.ts";

/** Runs inside the inference Worker; failed expansion preserves the saved build.
 * Cancellation and expiry must escape rather than becoming fallback success. */
export async function supplyProductCandidates(
  snapshot: {
    master: DamageMaster;
    versions: Infer<typeof inferenceVersionsSchema>;
    pool: readonly Candidate[];
    generation: CandidateGenerationSpec;
    meta?: unknown;
  },
  controls: Parameters<typeof generateCandidatesAsync>[1],
) {
  let pool = snapshot.pool;
  let scope = {
    kind: "saved-build" as "saved-build" | "finite-profiles",
    visited: 0,
    candidates: pool.length,
    complete: false,
  };
  try {
    if (snapshot.master.dataVersion !== snapshot.versions.dataVersion)
      throw new TypeError("Master version mismatch");
    const spec = snapshot.generation;
    const ordering = metaCandidateOrdering(
      spec.speciesId,
      snapshot.versions.metaVersion,
      snapshot.meta,
    );
    const generated = await generateCandidatesAsync(
      [
        snapshot.master,
        snapshot.versions.rulesetId,
        spec.speciesId,
        spec.profiles,
        spec.listed,
        {
          ...spec.options,
          ...(ordering ? { ordering } : {}),
        },
      ],
      controls,
    );
    if (generated.pool.length) {
      pool = generated.pool;
      scope = {
        kind: "finite-profiles",
        visited: generated.scope.visited,
        candidates: pool.length,
        complete: generated.scope.complete,
      };
    }
  } catch {
    controls.assertLive();
    if (controls.signal.aborted)
      throw new Error("Candidate generation cancelled");
  }
  controls.assertLive();
  if (controls.signal.aborted)
    throw new Error("Candidate generation cancelled");
  const prior = applyMetaPrior(
    pool,
    snapshot.generation.speciesId,
    snapshot.versions.metaVersion,
    snapshot.meta,
  );
  return { pool: prior.pool, complete: scope.complete, scope };
}

import type { InferenceResult } from "../../domain/src/index.ts";

/** Diagnostic groups for the evaluated contexts only. Keep every member in the
 * inference result: equality here is not permission to prune future searches. */
export function groupEquivalentCandidates(
  result: InferenceResult,
  verifiedCalculations: ReadonlyMap<string, readonly string[]>,
) {
  const evidenceByCandidate = new Map<
    string,
    NonNullable<InferenceResult["evidence"]>
  >();
  for (const row of result.evidence ?? []) {
    const rows = evidenceByCandidate.get(row.candidateId) ?? [];
    rows.push(row);
    evidenceByCandidate.set(row.candidateId, rows);
  }
  const groups = new Map<
    string,
    { candidateIds: string[]; weight: number; scope: "evaluated-contexts" }
  >();
  for (const candidate of result.candidates) {
    const build = candidate.build;
    const calculations = verifiedCalculations.get(build.id);
    const evidence = evidenceByCandidate.get(build.id);
    // Any ignored condition makes the proof incomplete. No observations is not
    // evidence of equivalence. Correlated rows remain conservatively separate.
    const proven =
      calculations &&
      calculations.length > 0 &&
      evidence &&
      evidence.length > 0 &&
      evidence.every((row) => row.applied);
    const key = proven
      ? JSON.stringify([
          build.speciesId,
          build.level,
          build.natureId,
          build.abilityId,
          build.itemId,
          build.moves,
          [
            build.stats.hp,
            build.stats.atk,
            build.stats.def,
            build.stats.spa,
            build.stats.spd,
            build.stats.spe,
          ],
          calculations,
          evidence.map(({ candidateId: _id, ...row }) => row),
        ])
      : JSON.stringify(["individual", build.id]);
    const group = groups.get(key);
    if (group) {
      group.candidateIds.push(build.id);
      group.weight += candidate.weight;
    } else {
      groups.set(key, {
        candidateIds: [build.id],
        weight: candidate.weight,
        scope: "evaluated-contexts",
      });
    }
  }
  return [...groups.values()];
}

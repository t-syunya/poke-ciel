import { parseMetaResponse } from "../../meta/src/response.ts";
import type { CandidateOrdering } from "./candidates.ts";
import type { Candidate } from "./search.ts";

/** Marginals supply an arithmetic ranking heuristic, never a joint probability.
 * Missing/invalid/version-mismatched data leaves every legal candidate present.
 * The caller must obtain bytes through the battle-authorized M06 reader. */
export function applyMetaPrior(
  pool: readonly Candidate[],
  speciesId: string,
  expectedVersion: string | null,
  response: unknown,
) {
  const fallback = () => ({
    pool: pool.map((candidate) => ({
      ...candidate,
      usage: null,
      stage: "unlisted" as const,
    })),
    metaVersion: null,
  });
  try {
    if (expectedVersion === null) return fallback();
    const result = parseMetaResponse(response, speciesId);
    if (
      result.status === "unavailable" ||
      result.version !== expectedVersion ||
      result.data === null
    )
      return fallback();
    const groups = result.data.groups;
    const rated = pool.map((candidate) => {
      if (candidate.build.speciesId !== speciesId)
        throw new TypeError("Mixed candidate species");
      const { build } = candidate;
      const points = build.statPoints;
      const allocation = points
        ? [
            points.hp,
            points.atk,
            points.def,
            points.spa,
            points.spd,
            points.spe,
          ]
        : null;
      const scores: number[] = [];
      const marginal = (
        group: "ability" | "held_item" | "stat_alignment" | "move",
        id: string | null,
      ) => groups[group].find((entry) => entry.id === id)?.percentage;
      for (const percentage of [
        marginal("ability", build.abilityId),
        marginal("held_item", build.itemId),
        marginal("stat_alignment", build.natureId),
        groups.stat_points.find(
          (entry) =>
            allocation !== null &&
            entry.points?.every((point, index) => point === allocation[index]),
        )?.percentage,
      ])
        if (percentage !== null && percentage !== undefined)
          scores.push(percentage / 100);
      const moves = build.moves
        .map((move) => marginal("move", move))
        .filter(
          (value): value is number => value !== null && value !== undefined,
        );
      if (moves.length)
        scores.push(
          moves.reduce((sum, value) => sum + value, 0) / moves.length / 100,
        );
      const usage = scores.length
        ? scores.reduce((sum, value) => sum + value, 0) / scores.length
        : null;
      return {
        ...candidate,
        usage,
        stage:
          usage === null
            ? ("unlisted" as const)
            : usage >= 0.01
              ? ("common" as const)
              : ("rare" as const),
      };
    });
    rated.sort((a, b) => (b.usage ?? -1) - (a.usage ?? -1));
    return { pool: rated, metaVersion: result.version };
  } catch {
    return fallback();
  }
}

/** Marginal preferences, not observed joint builds. Invalid references leave
 * catalog enumeration unchanged. External IDs never add legal choices. */
export function metaCandidateOrdering(
  speciesId: string,
  expectedVersion: string | null,
  response: unknown,
): CandidateOrdering | undefined {
  try {
    if (expectedVersion === null) return undefined;
    const result = parseMetaResponse(response, speciesId);
    if (result.version !== expectedVersion || result.data === null)
      return undefined;
    const groups = result.data.groups;
    const rank = (group: "move" | "ability" | "held_item") =>
      [...groups[group]]
        .filter((entry) => entry.percentage !== null)
        .sort(
          (a, b) =>
            (b.percentage ?? 0) - (a.percentage ?? 0) ||
            (a.id ?? "").localeCompare(b.id ?? ""),
        )
        .flatMap((entry) => (entry.id === null ? [] : [entry.id]));
    const ordering = {
      moves: rank("move"),
      abilities: rank("ability"),
      items: rank("held_item"),
    };
    return Object.values(ordering).some((ids) => ids.length)
      ? ordering
      : undefined;
  } catch {
    return undefined;
  }
}

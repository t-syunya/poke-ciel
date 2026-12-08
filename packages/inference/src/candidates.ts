import {
  calculateStats,
  type StatMaster,
  validatePokemon,
} from "../../battle-engine/src/stats.ts";
import { type Build, buildSchema } from "../../domain/src/index.ts";
import { type Candidate, infer } from "./search.ts";

/** Explicit finite profiles, not an assertion that every point allocation was
 * searched. Callers must retain this scope alongside the inference result. */
export type CandidateProfile = Pick<Build, "level" | "natureId" | "statPoints">;
export type ListedBuild = { build: Build; usage: number };

/** A small reproducible expansion, not a prior over allocations. Keep the saved
 * profile, then test zero investment and each single-stat legal endpoint.
 * Unknown or unsupported inputs stay on the existing saved-build fallback. */
export function productCandidateProfiles(
  master: StatMaster,
  rulesetId: string,
  input: Build,
): CandidateProfile[] {
  const build = buildSchema.parse(input);
  const saved = {
    level: build.level,
    natureId: build.natureId,
    statPoints: build.statPoints,
  };
  const rule = Array.isArray(master?.rulesets)
    ? master.rulesets.find((entry) => entry.id === rulesetId)
    : undefined;
  if (
    !rule?.verified ||
    rule.unsupported.length ||
    !Number.isSafeInteger(rule.maxPoints) ||
    rule.maxPoints < 0 ||
    build.level !== 50 ||
    build.natureId === null ||
    build.statPoints === null
  )
    return [saved];
  const zero = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  const profiles = [saved, { ...saved, statPoints: zero }];
  for (const stat of Object.keys(zero) as (keyof typeof zero)[])
    profiles.push({
      ...saved,
      statPoints: { ...zero, [stat]: Math.min(32, rule.maxPoints) },
    });
  const seen = new Set<string>();
  return profiles.filter((profile) => {
    const identity = JSON.stringify(
      Object.keys(zero).map(
        (stat) => profile.statPoints?.[stat as keyof typeof zero],
      ),
    );
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export type CandidateOrdering = {
  moves?: readonly string[];
  abilities?: readonly string[];
  items?: readonly string[];
};

export type CandidateGenerationSpec = {
  speciesId: string;
  profiles: readonly CandidateProfile[];
  listed: readonly ListedBuild[];
  options: {
    maxVisits: number;
    commonThreshold?: number;
    ordering?: CandidateOrdering;
  };
};

function key(build: Build) {
  return JSON.stringify([
    build.speciesId,
    build.level,
    build.natureId,
    build.statPoints,
    build.abilityId,
    build.itemId,
    [...build.moves].sort(),
  ]);
}

/** Expand beyond listed sets using only a pinned M01 master. Usage here is a
 * supplied approximate set weight, never a product of marginal frequencies.
 * A visit budget bounds rejected combinations as well as accepted candidates.
 */
export function* candidateGenerationSteps(
  master: StatMaster,
  rulesetId: string,
  speciesId: string,
  profiles: readonly CandidateProfile[],
  listed: readonly ListedBuild[],
  options: {
    maxVisits: number;
    commonThreshold?: number;
    ordering?: CandidateOrdering;
  },
) {
  const threshold = options.commonThreshold ?? 0.01;
  if (
    !Number.isSafeInteger(options.maxVisits) ||
    options.maxVisits < 0 ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1
  )
    throw new RangeError("Invalid candidate generation bounds");
  const rule = master.rulesets.find((r) => r.id === rulesetId);
  const species = master.species.find((s) => s.id === speciesId);
  if (
    !rule ||
    !rule.verified ||
    rule.unsupported.length ||
    !species ||
    !rule.species.includes(speciesId)
  )
    throw new TypeError("Unknown or unsupported candidate scope");

  // Validate every profile even if the exploration budget is zero. Arbitrary
  // cached stats and caller IDs cannot turn an illegal build into a candidate.
  const checkedProfiles = profiles.map((profile) =>
    buildSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: "00000000-0000-4000-8000-000000000001",
      speciesId,
      ...profile,
      stats: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      abilityId: null,
      itemId: null,
      moves: [],
    }),
  );
  const checkedListed = listed.map(({ build, usage }) => {
    if (!Number.isFinite(usage) || usage < 0 || usage > 1)
      throw new TypeError("Invalid listed usage");
    const parsed = buildSchema.parse(build);
    if (parsed.speciesId !== speciesId)
      throw new TypeError("Mixed candidate species");
    return { build: parsed, usage };
  });
  checkedListed.sort(
    (a, b) => b.usage - a.usage || key(a.build).localeCompare(key(b.build)),
  );
  const pool: Candidate[] = [];
  const seen = new Set<string>();
  let visited = 0;
  let rejected = 0;
  let complete = true;
  const offer = (input: unknown, usage: number | null) => {
    if (visited >= options.maxVisits) {
      complete = false;
      return false;
    }
    visited++;
    const build = buildSchema.parse(input);
    const calculated = calculateStats(master, rulesetId, build);
    if (calculated.status !== "success") {
      if (validatePokemon(master, rulesetId, build).status !== "illegal")
        throw new TypeError("Unsupported candidate stat calculation");
      rejected++;
      return true;
    }
    const identity = key(build);
    if (seen.has(identity)) return true;
    seen.add(identity);
    pool.push({
      build: buildSchema.parse({
        ...build,
        id: `00000000-0000-4000-8000-${String(pool.length + 1).padStart(12, "0")}`,
        revision: 0,
        stats: calculated.stats,
      }),
      usage,
      stage:
        usage === null ? "unlisted" : usage >= threshold ? "common" : "rare",
    });
    return true;
  };
  for (const entry of checkedListed) {
    if (!offer(entry.build, entry.usage)) break;
    yield { visited, candidates: pool.length };
  }
  // Generate all move subset sizes allowed by this rule, not only four moves.
  // The generator is lazy so large learnsets cannot materialize combinations.
  // Ranking affects visits only; absent choices remain legal candidates.
  const ordered = (
    values: readonly string[],
    preferred: readonly string[] = [],
  ) => {
    const ranks = new Map(preferred.map((id, index) => [id, index]));
    return [...new Set(values)].sort(
      (a, b) =>
        (ranks.get(a) ?? Infinity) - (ranks.get(b) ?? Infinity) ||
        a.localeCompare(b),
    );
  };
  const moves = ordered(species.learnset, options.ordering?.moves);
  const maxMoves = rule.maxMoves;
  function* moveSets(start: number, selected: string[]): Generator<string[]> {
    if (selected.length) yield selected;
    if (selected.length >= maxMoves) return;
    for (const [i, move] of moves.entries())
      if (i >= start) yield* moveSets(i + 1, [...selected, move]);
  }
  const rankedItems = ordered(rule.items, options.ordering?.items);
  const preferredItems = new Set(options.ordering?.items ?? []);
  const items: (string | null)[] = options.ordering?.items?.length
    ? [
        ...rankedItems.filter((id) => preferredItems.has(id)),
        null,
        ...rankedItems.filter((id) => !preferredItems.has(id)),
      ]
    : [null, ...new Set(rule.items)];
  // Visit a legal hypothesis assembled from marginal leaders before the
  // subset expansion. This is not an observed set or a joint usage estimate.
  // Keep its usage unknown and count even rejected/duplicate visits normally.
  const preferredMoves = new Set(options.ordering?.moves ?? []);
  const leadingMoves = moves
    .filter((id) => preferredMoves.has(id))
    .slice(0, maxMoves);
  if (complete && leadingMoves.length) {
    for (const profile of checkedProfiles) {
      if (
        !offer(
          {
            ...profile,
            abilityId: ordered(
              species.abilities,
              options.ordering?.abilities,
            )[0],
            itemId: items[0],
            moves: leadingMoves,
          },
          null,
        )
      )
        break;
      yield { visited, candidates: pool.length };
    }
  }
  // Interleave profiles so a large learnset cannot consume the whole budget
  // before any alternative allocation is visited.
  if (complete && checkedProfiles.length) {
    expansion: for (const abilityId of ordered(
      species.abilities,
      options.ordering?.abilities,
    ))
      for (const itemId of items)
        for (const selected of moveSets(0, []))
          for (const profile of checkedProfiles) {
            if (!complete) break expansion;
            if (
              !offer({ ...profile, abilityId, itemId, moves: selected }, null)
            )
              break expansion;
            yield { visited, candidates: pool.length };
          }
  }
  return {
    pool,
    scope: {
      kind: "finite-profiles" as const,
      profiles: checkedProfiles.map(({ level, natureId, statPoints }) => ({
        level,
        natureId,
        statPoints,
      })),
      visited,
      rejected,
      complete,
      cutoffReason: complete ? null : "generation-visit-limit",
    },
  };
}

/** Synchronous compatibility API for explicitly small, bounded callers. */
export function generateCandidates(
  ...args: Parameters<typeof candidateGenerationSteps>
) {
  const steps = candidateGenerationSteps(...args);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

/** Yield after bounded visits, including rejected and duplicate combinations.
 * Cancellation never returns a partial pool as completed generation.
 */
export async function generateCandidatesAsync(
  args: Parameters<typeof candidateGenerationSteps>,
  controls: {
    signal: AbortSignal;
    assertLive: () => void;
    chunkSize?: number;
    yieldTask?: () => Promise<void>;
    progress?: (visited: number, candidates: number) => void;
  },
) {
  const chunkSize = controls.chunkSize ?? 32;
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1)
    throw new RangeError("Invalid generation chunk size");
  const check = () => {
    if (controls.signal.aborted)
      throw new Error("Candidate generation cancelled");
    controls.assertLive();
  };
  const steps = candidateGenerationSteps(...args);
  try {
    check();
    let visits = 0;
    for (;;) {
      const next = steps.next();
      if (next.done) {
        check();
        return next.value;
      }
      if (++visits % chunkSize === 0) {
        check();
        controls.progress?.(next.value.visited, next.value.candidates);
        await (
          controls.yieldTask ??
          (() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
        )();
        check();
      }
    }
  } finally {
    steps.return(undefined as never);
  }
}

/** Preserve generation truncation when feeding the search core. */
export async function inferGeneratedCandidates(
  input: Parameters<typeof infer>[0],
  generated: ReturnType<typeof generateCandidates>,
  calculate: Parameters<typeof infer>[2],
  options: Parameters<typeof infer>[3],
) {
  const report = await infer(input, generated.pool, calculate, {
    ...options,
    poolComplete: generated.scope.complete && options.poolComplete !== false,
  });
  return { ...report, generation: generated.scope };
}

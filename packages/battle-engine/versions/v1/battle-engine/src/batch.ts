import {
  type Context,
  contextSchema,
  type Infer,
  showdownIdSchema,
  type versionsSchema,
} from "../../domain/src/index";
import { calculateDamage, type DamageMaster } from "./damage";
import { calculateKOChance } from "./ko";
import { calculateStats } from "./stats";

type Versions = Infer<typeof versionsSchema>;
type BatchOptions = {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
};

/** A four-move comparison preserves order, duplicates and unsupported IDs. */
export function calculateMoves(
  master: DamageMaster,
  versions: Versions,
  context: unknown,
  moveIds: readonly string[],
) {
  if (!Array.isArray(moveIds) || moveIds.length > 4)
    throw new RangeError("At most four moves per comparison");
  const ids = Array.from(moveIds, (id) => showdownIdSchema.parse(id));
  return ids.map((moveId) => ({
    moveId,
    result: calculateDamage(
      master,
      versions,
      context && typeof context === "object" ? { ...context, moveId } : context,
    ),
  }));
}

/** Callers expand explicit snapshots; at most 6 x 6 x 4 contexts per batch. */
export function calculateMatchups(
  master: DamageMaster,
  versions: Versions,
  contexts: readonly unknown[],
  options: BatchOptions = {},
) {
  if (!Array.isArray(contexts) || contexts.length > 144)
    throw new RangeError("At most 144 matchup contexts per batch");
  // Snapshot before invoking caller callbacks so mutations cannot shift targets.
  const snapshots = structuredClone(contexts);
  const results: {
    index: number;
    result: ReturnType<typeof calculateDamage>;
  }[] = [];
  options.onProgress?.(0, snapshots.length);
  for (const [index, context] of snapshots.entries()) {
    if (options.signal?.aborted)
      return { status: "cancelled" as const, results, total: snapshots.length };
    results.push({
      index,
      result: calculateDamage(master, versions, context),
    });
    options.onProgress?.(results.length, snapshots.length);
  }
  return { status: "completed" as const, results, total: snapshots.length };
}

/** Per-attack bulk; no summing damage across hypothetical independent targets. */
export function calculateBulk(
  master: DamageMaster,
  versions: Versions,
  input: unknown,
) {
  const result = calculateDamage(master, versions, input);
  if (result.status === "unsupported") return result;
  // calculateDamage already validated both snapshots and calculated their stats.
  const context: Context = contextSchema.parse(input);
  const defender = calculateStats(master, versions.rulesetId, context.defender);
  if (defender.status !== "success")
    return {
      status: "unsupported" as const,
      versions: result.versions,
      reason: defender.reasons.join("; "),
    };
  const hp = context.defenderState.currentHp;
  if (
    hp?.kind !== "exact" ||
    hp.value > defender.stats.hp ||
    (hp.full === true && hp.value !== defender.stats.hp) ||
    (hp.full === false && hp.value === defender.stats.hp) ||
    (hp.fainted === true && hp.value !== 0) ||
    (hp.fainted === false && hp.value === 0)
  )
    return {
      status: "unsupported" as const,
      versions: result.versions,
      reason:
        "Bulk requires exact current HP consistent with maximum HP and flags",
    };
  const damages = result.distribution.outcomes.map((o) => o.damage);
  return {
    status: "partial" as const,
    result,
    maxHp: defender.stats.hp,
    remainingHp: hp.value,
    damagePercent: {
      min: (Math.min(...damages) / defender.stats.hp) * 100,
      max: (Math.max(...damages) / defender.stats.hp) * 100,
    },
    oneHitKO: calculateKOChance(result.distribution, hp.value, 1),
  };
}

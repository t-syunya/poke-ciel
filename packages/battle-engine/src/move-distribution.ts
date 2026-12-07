import { type Context, contextSchema } from "../../domain/src/index";
import { calculateDamage } from "./damage";
import {
  calculateMultistrikeDistribution,
  isOrdinaryMultistrike,
} from "./multistrike-distribution";
import { calculateUnconditionalDamage } from "./unconditional-damage";

/** Shared ordinary rates; a supported damage result is also required before
 * displaying them. Rates alone do not establish support for move modifiers. */
export function ordinaryMoveRates(
  master: Parameters<typeof calculateDamage>[0],
  context: Context,
) {
  const move = master.moves.find((entry) => entry.id === context.moveId);
  const baseAccuracy = move?.accuracy;
  // A known rank distinguishes normalized data from legacy unknown defaults.
  // Showdown only rolls when willCrit is absent; false prevents critical hits.
  const criticalRate =
    !Number.isInteger(move?.critRatio) ||
    move?.critRatio === undefined ||
    move.critRatio < 0 ||
    move.critRatio > 4 ||
    (move.willCrit !== undefined && typeof move.willCrit !== "boolean")
      ? undefined
      : move.willCrit === true
        ? 1
        : move.willCrit === false
          ? 0
          : [0, 1 / 24, 1 / 8, 1 / 2, 1][move.critRatio];
  const attackRank = context.attackerState.ranks.accuracy;
  const defenseRank = context.defenderState.ranks.evasion;
  if (
    !(
      baseAccuracy === true ||
      (typeof baseAccuracy === "number" &&
        Number.isFinite(baseAccuracy) &&
        baseAccuracy >= 0 &&
        baseAccuracy <= 100)
    ) ||
    criticalRate === undefined ||
    (baseAccuracy !== true && (attackRank === null || defenseRank === null))
  ) {
    return null;
  }
  const rank = Math.max(
    -6,
    Math.min(6, (attackRank ?? 0) - (defenseRank ?? 0)),
  );
  const numerator = rank >= 0 ? 3 + rank : 3;
  const denominator = rank >= 0 ? 3 : 3 - rank;
  const hit =
    baseAccuracy === true
      ? 1
      : Math.min(
          100,
          Math.floor(((baseAccuracy as number) * numerator) / denominator),
        ) / 100;
  return { hitProbability: hit, criticalGivenHit: criticalRate };
}

export function calculateMoveDistribution(
  master: Parameters<typeof calculateDamage>[0],
  versions: Parameters<typeof calculateDamage>[1],
  input: unknown,
): ReturnType<typeof calculateDamage> {
  let context: Context;
  try {
    context = contextSchema.parse(input);
  } catch {
    return calculateDamage(master, versions, input);
  }
  const rates = ordinaryMoveRates(master, context);
  if (!rates) {
    const checked = calculateDamage(master, versions, context);
    if (checked.status === "unsupported") return checked;
    return {
      status: "unsupported",
      versions: checked.versions,
      reason:
        "Unknown accuracy/evasion rank or unsupported move rate mechanics",
    };
  }
  const { hitProbability: hit, criticalGivenHit: criticalRate } = rates;
  if (isOrdinaryMultistrike(context.moveId))
    return calculateMultistrikeDistribution(
      master,
      versions,
      context,
      hit,
      criticalRate,
    );
  const result = calculateUnconditionalDamage(
    master,
    versions,
    context,
    hit,
    criticalRate,
  );
  if (result.status !== "partial") return result;
  return {
    ...result,
    assumptions: [
      ...result.assumptions.filter(
        (a) => !a.startsWith("The input critical flag"),
      ),
      "Ordinary move accuracy with clamped accuracy/evasion rank difference",
      `Master critical probability ${criticalRate}; no additional critical effects`,
      "The input critical flag is replaced by the move's base critical probability",
    ],
    warnings: [
      ...result.warnings.filter((w) => !w.startsWith("Explicit rates")),
      "Move accuracy and critical rules are not hardware-verified; do not exclude candidates",
    ],
  };
}

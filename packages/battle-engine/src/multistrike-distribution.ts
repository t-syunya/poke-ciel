import {
  type CalculationResult,
  type Context,
  distributionSchema,
} from "../../domain/src/index";
import { calculateStrikeDamage, type DamageMaster } from "./damage";
import { mixDamageDistribution } from "./distribution";

// Internal mechanics table: a single accuracy check, independent criticals and
// random rolls per strike. No Skill Link, Loaded Dice, or intervening effects.
const counts: Record<string, readonly number[]> = {
  doublekick: [0, 0, 1],
  doublehit: [0, 0, 1],
  bulletseed: [0, 0, 0.35, 0.35, 0.15, 0.15],
  iciclespear: [0, 0, 0.35, 0.35, 0.15, 0.15],
  rockblast: [0, 0, 0.35, 0.35, 0.15, 0.15],
  armthrust: [0, 0, 0.35, 0.35, 0.15, 0.15],
};

export function isOrdinaryMultistrike(moveId: string) {
  return Object.hasOwn(counts, moveId);
}

export function calculateMultistrikeDistribution(
  master: DamageMaster,
  versions: Parameters<typeof calculateStrikeDamage>[1],
  context: Context,
  hitProbability: number,
  criticalProbability: number,
): CalculationResult {
  if (!isOrdinaryMultistrike(context.moveId))
    throw new RangeError("Unsupported multistrike move");
  const normal = calculateStrikeDamage(master, versions, {
    ...context,
    critical: false,
  });
  if (normal.status === "unsupported") return normal;
  const critical = calculateStrikeDamage(master, versions, {
    ...context,
    critical: true,
  });
  if (critical.status === "unsupported") return critical;
  const strike = mixDamageDistribution(
    normal.distribution,
    critical.distribution,
    1,
    criticalProbability,
  );
  // Validate the hit rate even if a later branch carries zero probability.
  mixDamageDistribution(
    normal.distribution,
    critical.distribution,
    hitProbability,
    criticalProbability,
  );
  const weights = counts[context.moveId];
  if (!weights) throw new RangeError("Missing hit-count table");
  const support = new Map<number, number>();
  const add = (damage: number, weight: number) => {
    if (weight > 0) support.set(damage, (support.get(damage) ?? 0) + weight);
  };
  add(0, 1 - hitProbability);
  let previous = new Map([[0, 1]]);
  for (let hits = 1; hits < weights.length; hits++) {
    const next = new Map<number, number>();
    for (const [sum, probability] of previous)
      for (const outcome of strike.distribution.outcomes) {
        const damage = sum + outcome.damage;
        next.set(
          damage,
          (next.get(damage) ?? 0) + probability * outcome.probability,
        );
      }
    previous = next;
    for (const [damage, probability] of next)
      add(damage, probability * (weights[hits] ?? 0) * hitProbability);
  }
  return {
    status: "partial",
    versions: normal.versions,
    verified: false,
    distribution: distributionSchema.parse({
      condition: "unconditional",
      outcomes: [...support]
        .sort(([a], [b]) => a - b)
        .map(([damage, probability]) => ({ damage, probability })),
    }),
    assumptions: [
      ...new Set(
        [normal, critical].flatMap((result) =>
          result.status === "partial"
            ? result.assumptions.filter((line) => line.startsWith("補正内訳（"))
            : [],
        ),
      ),
      "One accuracy check for the whole move; a miss deals zero direct damage",
      `Independent master critical probability ${criticalProbability} and damage roll for every strike`,
      "Hit count is independent of per-strike criticals and damage rolls",
      "Total potential damage before HP capping; no intervening effects or state changes",
      "The input critical flag is replaced by independent per-strike critical probabilities",
    ],
    warnings: [
      "Move accuracy and critical rules are not hardware-verified; do not exclude candidates",
    ],
  };
}

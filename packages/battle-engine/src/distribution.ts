import { distributionSchema, type Infer } from "../../domain/src/index";

type Distribution = Infer<typeof distributionSchema>;

/** Internal arithmetic adapter. Rates must be supplied by a verified mechanics
 * provider; this function never infers accuracy or critical-hit probability.
 * on-hit is the domain's landed non-critical branch, as emitted by damage.ts.
 */
export function mixDamageDistribution(
  normalInput: unknown,
  criticalInput: unknown,
  hitProbability: number,
  criticalGivenHit: number,
): { distribution: Distribution; assumptions: string[] } {
  for (const probability of [hitProbability, criticalGivenHit]) {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1)
      throw new RangeError("Invalid hit or conditional critical probability");
  }
  const parse = (input: unknown, condition: Distribution["condition"]) => {
    if (
      !input ||
      typeof input !== "object" ||
      !("outcomes" in input) ||
      !Array.isArray(input.outcomes) ||
      input.outcomes.length > 4096
    )
      throw new RangeError("Invalid or oversized distribution");
    const distribution = distributionSchema.parse(input);
    if (distribution.condition !== condition)
      throw new RangeError("Incorrect conditional distribution branch");
    return distribution;
  };
  // Validate even zero-weight branches; malformed inputs are never concealed.
  const normal = parse(normalInput, "on-hit");
  const critical = parse(criticalInput, "on-critical-hit");
  const support = new Map<number, number>();
  const add = (damage: number, probability: number) => {
    if (probability > 0)
      support.set(damage, (support.get(damage) ?? 0) + probability);
  };
  add(0, 1 - hitProbability);
  for (const [distribution, weight] of [
    [normal, hitProbability * (1 - criticalGivenHit)],
    [critical, hitProbability * criticalGivenHit],
  ] as const) {
    const total = distribution.outcomes.reduce(
      (sum, outcome) => sum + outcome.probability,
      0,
    );
    for (const outcome of distribution.outcomes)
      add(outcome.damage, (outcome.probability / total) * weight);
  }
  return {
    distribution: distributionSchema.parse({
      condition: "unconditional",
      outcomes: [...support]
        .sort(([a], [b]) => a - b)
        .map(([damage, probability]) => ({ damage, probability })),
    }),
    assumptions: [
      "Hit probability and critical probability conditional on hitting are explicit inputs",
      "A miss deals zero direct damage; secondary effects and state changes are excluded",
      "Both damage branches describe the same attack and battle state",
    ],
  };
}

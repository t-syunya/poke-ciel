import { distributionSchema, type Infer } from "../../domain/src/index";

type Distribution = Infer<typeof distributionSchema>;

/** Independent identical attacks, without healing or intervening state changes. */
export function calculateKOChance(
  input: unknown,
  remainingHp: number,
  hits: number,
): {
  condition: Distribution["condition"];
  probability: number;
  assumptions: string[];
} {
  if (
    !Number.isSafeInteger(remainingHp) ||
    remainingHp < 0 ||
    !Number.isSafeInteger(hits) ||
    hits < 0 ||
    hits > 100
  ) {
    throw new RangeError("Invalid remaining HP or hit count");
  }
  // Bound schema work separately from convolution work after HP capping.
  // Up to 32 per-strike outcomes over 2–5 strikes have fewer than 500,000
  // unordered combinations, including a miss, before duplicate aggregation.
  if (
    !input ||
    typeof input !== "object" ||
    !("outcomes" in input) ||
    !Array.isArray(input.outcomes) ||
    input.outcomes.length > 500_000
  ) {
    throw new RangeError("Invalid or oversized distribution");
  }
  const distribution = distributionSchema.parse(input);
  const support = new Map<number, number>();
  const total = distribution.outcomes.reduce(
    (sum, outcome) => sum + outcome.probability,
    0,
  );
  for (const { damage, probability } of distribution.outcomes) {
    if (probability === 0) continue;
    const capped = Math.min(damage, remainingHp);
    support.set(capped, (support.get(capped) ?? 0) + probability / total);
  }
  let alive = new Map<number, number>([[0, 1]]);
  let knockedOut = remainingHp === 0 ? 1 : 0;
  if (remainingHp === 0) alive.clear();
  // Resolve guaranteed/impossible KOs before convolution. In particular, a
  // large but valid support must not exhaust the work budget when even its
  // maximum damage cannot KO. BigInt keeps these bounds exact for safe-integer
  // inputs even when the repeated damage would exceed Number's integer range.
  let minimum = Number.MAX_SAFE_INTEGER;
  let maximum = 0;
  for (const damage of support.keys()) {
    minimum = Math.min(minimum, damage);
    maximum = Math.max(maximum, damage);
  }
  if (remainingHp > 0) {
    const target = BigInt(remainingHp);
    const repetitions = BigInt(hits);
    if (BigInt(minimum) * repetitions >= target) {
      knockedOut = 1;
      alive.clear();
    } else if (BigInt(maximum) * repetitions < target) {
      alive.clear();
    }
  }
  let transitions = 0;
  for (let hit = 0; hit < hits && alive.size; hit++) {
    const next = new Map<number, number>();
    for (const [damageSoFar, weight] of alive) {
      for (const [damage, probability] of support) {
        if (++transitions > 1_000_000) {
          throw new RangeError("KO calculation work limit exceeded");
        }
        // Subtract first so adding two safe integers cannot overflow.
        if (damage >= remainingHp - damageSoFar) {
          knockedOut += weight * probability;
        } else {
          const sum = damageSoFar + damage;
          next.set(sum, (next.get(sum) ?? 0) + weight * probability);
        }
      }
    }
    alive = next;
  }
  return {
    condition: distribution.condition,
    probability: Math.min(1, Math.max(0, knockedOut)),
    assumptions: [
      "Independent repetitions of an identical damage distribution",
      "No healing, residual damage, or changes to battle state between hits",
    ],
  };
}

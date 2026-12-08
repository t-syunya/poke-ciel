import { hpSchema } from "../../domain/src/index.ts";

export type Hp = ReturnType<typeof hpSchema.parse>;
export type Rounding = "half-up" | "floor" | "ceil";

/** Hypotheses only. No policy is verified against Champions hardware yet. */
export function displayPercent(hp: number, maxHp: number, policy: Rounding) {
  if (!Number.isSafeInteger(maxHp) || maxHp < 1 || maxHp > 10000)
    throw new RangeError("Invalid maximum HP");
  if (!Number.isSafeInteger(hp) || hp < 0 || hp > maxHp)
    throw new RangeError("Invalid HP");
  switch (policy) {
    case "half-up":
      return Math.floor((200 * hp + maxHp) / (2 * maxHp));
    case "floor":
      return Math.floor((100 * hp) / maxHp);
    case "ceil":
      return Math.floor((100 * hp + maxHp - 1) / maxHp);
    default:
      throw new RangeError("Unknown rounding policy");
  }
}

export function integerHp(maxHp: number, input: Hp, policy: Rounding) {
  displayPercent(0, maxHp, policy);
  const hp = hpSchema.parse(input);
  const values = [];
  for (let h = 0; h <= maxHp; h++) {
    if (hp.full !== null && hp.full !== (h === maxHp)) continue;
    if (hp.fainted !== null && hp.fainted !== (h === 0)) continue;
    if (
      (hp.kind === "exact" && h === hp.value) ||
      (hp.kind === "lower-bound" && h >= hp.value) ||
      (hp.kind === "approximate" && h >= hp.min && h <= hp.max) ||
      (hp.kind === "rounded-percent" &&
        displayPercent(h, maxHp, policy) === hp.value)
    )
      values.push(h);
  }
  return values;
}

/** A roll counts once if any integer before/after pair explains it. Overkill
 * maps to zero; recovery is not damage. Ambiguous HP pairs are not independent
 * events and must never multiply the mass of a roll.
 */
export function damageLikelihood(
  maxHp: number,
  before: Hp,
  after: Hp,
  outcomes: readonly { damage: number; probability: number }[],
  policy: Rounding,
) {
  const first = integerHp(maxHp, before, policy);
  const last = new Set(integerHp(maxHp, after, policy));
  return outcomes.reduce((mass, roll) => {
    if (
      !Number.isSafeInteger(roll.damage) ||
      roll.damage < 0 ||
      !Number.isFinite(roll.probability) ||
      roll.probability < 0 ||
      roll.probability > 1
    )
      throw new TypeError("Invalid damage outcome");
    return (
      mass +
      (first.some((h) => last.has(Math.max(0, h - roll.damage)))
        ? roll.probability
        : 0)
    );
  }, 0);
}

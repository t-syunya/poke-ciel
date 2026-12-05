import { calculateDamage as conditionalDamage } from "./damage";
import { calculateMoveDistribution } from "./move-distribution";

export type DamageOptions = {
  distribution?: "conditional" | "unconditional" | undefined;
};

/** Explicit distribution selection; omission preserves the conditional API. */
export function calculateDamage(
  master: Parameters<typeof conditionalDamage>[0],
  versions: Parameters<typeof conditionalDamage>[1],
  input: unknown,
  options: DamageOptions = {},
): ReturnType<typeof conditionalDamage> {
  if (options.distribution === "unconditional")
    return calculateMoveDistribution(master, versions, input);
  if (
    options.distribution !== undefined &&
    options.distribution !== "conditional"
  )
    throw new RangeError("Unknown damage distribution mode");
  return conditionalDamage(master, versions, input);
}

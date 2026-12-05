import {
  type CalculationResult,
  type Context,
  contextSchema,
} from "../../domain/src/index";
import { calculateDamage } from "./damage";
import { mixDamageDistribution } from "./distribution";

/** Internal adapter for a host mechanics provider's explicit rates. This is
 * not an accuracy/critical-rate rules engine, and never infers missing rates.
 * A single critical flag cannot describe per-strike critical combinations.
 */
export function calculateUnconditionalDamage(
  master: Parameters<typeof calculateDamage>[0],
  versions: Parameters<typeof calculateDamage>[1],
  input: unknown,
  hitProbability: number,
  criticalGivenHit: number,
): CalculationResult {
  for (const probability of [hitProbability, criticalGivenHit]) {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1)
      throw new RangeError("Invalid hit or conditional critical probability");
  }
  // Validate the original input before replacing the branch flag. In
  // particular, an invalid critical value must not become a valid context.
  let context: Context;
  try {
    context = contextSchema.parse(input);
  } catch {
    return calculateDamage(master, versions, input);
  }
  const normal = calculateDamage(master, versions, {
    ...context,
    critical: false,
  });
  if (normal.status === "unsupported") return normal;
  const critical = calculateDamage(master, versions, {
    ...context,
    critical: true,
  });
  // Validate both branches even when a supplied rate gives one zero weight.
  // Otherwise an unsupported mechanic could silently become a numeric result.
  if (critical.status === "unsupported") return critical;
  const mixed = mixDamageDistribution(
    normal.distribution,
    critical.distribution,
    hitProbability,
    criticalGivenHit,
  );
  return {
    status: "partial",
    versions: normal.versions,
    verified: false,
    distribution: mixed.distribution,
    assumptions: [
      ...new Set([
        ...(normal.status === "partial" ? normal.assumptions : []).filter(
          (a) => !a.startsWith("Conditioned on"),
        ),
        ...(critical.status === "partial" ? critical.assumptions : []).filter(
          (a) => !a.startsWith("Conditioned on"),
        ),
        ...mixed.assumptions,
        "The input critical flag is replaced by the explicit conditional critical probability",
      ]),
    ],
    warnings: [
      ...new Set([
        "Explicit rates are host-supplied; mechanics are not hardware-verified",
        ...(normal.status === "partial" ? normal.warnings : []),
        ...(critical.status === "partial" ? critical.warnings : []),
      ]),
    ],
  };
}

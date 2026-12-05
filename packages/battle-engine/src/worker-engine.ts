import { versionsSchema } from "../../domain/src/index";
import type { calculateDamage } from "./calculation";

/** Internal damage-only binding for production Workers. Keeping the full
 * eight-function host binding out of the entry lets the bundler omit speed,
 * KO and synchronous batch code from Worker startup. */
export function workerEngineFactory(calculate: typeof calculateDamage) {
  return (master: Parameters<typeof calculate>[0], inputVersions: unknown) => {
    const versions = versionsSchema.parse(inputVersions);
    if (master.dataVersion !== versions.dataVersion)
      throw new RangeError("Master version mismatch");
    if (!master.rulesets.some((rule) => rule.id === versions.rulesetId))
      throw new RangeError("Ruleset unavailable in pinned master");
    const snapshot = structuredClone(master);
    return Object.freeze({
      get versions() {
        return { ...versions };
      },
      calculateDamage: (
        context: unknown,
        options?: Parameters<typeof calculate>[3],
      ) => calculate(snapshot, versions, context, options),
    });
  };
}

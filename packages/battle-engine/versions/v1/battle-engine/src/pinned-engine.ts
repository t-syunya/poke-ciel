import { versionsSchema } from "../../domain/src/index";
import { calculateBulk, calculateMatchups, calculateMoves } from "./batch";
import { calculateDamage, type DamageMaster } from "./damage";
import { calculateKOChance } from "./ko";
import { calculateSpeed, type SpeedField } from "./speed";
import { calculateStats, validatePokemon } from "./stats";

/** Internal binding for a host-selected engine and M01-validated master.
 * This does not load, authenticate or select historical engine code.
 */
export function bindPinnedEngine(master: DamageMaster, inputVersions: unknown) {
  const versions = versionsSchema.parse(inputVersions);
  if (master.dataVersion !== versions.dataVersion)
    throw new RangeError("Master version mismatch");
  if (!master.rulesets.some((rule) => rule.id === versions.rulesetId))
    throw new RangeError("Ruleset unavailable in pinned master");
  // Do not retain caller-owned data, including objects passed to callbacks.
  const snapshot = structuredClone(master);
  return Object.freeze({
    get versions() {
      return { ...versions };
    },
    validatePokemon: (build: unknown) =>
      validatePokemon(snapshot, versions.rulesetId, build),
    calculateStats: (build: unknown) =>
      calculateStats(snapshot, versions.rulesetId, build),
    calculateDamage: (context: unknown) =>
      calculateDamage(snapshot, versions, context),
    calculateMoves: (context: unknown, moves: readonly string[]) =>
      calculateMoves(snapshot, versions, context, moves),
    calculateMatchups: (
      contexts: readonly unknown[],
      options?: Parameters<typeof calculateMatchups>[3],
    ) => calculateMatchups(snapshot, versions, contexts, options),
    calculateSpeed: (build: unknown, state: unknown, field: SpeedField) =>
      calculateSpeed(snapshot, versions.rulesetId, build, state, field),
    calculateKOChance,
    calculateBulk: (context: unknown) =>
      calculateBulk(snapshot, versions, context),
  });
}

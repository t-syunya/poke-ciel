import type { DamageMaster } from "../../../packages/battle-engine/src/damage.ts";
import { calculateStats } from "../../../packages/battle-engine/src/stats.ts";
import {
  type Battle,
  battleContext,
  battleSchema,
} from "../../../packages/domain/src/battle.ts";
import {
  ABANDONMENT_MS,
  assertTemporaryEnvelopeLive,
  contextSchema,
  type InferenceResult,
  inferenceResultSchema,
  RETENTION_MS,
  savedInferenceResult,
  type TemporaryEnvelope,
} from "../../../packages/domain/src/index.ts";
import { selectCandidates } from "../../../packages/inference/src/search.ts";
import type { BattleCalculation } from "./battleCalculationModel.ts";

export type InferenceCalculationMode =
  | "most-likely"
  | "likely"
  | "all"
  | "specified";

export function inferenceCalculationVersions(result: InferenceResult) {
  const { rulesetId, dataVersion, engineVersion } = result.versions;
  return { rulesetId, dataVersion, engineVersion };
}

/** Re-arm browser timers when an expiry is beyond the signed 32-bit delay. */
export function watchInferenceCalculationExpiry(
  expiry: number,
  expired: () => void,
  now = Date.now,
  schedule: (callback: () => void, delay: number) => () => void = (
    callback,
    delay,
  ) => {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  },
) {
  let cancel = () => {};
  const check = () => {
    const remaining = expiry - now();
    if (remaining <= 0) expired();
    else cancel = schedule(check, Math.min(remaining, 2 ** 31 - 1));
  };
  check();
  return () => cancel();
}

export function inferenceCalculationExpiry(
  envelope: TemporaryEnvelope,
  result: InferenceResult,
) {
  const payload = envelope.payload;
  return Math.min(
    (envelope.finishedAt ?? envelope.lastAcceptedEditAt + ABANDONMENT_MS) +
      RETENTION_MS,
    payload && "expiresAt" in payload ? Date.parse(payload.expiresAt) : 0,
    Date.parse(result.expiresAt),
  );
}

/** Explicit, view-only substitution into the observed calculation context.
 * The envelope must still be authoritative; no result is written to it. */
export function inferenceCalculations(
  input: TemporaryEnvelope,
  value: InferenceResult,
  mode: InferenceCalculationMode,
  specifiedId: string | undefined,
  now: number,
  latest?: Battle,
  master?: DamageMaster,
): BattleCalculation[] {
  const envelope = assertTemporaryEnvelopeLive(input, input.ownerId, now);
  const observation = envelope.payload;
  const result = inferenceResultSchema.parse(value);
  const saved =
    observation && "eventId" in observation
      ? observation.savedInference
      : undefined;
  const savedResult = saved ? savedInferenceResult(saved) : undefined;
  // The envelope parser checks saved.source against the observation original.
  // Match the complete saved result, including its hash, before allowing the
  // single revision increment caused by attaching that cache.
  const matchesRevision =
    savedResult && JSON.stringify(savedResult) === JSON.stringify(result)
      ? envelope.revision === savedResult.revision + 1
      : result.revision === envelope.revision;
  if (
    !observation ||
    !("eventId" in observation) ||
    result.targetPokemonId !== observation.targetPokemonId ||
    !matchesRevision ||
    inferenceCalculationExpiry(envelope, result) <= now ||
    Date.parse(result.calculatedAt) > now ||
    (observation.enabled && !result.observationIds.includes(observation.id)) ||
    Object.entries(observation.context.versions).some(
      ([key, version]) =>
        result.versions[key as keyof typeof result.versions] !== version,
    )
  )
    throw new TypeError("Stale or mismatched inference calculation");
  const context = observation.context;
  const attacker = context.attacker.id === result.targetPokemonId;
  const defender = context.defender.id === result.targetPokemonId;
  if (attacker === defender) throw new TypeError("Ambiguous target role");
  const target = attacker ? context.attacker : context.defender;
  const battle = latest === undefined ? undefined : battleSchema.parse(latest);
  if (
    battle &&
    (battle.id !== envelope.battleId ||
      battle.status === "finished" ||
      Object.entries(context.versions).some(
        ([key, version]) =>
          battle.versions[key as keyof typeof battle.versions] !== version,
      ))
  )
    throw new TypeError("Stale or mismatched battle calculation");
  const candidates = selectCandidates(result, mode, specifiedId);
  if (mode === "specified" && candidates.length !== 1)
    throw new TypeError("Select an available candidate");
  return candidates.map(({ build }) => {
    if (build.speciesId !== target.speciesId)
      throw new TypeError("Candidate species mismatch");
    if (battle) {
      if (!master || master.dataVersion !== battle.versions.dataVersion)
        throw new TypeError("Catalog version mismatch");
      const members = [...battle.own, ...battle.opponent];
      const counterpart = attacker ? context.defender : context.attacker;
      const current = members.find((row) => row?.id === counterpart.id);
      if (!current || current.speciesId !== counterpart.speciesId)
        throw new TypeError("Counterpart unavailable");
      const assumption = current.startBuild ?? counterpart;
      const compared = contextSchema.parse({
        ...battleContext(battle, context.attacker.id, context.defender.id, {
          attacker: attacker ? build : assumption,
          defender: attacker ? assumption : build,
          moveId: context.moveId,
          critical: context.critical === true,
        }),
        critical: context.critical,
      });
      for (const position of ["attacker", "defender"] as const) {
        const comparedBuild = compared[position];
        const stats = calculateStats(
          master,
          battle.versions.rulesetId,
          comparedBuild,
        );
        const maxHp = battle.latest?.pokemon.find(
          (row) => row.pokemonId === comparedBuild.id,
        )?.maxHp;
        if (
          maxHp != null &&
          stats.status === "success" &&
          maxHp !== stats.stats.hp
        )
          throw new TypeError(
            `${battle.own.some((row) => row?.id === comparedBuild.id) ? "自分" : "相手"}の入力最大HP ${maxHp} と計算用構築の最大HP ${stats.stats.hp} が一致しません。最大HPまたは計算用構築を修正してください。`,
          );
      }
      return {
        side: battle.own.some((row) => row?.id === context.attacker.id)
          ? "own"
          : "opponent",
        moveId: compared.moveId,
        critical: compared.critical === true,
        context: compared,
      };
    }
    return {
      side: attacker ? "own" : "opponent",
      moveId: context.moveId,
      critical: context.critical === true,
      // Preserve all observed conditions, including consumed items and HP.
      context: contextSchema.parse({
        ...context,
        ...(attacker ? { attacker: build } : { defender: build }),
      }),
    };
  });
}

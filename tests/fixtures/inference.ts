import {
  type Build,
  buildSchema,
  type Observation,
  observationSchema,
  type RevealedInfo,
  revealedInfoSchema,
} from "../../packages/domain/src/index";
import catalog from "./m04-catalog.json";

const defaultCandidate = buildSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000001",
  speciesId: "alpha",
  level: 50,
  stats: { hp: 155, atk: 100, def: 100, spa: 100, spd: 100, spe: 100 },
  natureId: "hardy",
  statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  abilityId: "pressure",
  itemId: null,
  moves: ["tackle"],
});

export function createSyntheticInference(
  options: {
    now?: number;
    battleId?: string;
    dataVersion?: string;
    candidate?: Build;
    attackerAbilityId?: Build["abilityId"];
    verified?: boolean;
    expiresAt?: string;
  } = {},
): { observation: Observation; revealedInfo: RevealedInfo; statistics: null } {
  const dataVersion = options.dataVersion ?? catalog.dataVersion;
  if (dataVersion !== catalog.dataVersion)
    throw new TypeError("Unsupported synthetic inference dataVersion");
  const now = options.now ?? Date.now();
  const battleId = options.battleId ?? "11111111-1111-4111-8111-111111111111";
  const candidate = options.candidate ?? defaultCandidate;
  const attackerAbilityId =
    options.attackerAbilityId === undefined
      ? candidate.abilityId
      : options.attackerAbilityId;
  const attackerState = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: attackerAbilityId,
    itemId: null,
  };
  const defenderState = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: "pressure",
    itemId: null,
  };
  const screens = { reflect: false, lightScreen: false, auroraVeil: false };
  const observation = observationSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: battleId,
    battleId,
    targetPokemonId: candidate.id,
    eventId: battleId,
    type: "damage",
    payload: {
      before: { kind: "exact", value: 100, full: null, fainted: null },
      after: { kind: "exact", value: 50, full: null, fainted: null },
    },
    context: {
      versions: {
        rulesetId: "synthetic",
        dataVersion,
        engineVersion: "m02-v2",
      },
      attacker: {
        ...candidate,
        speciesId: "alpha",
        moves: ["tackle"],
        abilityId: attackerAbilityId,
      },
      defender: {
        ...candidate,
        id: battleId,
        speciesId: "beta",
        abilityId: "pressure",
        moves: ["tackle"],
      },
      attackerState,
      defenderState,
      moveId: "tackle",
      weather: "none",
      terrain: "none",
      attackerScreens: screens,
      defenderScreens: screens,
      critical: false,
    },
    reliability: options.verified === true ? "verified" : "unverified",
    enabled: true,
    expiresAt: options.expiresAt ?? new Date(now + 600_000).toISOString(),
  });
  const revealedInfo = revealedInfoSchema.parse({
    schemaVersion: 1,
    revision: 0,
    pokemonId: observation.targetPokemonId,
    moves: ["tackle"],
    abilityId: attackerAbilityId,
    itemId: { kind: "unknown" },
  });
  return { observation, revealedInfo, statistics: null };
}

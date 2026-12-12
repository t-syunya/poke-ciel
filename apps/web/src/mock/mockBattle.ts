import {
  type Battle,
  battleSchema,
} from "../../../../packages/domain/src/battle";
import { buildSchema, uuidSchema } from "../../../../packages/domain/src/index";
import {
  MOCK_DATA_VERSION,
  MOCK_ENGINE_VERSION,
  MOCK_OPPONENT_PARTY,
  MOCK_OWN_PARTY,
  MOCK_RULESET,
  type MockSpecies,
  statPointsFor,
} from "./mockCatalog";

/** Deterministic UUIDs keep mock snapshots stable for tests and resets. */
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const mockBattleId = id(1);
export const mockPartyId = id(2);

export const mockOwnMemberId = (index: number) =>
  uuidSchema.parse(id(101 + index));
export const mockOpponentMemberId = (index: number) =>
  uuidSchema.parse(id(301 + index));

const zeroStats = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

function buildFor(species: MockSpecies, buildId: string) {
  return buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: buildId,
    speciesId: species.id,
    level: 50,
    stats: { ...zeroStats },
    statPoints: statPointsFor(species),
    natureId: "hardy",
    abilityId: species.ability,
    itemId: null,
    moves: [...species.moves],
  });
}

function member(
  species: MockSpecies,
  memberId: string,
  startBuild: ReturnType<typeof buildFor> | null,
) {
  return {
    id: memberId,
    speciesId: species.id,
    startBuild,
    selection: { status: "unknown" as const, order: null },
    revealed: {
      schemaVersion: 1 as const,
      revision: 0,
      pokemonId: memberId,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" as const },
    },
  };
}

function initialState(pokemonId: string) {
  return {
    pokemonId,
    maxHp: null,
    state: {
      currentHp: {
        kind: "rounded-percent" as const,
        value: 100,
        full: true,
        fainted: false,
      },
      ranks: {
        atk: null,
        def: null,
        spa: null,
        spd: null,
        spe: null,
        accuracy: null,
        evasion: null,
      },
      status: null,
      abilityId: null,
      itemId: { kind: "unknown" as const },
    },
  };
}

/** A complete, valid active battle with no persistence and no network data. */
export function createMockBattle(): Battle {
  const own = MOCK_OWN_PARTY.map((species, index) =>
    member(species, mockOwnMemberId(index), buildFor(species, id(201 + index))),
  );
  const opponent = MOCK_OPPONENT_PARTY.map((species, index) =>
    member(species, mockOpponentMemberId(index), null),
  );
  return battleSchema.parse({
    schemaVersion: 1,
    kind: "battle",
    id: mockBattleId,
    revision: 0,
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "active",
    versions: {
      rulesetId: MOCK_RULESET,
      dataVersion: MOCK_DATA_VERSION,
      engineVersion: MOCK_ENGINE_VERSION,
    },
    partyId: mockPartyId,
    partyRevision: 0,
    own,
    opponent,
    latest: {
      activeSlots: {
        own: [mockOwnMemberId(0)],
        opponent: [mockOpponentMemberId(0)],
      },
      pokemon: [...own, ...opponent].map((slot) => initialState(slot.id)),
      weather: null,
      terrain: null,
      screens: {
        own: { reflect: null, lightScreen: null, auroraVeil: null },
        opponent: { reflect: null, lightScreen: null, auroraVeil: null },
      },
    },
    result: null,
  });
}

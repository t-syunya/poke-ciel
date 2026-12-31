import individual from "../../../../tests/fixtures/domain/individual-v1.json" with {
  type: "json",
};

const versions = {
  rulesetId: "synthetic",
  dataVersion: "m04-synthetic",
  engineVersion: "m02-v2",
};
const ownId = "00000000-0000-4000-8000-000000000103";
const opponentId = "00000000-0000-4000-8000-000000000104";
const missingSlots = Array(5).fill(null);
const unknownState = () => ({
  currentHp: null,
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
  itemId: { kind: "unknown" },
});

function member(id, speciesId, startBuild) {
  return {
    id,
    speciesId,
    startBuild,
    selection: { status: "unknown", order: null },
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: id,
      moves: ["tackle", "bodyslam"],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}

export default [
  {
    schemaVersion: 1,
    kind: "battle",
    id: "00000000-0000-4000-8000-000000000101",
    revision: 0,
    startedAt: "2026-12-30T09:00:00.000Z",
    status: "active",
    versions,
    partyId: "00000000-0000-4000-8000-000000000102",
    partyRevision: 0,
    own: [
      {
        ...member(ownId, "alpha", individual.build),
        selection: { status: "selected", order: 1 },
      },
      ...missingSlots,
    ],
    opponent: [member(opponentId, "beta", null), ...missingSlots],
    latest: {
      activeSlots: { own: [ownId], opponent: [opponentId] },
      pokemon: [ownId, opponentId].map((pokemonId) => ({
        pokemonId,
        maxHp: null,
        state: unknownState(),
      })),
      weather: null,
      terrain: null,
      screens: {
        own: { reflect: null, lightScreen: null, auroraVeil: null },
        opponent: { reflect: null, lightScreen: null, auroraVeil: null },
      },
    },
    result: null,
  },
];

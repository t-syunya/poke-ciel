import individual from "../../../../tests/fixtures/domain/individual-v1.json" with {
  type: "json",
};

const versions = () => ({
  rulesetId: "synthetic",
  dataVersion: "m04-synthetic",
  engineVersion: "m02-v2",
});
const state = (value) => ({
  currentHp:
    value === null
      ? null
      : {
          kind: "exact",
          value,
          full: value === 155,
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
  itemId: { kind: "unknown" },
});

function member(id, speciesId, startBuild) {
  return {
    id,
    speciesId,
    startBuild: startBuild === null ? null : structuredClone(startBuild),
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

function battle({ id, partyId, ownId, opponentId, status, ownHp, opponentHp }) {
  const own = member(ownId, "garchomp", {
    ...individual.build,
    speciesId: "garchomp",
  });
  const opponent = member(opponentId, "rotomwash", null);
  if (status === "active") {
    own.selection = { status: "selected", order: 1 };
    opponent.selection = { status: "selected", order: 1 };
  }
  return {
    schemaVersion: 1,
    kind: "battle",
    id,
    revision: 0,
    startedAt: "2026-12-30T09:00:00.000Z",
    status,
    versions: versions(),
    partyId,
    partyRevision: 0,
    own: [own, ...Array(5).fill(null)],
    opponent: [opponent, ...Array(5).fill(null)],
    latest: {
      activeSlots:
        status === "active"
          ? { own: [ownId], opponent: [opponentId] }
          : { own: [], opponent: [] },
      pokemon: [
        {
          pokemonId: ownId,
          maxHp: ownHp === null ? null : 155,
          state: state(ownHp),
        },
        {
          pokemonId: opponentId,
          maxHp: opponentHp === null ? null : 155,
          state: state(opponentHp),
        },
      ],
      weather: null,
      terrain: null,
      screens: {
        own: { reflect: null, lightScreen: null, auroraVeil: null },
        opponent: { reflect: null, lightScreen: null, auroraVeil: null },
      },
    },
    result: null,
  };
}

export default [
  battle({
    id: "00000000-0000-4000-8000-000000000101",
    partyId: "00000000-0000-4000-8000-000000000102",
    ownId: "00000000-0000-4000-8000-000000000103",
    opponentId: "00000000-0000-4000-8000-000000000104",
    status: "active",
    ownHp: 155,
    opponentHp: 155,
  }),
  battle({
    id: "00000000-0000-4000-8000-000000000201",
    partyId: "00000000-0000-4000-8000-000000000202",
    ownId: "00000000-0000-4000-8000-000000000203",
    opponentId: "00000000-0000-4000-8000-000000000204",
    status: "preparing",
    ownHp: null,
    opponentHp: null,
  }),
  battle({
    id: "00000000-0000-4000-8000-000000000301",
    partyId: "00000000-0000-4000-8000-000000000302",
    ownId: "00000000-0000-4000-8000-000000000303",
    opponentId: "00000000-0000-4000-8000-000000000304",
    status: "active",
    ownHp: 31,
    opponentHp: 47,
  }),
];

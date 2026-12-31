import individual from "../../../../tests/fixtures/domain/individual-v1.json" with {
  type: "json",
};

const versions = () => ({
  rulesetId: "syntheticdemo",
  dataVersion: "m04-synthetic",
  engineVersion: "m02-v2",
});
const uuid = (value) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const ownSpecies = [
  "garchomp",
  "rotomwash",
  "garchomp",
  "rotomwash",
  "garchomp",
  "rotomwash",
];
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

function ownParty(scene) {
  return ownSpecies.map((speciesId, index) => {
    const build = structuredClone(individual.build);
    build.id = uuid(900 + scene * 10 + index);
    build.speciesId = speciesId;
    if (index > 0) build.itemId = null;
    return member(
      uuid(scene * 100 + (index === 0 ? 3 : index + 110)),
      speciesId,
      build,
    );
  });
}

function battle({
  id,
  partyId,
  scene,
  opponentId,
  status,
  ownHp,
  opponentHp,
  switchTargets = false,
}) {
  const own = ownParty(scene);
  const firstOwn = own[0];
  const opponent = member(opponentId, "rotomwash", null);
  if (status === "active") {
    firstOwn.selection = { status: "selected", order: 1 };
    opponent.selection = { status: "selected", order: 1 };
  }
  const opponentMembers = [opponent];
  const pokemon = [
    {
      pokemonId: firstOwn.id,
      maxHp: ownHp === null ? null : 155,
      state: state(ownHp),
    },
    {
      pokemonId: opponentId,
      maxHp: opponentHp === null ? null : 155,
      state: state(opponentHp),
    },
  ];
  if (switchTargets) {
    const ownSecondId = "00000000-0000-4000-8000-000000000105";
    const opponentSecondId = "00000000-0000-4000-8000-000000000106";
    const ownSecond = member(ownSecondId, "rotomwash", {
      ...individual.build,
      id: "00000000-0000-4000-8000-000000000007",
      speciesId: "rotomwash",
      itemId: null,
      moves: ["bodyslam"],
      statPoints: {
        hp: 0,
        atk: 30,
        def: 30,
        spa: 0,
        spd: 0,
        spe: 0,
      },
    });
    ownSecond.revealed.moves = ["bodyslam"];
    const opponentSecond = member(opponentSecondId, "garchomp", null);
    opponentSecond.revealed.moves = ["bodyslam"];
    opponentSecond.revealed.itemId = "choiceband";
    own[1] = ownSecond;
    opponentMembers.push(opponentSecond);
    pokemon.push(
      { pokemonId: ownSecondId, maxHp: 155, state: state(155) },
      { pokemonId: opponentSecondId, maxHp: 155, state: state(155) },
    );
  }
  for (const slot of own.slice(switchTargets ? 2 : 1)) {
    pokemon.push({ pokemonId: slot.id, maxHp: null, state: state(null) });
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
    own,
    opponent: [
      ...opponentMembers,
      ...Array(6 - opponentMembers.length).fill(null),
    ],
    latest: {
      activeSlots:
        status === "active"
          ? { own: [firstOwn.id], opponent: [opponentId] }
          : { own: [], opponent: [] },
      pokemon,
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
    scene: 1,
    opponentId: "00000000-0000-4000-8000-000000000104",
    status: "active",
    ownHp: 155,
    opponentHp: 155,
    switchTargets: true,
  }),
  battle({
    id: "00000000-0000-4000-8000-000000000201",
    partyId: "00000000-0000-4000-8000-000000000202",
    scene: 2,
    opponentId: "00000000-0000-4000-8000-000000000204",
    status: "preparing",
    ownHp: null,
    opponentHp: null,
  }),
  battle({
    id: "00000000-0000-4000-8000-000000000301",
    partyId: "00000000-0000-4000-8000-000000000302",
    scene: 3,
    opponentId: "00000000-0000-4000-8000-000000000304",
    status: "active",
    ownHp: 31,
    opponentHp: 47,
  }),
];

import { battleSchema } from "../../packages/domain/src/battle.ts";
import { uuidSchema } from "../../packages/domain/src/index.ts";

const partyId = uuidSchema.parse("00000000-0000-4000-8000-000000000047");
const encounter = [
  "bulbasaur",
  "charizard",
  "mew",
  "pikachu",
  "snorlax",
  "squirtle",
];

function startBuild(speciesId) {
  return {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    speciesId,
    level: 50,
    stats: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: null,
    statPoints: null,
    abilityId: null,
    itemId: null,
    moves: ["synthetic"],
  };
}

function member(speciesId, status = "unknown", own = false) {
  const pokemonId = crypto.randomUUID();
  return {
    id: pokemonId,
    speciesId,
    startBuild: own ? startBuild(speciesId) : null,
    selection: { status, order: null },
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}

function battle(partyRevision, outcome, selections, opponent) {
  const startedAt = "2026-12-06T00:00:00.000Z";
  return battleSchema.parse({
    schemaVersion: 1,
    kind: "battle",
    id: crypto.randomUUID(),
    revision: 0,
    startedAt,
    status: "finished",
    versions: {
      rulesetId: "synthetic",
      dataVersion: "m04-analysis",
      engineVersion: "m02-v2",
    },
    partyId,
    partyRevision,
    own: Array.from({ length: 6 }, (_, index) => {
      const status = selections[index];
      return status ? member(`own${index + 1}`, status, true) : null;
    }),
    opponent: opponent.map((speciesId) =>
      speciesId ? member(speciesId) : null,
    ),
    latest: null,
    result: {
      outcome,
      reason: "",
      tags: ["分析"],
      memo: "分析メモ",
      finishedAt: startedAt,
    },
  });
}

export function historyAnalysisBattles() {
  return [
    battle(0, "win", ["selected", "not-selected"], encounter),
    battle(
      0,
      "loss",
      ["not-selected", "selected"],
      [...encounter.slice(1), encounter[0]],
    ),
    battle(
      1,
      "draw",
      ["selected", "selected"],
      ["mewtwo", "articuno", "zapdos", "moltres", "dragonite", null],
    ),
  ];
}

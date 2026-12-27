import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  battleSchema,
  setOpponent,
} from "../packages/domain/src/battle.ts";
import { type ShowdownId, uuidSchema } from "../packages/domain/src/index.ts";
import { summarizeEncounteredBuilds } from "../packages/history/src/build-outcomes.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";

const id = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
let nextId = 100;
const nextUuid = () => uuidSchema.parse(id(nextId++));
const partyId = uuidSchema.parse("00000000-0000-4000-8000-00000000000a");

expectTypeOf<ReturnType<typeof summarizeEncounteredBuilds>>().toEqualTypeOf<
  { speciesIds: ShowdownId[]; count: number }[]
>();

function battle(opponentSpecies: readonly (string | null)[]): Battle {
  const startedAt = "2026-12-06T00:00:00.000Z";
  return battleSchema.parse({
    schemaVersion: 1,
    kind: "battle",
    id: nextUuid(),
    revision: 0,
    startedAt,
    status: "finished",
    versions: { rulesetId: "test", dataVersion: "test", engineVersion: "test" },
    partyId,
    partyRevision: 0,
    own: Array(6).fill(null),
    opponent: opponentSpecies.map((speciesId) => {
      if (speciesId === null) return null;
      const pokemonId = nextUuid();
      return {
        id: pokemonId,
        speciesId,
        startBuild: null,
        selection: { status: "unknown", order: null },
        revealed: {
          schemaVersion: 1,
          revision: 0,
          pokemonId,
          moves: [],
          abilityId: null,
          itemId: { kind: "unknown" },
        },
      };
    }),
    latest: null,
    result: {
      outcome: "win",
      reason: "",
      memo: "",
      tags: [],
      finishedAt: startedAt,
    },
  });
}

const orderedSpecies = [
  "bulbasaur",
  "charizard",
  "mew",
  "pikachu",
  "snorlax",
  "squirtle",
] as const;
const duplicateSpecies = [
  "bulbasaur",
  "mew",
  "pikachu",
  "pikachu",
  "snorlax",
  "zapdos",
] as const;

it("6枠が揃った遭遇構築を並び違いごとに合算し、重複種族を保持して昇順に並べる", () => {
  const battles = [
    battle(["pikachu", "mew", "pikachu", "zapdos", "bulbasaur", "snorlax"]),
    battle(["mew", "snorlax", "pikachu", "squirtle", "charizard", "bulbasaur"]),
    battle(["pikachu", "bulbasaur", "charizard", "mew", "snorlax", "squirtle"]),
  ];
  assert.deepEqual(summarizeEncounteredBuilds(battles), [
    { speciesIds: [...orderedSpecies], count: 2 },
    { speciesIds: [...duplicateSpecies], count: 1 },
  ]);
});

it("1枠欠損した遭遇構築を集計しない", () => {
  assert.deepEqual(
    summarizeEncounteredBuilds([
      battle(["bulbasaur", "charizard", "mew", "pikachu", "snorlax", null]),
    ]),
    [],
  );
});

it("空入力と未終了の遭遇構築は集計しない", () => {
  const active = [...orderedSpecies].reduce<Battle>(
    (current, speciesId, slot) =>
      setOpponent(current, slot, speciesId, nextUuid()),
    activateBattle(battleResource()),
  );
  assert.deepEqual(summarizeEncounteredBuilds([]), []);
  assert.deepEqual(summarizeEncounteredBuilds([active]), []);
});

it("入力を変更せず、不正な履歴を拒否する", () => {
  const complete = battle([...orderedSpecies]);
  const battles = [complete];
  const original = structuredClone(battles);
  assert.deepEqual(summarizeEncounteredBuilds(battles), [
    { speciesIds: [...orderedSpecies], count: 1 },
  ]);
  assert.deepEqual(battles, original);
  assert.throws(
    () => summarizeEncounteredBuilds([{ ...complete, result: null }]),
    TypeError,
  );
});

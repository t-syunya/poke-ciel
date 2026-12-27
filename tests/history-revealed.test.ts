import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  battleSchema,
  revealBattleInfo,
  setLatestState,
  setOpponent,
} from "../packages/domain/src/battle.ts";
import {
  type ShowdownId,
  showdownIdSchema,
  uuidSchema,
} from "../packages/domain/src/index.ts";
import { summarizeRevealedInfo } from "../packages/history/src/build-outcomes.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";

const id = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
let nextId = 100;
const nextUuid = () => uuidSchema.parse(id(nextId++));
const partyId = uuidSchema.parse("00000000-0000-4000-8000-00000000000a");

type OpponentInput = {
  moves?: readonly string[];
  abilityId?: string | null;
  itemId?: string | { kind: "unknown" } | null;
};

function opponentMember(input: OpponentInput = {}) {
  const pokemonId = nextUuid();
  return {
    id: pokemonId,
    speciesId: "pikachu",
    startBuild: null,
    selection: { status: "unknown" as const, order: null },
    revealed: {
      schemaVersion: 1 as const,
      revision: 0,
      pokemonId,
      moves: [...(input.moves ?? [])],
      abilityId: input.abilityId ?? null,
      itemId:
        input.itemId === undefined
          ? { kind: "unknown" as const }
          : input.itemId,
    },
  };
}

function battle(opponents: readonly (OpponentInput | null)[]): Battle {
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
    opponent: Array.from({ length: 6 }, (_, index) => {
      const opponent = opponents[index];
      return opponent ? opponentMember(opponent) : null;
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

function activeBattleWithEstimates(): Battle {
  const prepared = setOpponent(battleResource(), 0, "pikachu", nextUuid());
  const opponent = prepared.opponent[0];
  assert.ok(opponent);
  const active = activateBattle(
    revealBattleInfo(prepared, {
      schemaVersion: 1,
      revision: 0,
      pokemonId: opponent.id,
      moves: [showdownIdSchema.parse("quickattack")],
      abilityId: showdownIdSchema.parse("lightningrod"),
      itemId: showdownIdSchema.parse("leftovers"),
    }),
  );
  const latest = structuredClone(active.latest);
  assert.ok(latest);
  const row = latest.pokemon.find((value) => value.pokemonId === opponent.id);
  assert.ok(row);
  row.state.abilityId = showdownIdSchema.parse("static");
  row.state.itemId = showdownIdSchema.parse("magnet");
  return setLatestState(active, latest);
}

expectTypeOf<ReturnType<typeof summarizeRevealedInfo>>().toEqualTypeOf<{
  total: number;
  moves: { id: ShowdownId; count: number }[];
  abilities: { id: ShowdownId; count: number }[];
  items: { id: ShowdownId; count: number }[];
  unrecorded: { moves: number; abilities: number; items: number };
  noItem: number;
}>();

it("判明した技・特性・持ち物を集計し、未記録と持ち物なしを区別する", () => {
  const battles = [
    battle([
      {
        moves: ["thunderbolt", "earthquake"],
        abilityId: "static",
        itemId: "magnet",
      },
      {
        moves: ["surf", "thunderbolt"],
        abilityId: "intimidate",
        itemId: null,
      },
      {},
      {
        moves: ["earthquake"],
        abilityId: "levitate",
        itemId: "leftovers",
      },
      {
        moves: ["thunderbolt"],
        abilityId: "static",
        itemId: null,
      },
      null,
    ]),
    battle([
      {
        moves: ["quickattack", "thunderbolt"],
        abilityId: "static",
        itemId: { kind: "unknown" },
      },
      {
        moves: ["thunderbolt"],
        abilityId: "lightningrod",
        itemId: null,
      },
    ]),
  ];
  const original = structuredClone(battles);
  assert.deepEqual(summarizeRevealedInfo(battles), {
    total: 7,
    moves: [
      { id: "earthquake", count: 2 },
      { id: "quickattack", count: 1 },
      { id: "surf", count: 1 },
      { id: "thunderbolt", count: 5 },
    ],
    abilities: [
      { id: "intimidate", count: 1 },
      { id: "levitate", count: 1 },
      { id: "lightningrod", count: 1 },
      { id: "static", count: 3 },
    ],
    items: [
      { id: "leftovers", count: 1 },
      { id: "magnet", count: 1 },
    ],
    unrecorded: { moves: 1, abilities: 1, items: 2 },
    noItem: 3,
  });
  assert.deepEqual(battles, original);
});

it("空入力・相手null枠・未終了・latestの推定値は集計しない", () => {
  const empty = {
    total: 0,
    moves: [],
    abilities: [],
    items: [],
    unrecorded: { moves: 0, abilities: 0, items: 0 },
    noItem: 0,
  };
  assert.deepEqual(summarizeRevealedInfo([]), empty);
  assert.deepEqual(summarizeRevealedInfo([battle([])]), empty);
  assert.deepEqual(summarizeRevealedInfo([activeBattleWithEstimates()]), empty);
});

it("不正な履歴とlatestを持つ終了履歴を拒否する", () => {
  const finished = battle([{ moves: ["quickattack"] }]);
  const active = activeBattleWithEstimates();
  assert.throws(
    () => summarizeRevealedInfo([{ ...finished, result: null }]),
    TypeError,
  );
  assert.throws(
    () => summarizeRevealedInfo([{ ...finished, status: "active" }]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeRevealedInfo([
        {
          ...active,
          status: "finished",
          result: {
            outcome: "win",
            reason: "",
            memo: "",
            tags: [],
            finishedAt: active.startedAt,
          },
        },
      ]),
    TypeError,
  );
});

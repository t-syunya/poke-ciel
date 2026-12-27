import assert from "node:assert/strict";
import { it } from "vitest";
import {
  activateBattle,
  type Battle,
  battleSchema,
  type Selection,
} from "../packages/domain/src/battle.ts";
import { uuidSchema } from "../packages/domain/src/index.ts";
import { summarizeBuildSelections } from "../packages/history/src/build-outcomes.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";
import rawBuild from "./fixtures/domain/build-v1.json";

const id = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
let nextId = 100;
const nextUuid = () => uuidSchema.parse(id(nextId++));
const partyA = uuidSchema.parse("00000000-0000-4000-8000-00000000000a");
const partyB = uuidSchema.parse("00000000-0000-4000-8000-00000000000b");

const selected = (order: number | null = null): Selection => ({
  status: "selected",
  order,
});
const notSelected = (): Selection => ({ status: "not-selected", order: null });
const unknown = (): Selection => ({ status: "unknown", order: null });
const member = (
  slot: number,
  selected: number,
  notSelected: number,
  unknown: number,
  selectionRate: number | null,
) => ({ slot, selected, notSelected, unknown, selectionRate });
const combination = (
  slots: number[],
  count: number,
  selectionRate: number,
) => ({ slots, count, selectionRate });

function battle(
  selections: readonly (Selection | null)[],
  partyId: string = partyA,
  partyRevision = 0,
): Battle {
  const own = Array.from({ length: 6 }, (_, index) => {
    const selection = selections[index] ?? null;
    if (selection === null) return null;
    const memberId = nextUuid();
    return {
      id: memberId,
      speciesId: rawBuild.speciesId,
      startBuild: { ...rawBuild, id: nextUuid() },
      selection,
      revealed: {
        schemaVersion: 1 as const,
        revision: 0,
        pokemonId: memberId,
        moves: [],
        abilityId: null,
        itemId: { kind: "unknown" as const },
      },
    };
  });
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
    partyRevision,
    own,
    opponent: Array(6).fill(null),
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

it("正常混在と部分不明を個体別分母と組合せ分母から区別する", () => {
  const battles = [
    battle([
      selected(2),
      selected(1),
      notSelected(),
      unknown(),
      null,
      selected(),
    ]),
    battle([
      selected(),
      selected(),
      notSelected(),
      notSelected(),
      null,
      selected(),
    ]),
    battle([
      notSelected(),
      selected(),
      notSelected(),
      selected(),
      null,
      selected(),
    ]),
  ];
  assert.deepEqual(summarizeBuildSelections(battles), [
    {
      partyId: partyA,
      partyRevision: 0,
      total: 3,
      known: 2,
      unknown: 1,
      members: [
        member(1, 2, 1, 0, 2 / 3),
        member(2, 3, 0, 0, 1),
        member(3, 0, 3, 0, 0),
        member(4, 1, 1, 1, 1 / 2),
        member(6, 3, 0, 0, 1),
      ],
      combinations: [
        combination([1, 2, 6], 1, 0.5),
        combination([2, 4, 6], 1, 0.5),
      ],
    },
  ]);
});

it("未選出だけの対戦は選出率0と空の選出組合せに数える", () => {
  const battles = [
    battle([notSelected(), notSelected()]),
    battle([notSelected(), notSelected()]),
  ];
  assert.deepEqual(summarizeBuildSelections(battles), [
    {
      partyId: partyA,
      partyRevision: 0,
      total: 2,
      known: 2,
      unknown: 0,
      members: [member(1, 0, 2, 0, 0), member(2, 0, 2, 0, 0)],
      combinations: [combination([], 2, 1)],
    },
  ]);
});

it("不明だけの対戦と自分の枠がすべてnullの対戦は組合せを作らない", () => {
  const unknownBattle = battle(Array.from({ length: 6 }, unknown));
  const emptyBattle = battle([], partyB);
  assert.deepEqual(summarizeBuildSelections([unknownBattle, emptyBattle]), [
    {
      partyId: partyA,
      partyRevision: 0,
      total: 1,
      known: 0,
      unknown: 1,
      members: Array.from({ length: 6 }, (_, index) =>
        member(index + 1, 0, 0, 1, null),
      ),
      combinations: [],
    },
    {
      partyId: partyB,
      partyRevision: 0,
      total: 1,
      known: 0,
      unknown: 1,
      members: [],
      combinations: [],
    },
  ]);
});

it("選出順が異なっても同じ組合せへ統合し、枠と組合せを昇順に並べる", () => {
  const battles = [
    battle([null, null, selected()]),
    battle([selected(2), null, selected(1)]),
    battle([selected(1), null, selected(2)]),
    battle([selected(), null, selected()]),
  ];
  assert.deepEqual(summarizeBuildSelections(battles), [
    {
      partyId: partyA,
      partyRevision: 0,
      total: 4,
      known: 4,
      unknown: 0,
      members: [member(1, 3, 0, 0, 1), member(3, 4, 0, 0, 1)],
      combinations: [combination([1, 3], 3, 3 / 4), combination([3], 1, 1 / 4)],
    },
  ]);
});

it("構築IDの大小文字を同一視し、版と別構築を分離して並べる", () => {
  const battles = [
    battle([selected()], partyB),
    battle([selected()], partyA, 1),
    battle([selected()], partyA.toUpperCase()),
    battle([selected()], partyA),
  ];
  assert.deepEqual(
    summarizeBuildSelections(battles).map(
      ({ partyId, partyRevision, total }) => ({
        partyId,
        partyRevision,
        total,
      }),
    ),
    [
      { partyId: partyA, partyRevision: 0, total: 2 },
      { partyId: partyA, partyRevision: 1, total: 1 },
      { partyId: partyB, partyRevision: 0, total: 1 },
    ],
  );
});

it("未終了と空入力を集計しない", () => {
  assert.deepEqual(summarizeBuildSelections([]), []);
  assert.deepEqual(
    summarizeBuildSelections([
      battleResource(),
      activateBattle(battleResource()),
    ]),
    [],
  );
});

it("入力を変更せず、不正な履歴を拒否する", () => {
  const finished = battle([selected()]);
  const battles = [finished];
  const original = structuredClone(battles);
  assert.equal(summarizeBuildSelections(battles)[0]?.known, 1);
  assert.deepEqual(battles, original);
  assert.throws(
    () => summarizeBuildSelections([{ ...finished, result: null }]),
    TypeError,
  );
});

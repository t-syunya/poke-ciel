import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  battleSchema,
} from "../packages/domain/src/battle.ts";
import {
  buildHistoryExport,
  exportHistoryJson,
} from "../packages/history/src/export-json.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";

type HistoryExport = {
  schemaVersion: 1;
  kind: "history-export";
  battles: Battle[];
};

expectTypeOf<
  ReturnType<typeof buildHistoryExport>
>().toEqualTypeOf<HistoryExport>();
expectTypeOf<ReturnType<typeof exportHistoryJson>>().toEqualTypeOf<string>();

const uuid = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const versions = {
  rulesetId: "champions-single",
  dataVersion: "2026-12",
  engineVersion: "m02-v2",
};
const richResult: NonNullable<Battle["result"]> = {
  outcome: "win",
  reason: "相手の交代読み",
  tags: ["初戦", "接戦"],
  memo: "メモ\n改行",
  finishedAt: "2026-12-06T00:10:00.000Z",
};
const rich = battleSchema.parse({
  schemaVersion: 1,
  kind: "battle",
  id: uuid(101),
  revision: 9,
  startedAt: "2026-12-06T00:10:00.000Z",
  status: "finished",
  versions,
  partyId: uuid(10),
  partyRevision: 5,
  own: [
    {
      id: uuid(1101),
      speciesId: "pikachu",
      startBuild: {
        schemaVersion: 1,
        revision: 7,
        id: uuid(2101),
        speciesId: "pikachu",
        level: 50,
        stats: { hp: 171, atk: 111, def: 116, spa: 121, spd: 116, spe: 156 },
        natureId: "timid",
        statPoints: { hp: 4, atk: 0, def: 0, spa: 32, spd: 0, spe: 30 },
        abilityId: "static",
        itemId: "lightball",
        moves: ["thunderbolt", "voltswitch"],
      },
      selection: { status: "unknown", order: null },
      revealed: {
        schemaVersion: 1,
        revision: 3,
        pokemonId: uuid(1101),
        moves: [],
        abilityId: null,
        itemId: { kind: "unknown" },
      },
    },
    null,
    null,
    null,
    null,
    null,
  ],
  opponent: [
    {
      id: uuid(3101),
      speciesId: "ditto",
      startBuild: null,
      selection: { status: "selected", order: 1 },
      revealed: {
        schemaVersion: 1,
        revision: 4,
        pokemonId: uuid(3101),
        moves: ["transform"],
        abilityId: "imposter",
        itemId: "choicescarf",
      },
    },
    null,
    null,
    null,
    null,
    null,
  ],
  latest: null,
  result: richResult,
});
const tieBefore = battleSchema.parse({ ...rich, id: uuid(100) });
const older = battleSchema.parse({
  ...rich,
  id: uuid(200),
  startedAt: "2026-12-05T23:59:59.999Z",
  result: {
    ...richResult,
    outcome: "unknown",
    reason: "",
    tags: [],
    memo: "",
    finishedAt: "2026-12-05T23:59:59.999Z",
  },
});
const preparing = battleResource();
const active = activateBattle(battleResource());
const rows = [older, rich, preparing, tieBefore, active];

it("終了済みだけを開始日時降順・同日時はID昇順で出力し、空入力では空配列を返す", () => {
  assert.deepEqual(buildHistoryExport([]), {
    schemaVersion: 1,
    kind: "history-export",
    battles: [],
  });
  assert.deepEqual(buildHistoryExport(rows), {
    schemaVersion: 1,
    kind: "history-export",
    battles: [tieBefore, rich, older],
  });
});

it("版・参照・未判明値・判明情報・結果・タグ・メモをJSON往復後も保持し、入力を変更しない", () => {
  const original = structuredClone(rows);
  const output = buildHistoryExport(rows);
  const parsed = JSON.parse(exportHistoryJson(rows)) as unknown;

  assert.deepEqual(parsed, output);
  assert.deepEqual(output.battles, [tieBefore, rich, older]);
  const exported = output.battles[1];
  assert.ok(exported);
  assert.deepEqual(exported.versions, versions);
  assert.equal(exported.partyId, uuid(10));
  assert.equal(exported.partyRevision, 5);
  assert.equal(exported.own[0]?.id, uuid(1101));
  assert.equal(exported.own[0]?.startBuild?.id, uuid(2101));
  assert.equal(exported.own[0]?.selection.status, "unknown");
  assert.deepEqual(exported.own[0]?.revealed, {
    schemaVersion: 1,
    revision: 3,
    pokemonId: uuid(1101),
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  });
  assert.equal(exported.own[1], null);
  assert.equal(exported.opponent[0]?.startBuild, null);
  assert.equal(exported.opponent[0]?.selection.status, "selected");
  assert.equal(exported.opponent[0]?.selection.order, 1);
  assert.deepEqual(exported.opponent[0]?.revealed, {
    schemaVersion: 1,
    revision: 4,
    pokemonId: uuid(3101),
    moves: ["transform"],
    abilityId: "imposter",
    itemId: "choicescarf",
  });
  assert.deepEqual(exported.result, richResult);
  assert.deepEqual(rows, original);

  exported.result?.tags.push("変更");
  assert.deepEqual(rows, original);
});

it("トップレベルとネストに付加された一時推定・他人情報相当のフィールドを出力しない", () => {
  const temporary = {
    ownerId: "another-owner",
    savedInference: { status: "ready", candidates: [{ speciesId: "mew" }] },
    observations: [{ pokemonId: uuid(9001), state: { hp: 1 } }],
    virtual: { activeSlots: { own: [], opponent: [] } },
    inference: { result: "inferred" },
  };
  const decorate = (member: Battle["own"][number]) =>
    member
      ? {
          ...member,
          ...temporary,
          selection: { ...member.selection, ...temporary },
          revealed: {
            ...member.revealed,
            ...temporary,
            itemId:
              member.revealed.itemId &&
              typeof member.revealed.itemId === "object"
                ? { ...member.revealed.itemId, ...temporary }
                : member.revealed.itemId,
          },
          startBuild: member.startBuild
            ? {
                ...member.startBuild,
                ...temporary,
                stats: { ...member.startBuild.stats, ...temporary },
                statPoints: member.startBuild.statPoints
                  ? { ...member.startBuild.statPoints, ...temporary }
                  : null,
              }
            : null,
        }
      : null;
  const augmented = {
    ...rich,
    ...temporary,
    versions: { ...rich.versions, ...temporary },
    own: rich.own.map(decorate),
    opponent: rich.opponent.map(decorate),
    result: rich.result ? { ...rich.result, ...temporary } : null,
  } as unknown as Battle;

  const output = buildHistoryExport([augmented]);

  assert.deepEqual(output.battles, [rich]);
  assert.doesNotMatch(
    JSON.stringify(output),
    /ownerId|savedInference|observations|virtual|inference/,
  );
});

it("不正な保存契約を拒否する", () => {
  const missingPartyId = structuredClone(rich);
  delete (missingPartyId as unknown as Record<string, unknown>).partyId;
  const missingPartyRevision = structuredClone(rich);
  delete (missingPartyRevision as unknown as Record<string, unknown>)
    .partyRevision;
  const missingMemberId = structuredClone(rich);
  delete (missingMemberId.opponent[0] as unknown as Record<string, unknown>).id;
  const missingBuildId = structuredClone(rich);
  delete (
    missingBuildId.own[0]?.startBuild as unknown as Record<string, unknown>
  ).id;
  const missingStartBuild = structuredClone(rich);
  const ownMember = missingStartBuild.own[0];
  if (ownMember) ownMember.startBuild = null;
  const missingVersion = structuredClone(rich);
  delete (missingVersion.versions as unknown as Record<string, unknown>)
    .engineVersion;
  const emptyVersion = structuredClone(rich);
  (emptyVersion.versions as { engineVersion: string }).engineVersion = "";
  const finishedWithLatest: Battle = {
    ...active,
    status: "finished",
    result: richResult,
  };

  for (const invalid of [
    { ...rich, result: null },
    finishedWithLatest,
    missingPartyId,
    missingPartyRevision,
    missingMemberId,
    missingBuildId,
    missingStartBuild,
    missingVersion,
    emptyVersion,
  ]) {
    assert.throws(() => buildHistoryExport([invalid]), TypeError);
    assert.throws(() => exportHistoryJson([invalid]), TypeError);
  }
});

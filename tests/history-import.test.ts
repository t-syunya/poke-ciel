import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  battleSchema,
  finishBattle,
  setOpponent,
} from "../packages/domain/src/battle.ts";
import {
  buildHistoryExport,
  exportHistoryJson,
  type HistoryExport,
} from "../packages/history/src/export-json.ts";
import {
  HISTORY_JSON_MAX_BYTES,
  parseHistoryJson,
} from "../packages/history/src/import-json.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";

expectTypeOf<
  ReturnType<typeof parseHistoryJson>
>().toEqualTypeOf<HistoryExport>();

const uuid = (value: number) =>
  `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const richBuild = {
  schemaVersion: 1,
  revision: 7,
  id: uuid(0x501),
  speciesId: "pikachu",
  level: 50,
  stats: { hp: 171, atk: 111, def: 116, spa: 121, spd: 116, spe: 156 },
  natureId: "timid",
  statPoints: { hp: 4, atk: 0, def: 0, spa: 32, spd: 0, spe: 30 },
  abilityId: "static",
  itemId: "lightball",
  moves: ["thunderbolt", "voltswitch"],
};
const finishedResult: NonNullable<Battle["result"]> = {
  outcome: "win",
  reason: "相手の交代読み",
  tags: ["初戦", "接戦"],
  memo: "メモ\n改行",
  finishedAt: "2026-12-06T00:10:00.000Z",
};

function finishedBattle(
  id: string,
  startedAt: string,
  memo = finishedResult.memo,
): Battle {
  const seed = battleSchema.parse({
    ...battleResource(),
    id,
    partyId: uuid(1),
    startedAt,
  });
  const withOpponent = setOpponent(seed, 0, "pikachu", uuid(0x401));
  const opponent = withOpponent.opponent[0];
  assert.ok(opponent);
  const prepared = battleSchema.parse({
    ...withOpponent,
    own: [{ ...opponent, startBuild: richBuild }, null, null, null, null, null],
    opponent: Array(6).fill(null),
  });
  return finishBattle(prepared, { ...finishedResult, memo });
}

const tieBefore = finishedBattle(uuid(0x10a), finishedResult.finishedAt);
const tieAfter = finishedBattle(uuid(0x10b), finishedResult.finishedAt);
const older = finishedBattle(uuid(0x20a), "2026-12-05T23:59:59.999Z");
const rows = [older, tieAfter, tieBefore];
const originalRows = structuredClone(rows);
const expected = buildHistoryExport(rows);
const exportText = exportHistoryJson(rows);

function rejectWithoutMutation(input: unknown): void {
  const rowsBefore = structuredClone(rows);
  const expectedBefore = structuredClone(expected);
  const inputBefore =
    typeof input === "object" && input !== null
      ? structuredClone(input)
      : input;
  assert.throws(() => parseHistoryJson(input as string));
  assert.deepEqual(rows, rowsBefore);
  assert.deepEqual(expected, expectedBefore);
  assert.deepEqual(input, inputBefore);
}

const remove = Symbol("remove");
function mutateJson(
  path: readonly (string | number)[],
  key: string,
  value: unknown = remove,
): string {
  const root = structuredClone(expected) as unknown as Record<string, unknown>;
  let current: unknown = root;
  for (const segment of path) {
    current =
      typeof segment === "number"
        ? (current as unknown[])[segment]
        : (current as Record<string, unknown>)[segment];
  }
  assert.ok(current !== null && typeof current === "object");
  assert.ok(!Array.isArray(current));
  const target = current as Record<string, unknown>;
  if (value === remove) delete target[key];
  else target[key] = value;
  return JSON.stringify(root);
}

function injectAfter(text: string, anchor: string, addition: string): string {
  assert.ok(text.includes(anchor));
  return text.replace(anchor, `${anchor},${addition}`);
}

const battlePath = ["battles", 0] as const;
const memberPath = [...battlePath, "own", 0] as const;
const buildPath = [...memberPath, "startBuild"] as const;
const revealedPath = [...memberPath, "revealed"] as const;
const versionsPath = [...battlePath, "versions"] as const;
const selectionPath = [...memberPath, "selection"] as const;
const statsPath = [...buildPath, "stats"] as const;
const resultPath = [...battlePath, "result"] as const;

it("公開契約を固定する", () => {
  assert.equal(HISTORY_JSON_MAX_BYTES, 1_048_576);
});

it("書き出しを等価復元し、空配列と開始日時・ID順の正規化を受理する", () => {
  const buildJson = JSON.stringify(buildHistoryExport(rows));
  assert.deepEqual(parseHistoryJson(exportText), expected);
  assert.deepEqual(parseHistoryJson(buildJson), expected);
  assert.deepEqual(
    parseHistoryJson(
      JSON.stringify({
        schemaVersion: 1,
        kind: "history-export",
        battles: rows,
      }),
    ),
    expected,
  );
  assert.deepEqual(parseHistoryJson(exportHistoryJson([])), {
    schemaVersion: 1,
    kind: "history-export",
    battles: [],
  });
  assert.deepEqual(parseHistoryJson(JSON.stringify(buildHistoryExport([]))), {
    schemaVersion: 1,
    kind: "history-export",
    battles: [],
  });

  const expectedBefore = structuredClone(expected);
  const parsed = parseHistoryJson(exportText);
  assert.notStrictEqual(parsed, expected);
  parsed.battles[0]?.result?.tags.push("変更");
  assert.deepEqual(expected, expectedBefore);
  assert.deepEqual(rows, originalRows);
});

it("UTF-8で上限ちょうどのJSONを受理し、1 byte超過を拒否する", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
  const compact = exportHistoryJson(rows);
  const padding = HISTORY_JSON_MAX_BYTES - bytes(compact);
  const exact = `${compact}${" ".repeat(padding)}`;

  assert.ok(exact.length < HISTORY_JSON_MAX_BYTES);
  assert.equal(bytes(exact), HISTORY_JSON_MAX_BYTES);
  assert.deepEqual(parseHistoryJson(exact), expected);
  rejectWithoutMutation(`${exact} `);
});

const malformedCases: [string, string][] = [
  ["空文字", ""],
  ["途中で切れたJSON", '{"schemaVersion":1'],
  ["末尾に余分な文字", `${exportText} x`],
  ["ルートが配列", "[]"],
  ["ルートが文字列", '"history"'],
];

const versionCases: [string, string][] = [
  ["未知のルート版", mutateJson([], "schemaVersion", 2)],
  ["欠落したルート版", mutateJson([], "schemaVersion")],
  ["未知のルートkind", mutateJson([], "kind", "other")],
  ["未知のbattle版", mutateJson(battlePath, "schemaVersion", 2)],
  ["欠落したbattle版", mutateJson(battlePath, "schemaVersion")],
  ["未知のbuild版", mutateJson(buildPath, "schemaVersion", 2)],
  ["欠落したbuild版", mutateJson(buildPath, "schemaVersion")],
  ["未知のrevealed版", mutateJson(revealedPath, "schemaVersion", 2)],
  ["欠落したrevealed版", mutateJson(revealedPath, "schemaVersion")],
];

const unknownKeyCases: [string, string][] = [
  ["ルート", mutateJson([], "unknownField", true)],
  ["battle", mutateJson(battlePath, "unknownField", true)],
  ["battle個体", mutateJson(memberPath, "unknownField", true)],
  ["startBuild", mutateJson(buildPath, "unknownField", true)],
  ["build.stats", mutateJson(statsPath, "unknownField", true)],
  ["revealed", mutateJson(revealedPath, "unknownField", true)],
  ["versions", mutateJson(versionsPath, "unknownField", true)],
  ["selection", mutateJson(selectionPath, "unknownField", true)],
  ["result", mutateJson(resultPath, "unknownField", true)],
];

const temporaryFields: [string, string, unknown][] = [
  ["所有者", "ownerId", "another-owner"],
  ["推定", "savedInference", { status: "ready", candidates: [] }],
  ["観測", "observations", [{ pokemonId: uuid(0x901), state: { hp: 1 } }]],
  ["仮想計算", "virtual", { activeSlots: { own: [], opponent: [] } }],
];
const contaminationCases: [string, string][] = temporaryFields.flatMap(
  ([label, key, value]): [string, string][] => [
    [`ルートへの${label}混入`, mutateJson([], key, value)],
    [`battleへの${label}混入`, mutateJson(battlePath, key, value)],
    [`ネストへの${label}混入`, mutateJson(memberPath, key, value)],
  ],
);

const nonFinishedCases: [string, string][] = [
  [
    "preparing",
    JSON.stringify({
      schemaVersion: 1,
      kind: "history-export",
      battles: [battleResource()],
    }),
  ],
  [
    "active",
    JSON.stringify({
      schemaVersion: 1,
      kind: "history-export",
      battles: [activateBattle(battleResource())],
    }),
  ],
];

const rejectedCases: [string, string][] = [
  ...malformedCases,
  ...versionCases,
  ...unknownKeyCases,
  ...contaminationCases,
  ...nonFinishedCases,
];

it.each(rejectedCases)("履歴JSONとして拒否する: %s", (_name, input) => {
  rejectWithoutMutation(input);
});

const duplicateKeyCases: [string, string][] = [
  [
    "ルートの通常キー重複",
    injectAfter(
      exportText,
      '"kind":"history-export"',
      '"kind":"history-export"',
    ),
  ],
  [
    "ルートのUnicodeエスケープキー重複",
    injectAfter(
      exportText,
      '"kind":"history-export"',
      '"\\u006Bind":"history-export"',
    ),
  ],
  [
    "battleの通常キー重複",
    injectAfter(exportText, '"status":"finished"', '"status":"finished"'),
  ],
  [
    "buildのUnicodeエスケープキー重複",
    injectAfter(exportText, '"natureId":"timid"', '"\\u006eatureId":"timid"'),
  ],
];

it.each(duplicateKeyCases)("JSONキー重複を拒否する: %s", (_name, input) => {
  rejectWithoutMutation(input);
});

const duplicateIdCases: [string, string][] = [
  [
    "同一ID",
    JSON.stringify({
      schemaVersion: 1,
      kind: "history-export",
      battles: [tieBefore, battleSchema.parse({ ...older, id: tieBefore.id })],
    }),
  ],
  [
    "大小文字差",
    JSON.stringify({
      schemaVersion: 1,
      kind: "history-export",
      battles: [
        tieBefore,
        battleSchema.parse({ ...older, id: tieBefore.id.toUpperCase() }),
      ],
    }),
  ],
];

it.each(duplicateIdCases)("対戦IDの重複を拒否する: %s", (_name, input) => {
  rejectWithoutMutation(input);
});

const nonStringCases: [string, unknown][] = [
  ["null", null],
  ["配列", []],
  ["オブジェクト", { history: exportText }],
  ["数値", 1],
];

it.each(
  nonStringCases,
)("非文字列を拒否し入力を変更しない: %s", (_name, input) => {
  rejectWithoutMutation(input);
});

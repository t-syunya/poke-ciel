import { expect, expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  type BattleMember,
  battleSchema,
  finishBattle,
} from "../packages/domain/src/battle.ts";
import {
  buildSchema,
  showdownIdSchema,
  uuidSchema,
} from "../packages/domain/src/index.ts";
import {
  exportHistoryCsv,
  HISTORY_CSV_COLUMNS,
} from "../packages/history/src/export-csv.ts";
import type { HistoryFilter } from "../packages/history/src/search.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";
import rawBuild from "./fixtures/domain/build-v1.json";

const HEADER =
  "id,startedAt,finishedAt,outcome,partyId,partyRevision,rulesetId,dataVersion,engineVersion,own,opponent,tags,reason,memo";
const PARTY_A = uuidSchema.parse("00000000-0000-4000-8000-00000000000a");
const PARTY_B = uuidSchema.parse("00000000-0000-4000-8000-00000000000b");
const uuid = (value: number) =>
  uuidSchema.parse(
    `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`,
  );
let nextId = 1000;
const nextUuid = () => uuid(nextId++);

function member(speciesId: string, own = false): BattleMember {
  const parsedSpeciesId = showdownIdSchema.parse(speciesId);
  const pokemonId = nextUuid();
  return {
    id: pokemonId,
    speciesId: parsedSpeciesId,
    startBuild: own
      ? buildSchema.parse({
          ...rawBuild,
          id: nextUuid(),
          speciesId: parsedSpeciesId,
        })
      : null,
    selection: { status: "unknown" as const, order: null },
    revealed: {
      schemaVersion: 1 as const,
      revision: 0,
      pokemonId,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" as const },
    },
  };
}

function slots(species: readonly (string | null)[], own = false) {
  return Array.from({ length: 6 }, (_, index) => {
    const speciesId = species[index];
    return speciesId ? member(speciesId, own) : null;
  });
}

function finished(
  overrides: Partial<Battle> = {},
  result: Partial<NonNullable<Battle["result"]>> = {},
): Battle {
  const source = battleResource();
  const base = finishBattle(source, {
    outcome: result.outcome ?? "win",
    reason: result.reason ?? "",
    memo: result.memo ?? "",
    tags: result.tags ?? [],
    finishedAt: result.finishedAt ?? "2026-12-06T00:05:00.000Z",
  });
  return battleSchema.parse({ ...base, ...overrides });
}

const earlyBattle = finished(
  {
    id: uuid(100),
    startedAt: "2026-12-06T00:00:00.000Z",
    partyId: PARTY_A,
    partyRevision: 2,
    versions: {
      rulesetId: "ruleset-first",
      dataVersion: "data-first",
      engineVersion: "engine-first",
    },
    own: slots(
      ["pikachu", null, "charizard", null, "gengar", "dragonite"],
      true,
    ),
    opponent: slots([null, "ditto", null, "snorlax", null, "mew"]),
  },
  {
    outcome: "loss",
    tags: ["初戦", "接戦"],
    reason: "通常理由",
    memo: "日本語のメモ",
  },
);
const lateBattle = finished(
  {
    id: uuid(102),
    startedAt: "2026-12-06T00:10:00.000Z",
    partyId: PARTY_B,
    partyRevision: 1,
    versions: {
      rulesetId: "ruleset-second",
      dataVersion: "data-second",
      engineVersion: "engine-second",
    },
    opponent: slots(["mew"]),
  },
  {
    tags: ["接戦"],
    reason: "逆転勝ち",
    memo: "終了メモ",
    finishedAt: "2026-12-06T00:15:00.000Z",
  },
);
const preparing = battleSchema.parse({
  ...battleResource(),
  id: uuid(103),
  startedAt: "2026-12-06T00:20:00.000Z",
});
const active = activateBattle({
  ...battleResource(),
  id: uuid(104),
  startedAt: "2026-12-06T00:30:00.000Z",
});
const rows = [earlyBattle, preparing, lateBattle, active];
const EARLY_RECORD =
  "00000000-0000-4000-8000-000000000100,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,loss,00000000-0000-4000-8000-00000000000a,2,ruleset-first,data-first,engine-first,pikachu||charizard||gengar|dragonite,|ditto||snorlax||mew,初戦|接戦,通常理由,日本語のメモ";
const LATE_RECORD =
  "00000000-0000-4000-8000-000000000102,2026-12-06T00:10:00.000Z,2026-12-06T00:15:00.000Z,win,00000000-0000-4000-8000-00000000000b,1,ruleset-second,data-second,engine-second,|||||,mew|||||,接戦,逆転勝ち,終了メモ";

expectTypeOf(exportHistoryCsv).toEqualTypeOf<
  (input: readonly Battle[], filter?: HistoryFilter) => string
>();

it("公開する列定義と関数シグネチャが契約どおりである", () => {
  expect(HISTORY_CSV_COLUMNS).toEqual(HEADER.split(","));
});

it("終了済みを検索順に出力し、未終了・不一致を除外して日本語を保持する", () => {
  const original = structuredClone(rows);
  expect(exportHistoryCsv(rows)).toBe(
    [HEADER, LATE_RECORD, EARLY_RECORD].join("\r\n"),
  );
  const filter = {
    from: "2026-12-06T00:10:00.000Z",
    to: "2026-12-06T00:10:00.000Z",
    outcome: "win",
    partyId: PARTY_B.toUpperCase(),
    opponent: "mew",
    rulesetId: "ruleset-second",
    tag: "接戦",
  } satisfies HistoryFilter;
  expect(exportHistoryCsv(rows, filter)).toBe(
    [HEADER, LATE_RECORD].join("\r\n"),
  );
  for (const mismatch of [
    { outcome: "loss" },
    { partyId: PARTY_A },
    { opponent: "ditto" },
    { rulesetId: "ruleset-first" },
    { tag: "初戦" },
  ] satisfies readonly Partial<HistoryFilter>[]) {
    expect(exportHistoryCsv(rows, { ...filter, ...mismatch })).toBe(HEADER);
  }
  expect(rows).toEqual(original);
});

it("開始日時が同じ対戦はID昇順で出力する", () => {
  const laterId = uuid(202);
  const earlierId = uuid(201);
  const tied = [laterId, earlierId].map((battleId) =>
    finished({ id: battleId }),
  );
  const ids = exportHistoryCsv(tied)
    .split("\r\n")
    .map((record) => record.split(",")[0]);
  expect(ids).toEqual(["id", earlierId, laterId]);
});

it("引用符・カンマ・改行をRFC 4180に従って正確にエスケープする", () => {
  const battle = finished(
    { id: uuid(400), partyId: PARTY_A },
    {
      outcome: "loss",
      tags: ["タグ,一", 'タグ"二'],
      reason: 'say "hi"',
      memo: "line1,line2\r\nline3",
    },
  );
  expect(exportHistoryCsv([battle])).toBe(
    `${HEADER}\r\n00000000-0000-4000-8000-000000000400,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,loss,00000000-0000-4000-8000-00000000000a,0,test,test,m02-v2,|||||,|||||,"タグ,一|タグ""二","say ""hi""","line1,line2\r\nline3"`,
  );
});

it("数式として解釈され得る6種の先頭文字を各セルで無効化する", () => {
  const battle = finished(
    {
      id: uuid(500),
      partyId: PARTY_A,
      versions: {
        rulesetId: "=ruleset",
        dataVersion: "+data",
        engineVersion: "-engine",
      },
    },
    {
      outcome: "draw",
      tags: ["@tag"],
      reason: "\treason",
      memo: "\rmemo",
    },
  );
  expect(exportHistoryCsv([battle])).toBe(
    `${HEADER}\r\n00000000-0000-4000-8000-000000000500,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,draw,00000000-0000-4000-8000-00000000000a,0,'=ruleset,'+data,'-engine,|||||,|||||,'@tag,'\treason,"'\rmemo"`,
  );
});

it("先頭LFに続く数式を無効化し、改行を保持する", () => {
  const battle = finished(
    { id: uuid(501), partyId: PARTY_A },
    { reason: "\n=1+1" },
  );
  expect(exportHistoryCsv([battle])).toBe(
    `${HEADER}\r\n00000000-0000-4000-8000-000000000501,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,win,00000000-0000-4000-8000-00000000000a,0,test,test,m02-v2,|||||,|||||,,"'\n=1+1",`,
  );
});

it("タグ内のバックスラッシュと区切り文字を区別して出力する", () => {
  const escaped = finished(
    { id: uuid(600), partyId: PARTY_A },
    { tags: ["A|B", "A\\B"] },
  );
  const separate = finished(
    { id: uuid(601), partyId: PARTY_A },
    { tags: ["A", "B", "A\\B"] },
  );
  expect(exportHistoryCsv([escaped, separate])).toBe(
    [
      HEADER,
      "00000000-0000-4000-8000-000000000600,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,win,00000000-0000-4000-8000-00000000000a,0,test,test,m02-v2,|||||,|||||,A\\|B|A\\\\B,,",
      "00000000-0000-4000-8000-000000000601,2026-12-06T00:00:00.000Z,2026-12-06T00:05:00.000Z,win,00000000-0000-4000-8000-00000000000a,0,test,test,m02-v2,|||||,|||||,A|B|A\\\\B,,",
    ].join("\r\n"),
  );
});

it("空結果はヘッダーのみとし、不正な入力・フィルタを拒否して原本を保持する", () => {
  expect(exportHistoryCsv([])).toBe(HEADER);
  expect(exportHistoryCsv([preparing, active])).toBe(HEADER);
  expect(exportHistoryCsv(rows, { from: "2027-01-01T00:00:00.000Z" })).toBe(
    HEADER,
  );
  const valid = [earlyBattle, lateBattle];
  const original = structuredClone(valid);
  expect(() => exportHistoryCsv([{ ...lateBattle, result: null }])).toThrow(
    TypeError,
  );
  expect(() => exportHistoryCsv([null as unknown as Battle])).toThrow(
    TypeError,
  );
  expect(() => exportHistoryCsv(null as unknown as readonly Battle[])).toThrow(
    TypeError,
  );
  expect(() => exportHistoryCsv(valid, { to: "invalid" })).toThrow(TypeError);
  expect(() =>
    exportHistoryCsv(valid, {
      from: lateBattle.startedAt,
      to: earlyBattle.startedAt,
    }),
  ).toThrow(TypeError);
  expect(valid).toEqual(original);
});

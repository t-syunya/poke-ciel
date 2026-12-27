import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  type Battle,
  finishBattle,
  setOpponent,
} from "../packages/domain/src/battle.ts";
import { uuidSchema } from "../packages/domain/src/index.ts";
import { summarizeBuildOutcomes } from "../packages/history/src/build-outcomes.ts";
import { searchHistory } from "../packages/history/src/search.ts";
import type { SyncSession } from "../packages/sync/src/session.mjs";
import { battleResource } from "./fixtures/battle-resource.mjs";

it("exposes immutable history snapshots from sync", () => {
  type Matches = Awaited<ReturnType<SyncSession["searchHistory"]>>;
  type Result = NonNullable<Matches[number]["result"]>;
  expectTypeOf<Matches>().toEqualTypeOf<readonly Matches[number][]>();
  expectTypeOf<Result>().toEqualTypeOf<Readonly<Result>>();
  expectTypeOf<Result["tags"]>().toEqualTypeOf<readonly string[]>();
});

const preparing = battleResource();
const active = activateBattle(battleResource());
const from = active.startedAt;
const to = "2026-12-06T00:00:00.001Z";
const opponent = setOpponent(battleResource(), 5, "ditto", crypto.randomUUID());
const win = finishBattle(opponent, {
  outcome: "win",
  reason: "",
  memo: "",
  tags: ["初戦", "接戦"],
  finishedAt: "2026-12-06T00:10:00.000Z",
});
const later = { ...battleResource(), startedAt: to };
const loss = finishBattle(later, {
  outcome: "loss",
  reason: "",
  memo: "",
  tags: [],
  finishedAt: to,
});
const rows = [win, preparing, active, loss];

it("終了済みだけを開始日時の降順で返し、両端を含む", () => {
  assert.deepEqual(searchHistory(rows), [loss, win]);
  assert.deepEqual(searchHistory(rows, { from, to }), [loss, win]);
  assert.deepEqual(searchHistory(rows, { from: to }), [loss]);
  assert.deepEqual(searchHistory(rows, { to: from }), [win]);
  assert.deepEqual(searchHistory(rows, { from, to: from }), [win]);
});

it("開始日時が同じ場合は入力がID降順でもID昇順で返す", () => {
  const tied = { ...loss, startedAt: from };
  const [first, second] = win.id < tied.id ? [win, tied] : [tied, win];
  assert.deepEqual(searchHistory([second, first]), [first, second]);
});

it("9999年末と10000年初の1ミリ秒差も開始日時の降順で返す", () => {
  const before = "9999-12-31T23:59:59.999Z";
  const after = "+010000-01-01T00:00:00.000Z";
  const battles = [before, after].map((startedAt) =>
    finishBattle(
      { ...battleResource(), startedAt },
      { outcome: "win", reason: "", memo: "", tags: [], finishedAt: startedAt },
    ),
  );
  assert.deepEqual(
    searchHistory([win, ...battles]).map((battle) => battle.startedAt),
    [after, before, from],
  );
});

it("勝敗・構築・相手種族・ルール・タグをすべて照合する", () => {
  const filter = {
    outcome: "win",
    partyId: win.partyId.toUpperCase(),
    opponent: "ditto",
    rulesetId: "test",
    tag: "接戦",
  } as const;
  assert.deepEqual(searchHistory(rows, filter), [win]);
  for (const mismatch of [
    { outcome: "loss" },
    { partyId: loss.partyId },
    { opponent: "mew" },
    { rulesetId: "other" },
    { tag: "接" },
  ] as const) {
    assert.deepEqual(searchHistory(rows, { ...filter, ...mismatch }), []);
  }
});

it("逆転期間・不正日時・結果編集でも原本を保持する", () => {
  const original = structuredClone(rows);
  assert.throws(
    () => searchHistory(rows, { from: to, to: from }),
    /Invalid range/,
  );
  assert.throws(() => searchHistory(rows, { to: "invalid" }), /Invalid date/);
  assert.throws(() => searchHistory([{ ...win, result: null }]), TypeError);
  const [match] = searchHistory(rows, { tag: "初戦" });
  assert.ok(match);
  assert.ok(match.result);
  match.result.tags.push("変更");
  assert.deepEqual(rows, original);
});

function finished(
  outcome: "win" | "loss" | "draw" | "unknown",
  overrides: Partial<Battle> = {},
) {
  return finishBattle(
    { ...battleResource(), ...overrides },
    {
      outcome,
      reason: "",
      memo: "",
      tags: [],
      finishedAt: "2026-12-06T00:10:00.000Z",
    },
  );
}

const firstParty = uuidSchema.parse("00000000-0000-4000-8000-00000000000a");
const uppercaseFirstParty = uuidSchema.parse(firstParty.toUpperCase());
const secondParty = uuidSchema.parse("00000000-0000-4000-8000-00000000000b");

it("終了済みを構築IDと版ごとに勝敗・引分・不明へ分け、確定数だけを勝率の分母にする", () => {
  const battles = [
    finished("win", { partyId: firstParty }),
    finished("win", { partyId: uppercaseFirstParty }),
    finished("loss", { partyId: firstParty }),
    finished("draw", { partyId: firstParty }),
    finished("unknown", { partyId: firstParty }),
  ];
  assert.deepEqual(summarizeBuildOutcomes(battles), [
    {
      partyId: firstParty,
      partyRevision: 0,
      total: 5,
      wins: 2,
      losses: 1,
      draws: 1,
      unknown: 1,
      decided: 3,
      winRate: 2 / 3,
    },
  ]);
});

it("同じ構築の別版と別構築を混ぜず、未終了と空入力を集計しない", () => {
  const battles = [
    finished("win", { partyId: firstParty, partyRevision: 1 }),
    finished("loss", { partyId: firstParty, partyRevision: 2 }),
    finished("loss", { partyId: secondParty, partyRevision: 1 }),
    finished("win", { partyId: secondParty, partyRevision: 1 }),
  ];
  assert.deepEqual(summarizeBuildOutcomes(battles), [
    {
      partyId: firstParty,
      partyRevision: 1,
      total: 1,
      wins: 1,
      losses: 0,
      draws: 0,
      unknown: 0,
      decided: 1,
      winRate: 1,
    },
    {
      partyId: firstParty,
      partyRevision: 2,
      total: 1,
      wins: 0,
      losses: 1,
      draws: 0,
      unknown: 0,
      decided: 1,
      winRate: 0,
    },
    {
      partyId: secondParty,
      partyRevision: 1,
      total: 2,
      wins: 1,
      losses: 1,
      draws: 0,
      unknown: 0,
      decided: 2,
      winRate: 0.5,
    },
  ]);
  assert.deepEqual(summarizeBuildOutcomes([preparing, active]), []);
  assert.deepEqual(summarizeBuildOutcomes([]), []);
});

it("引分・不明だけの構築版は勝率をnullにし、入力を変更しない", () => {
  const battles = [
    finished("draw", { partyId: firstParty }),
    finished("unknown", { partyId: firstParty }),
  ];
  const original = structuredClone(battles);
  assert.deepEqual(summarizeBuildOutcomes(battles), [
    {
      partyId: firstParty,
      partyRevision: 0,
      total: 2,
      wins: 0,
      losses: 0,
      draws: 1,
      unknown: 1,
      decided: 0,
      winRate: null,
    },
  ]);
  assert.deepEqual(battles, original);
  assert.throws(
    () => summarizeBuildOutcomes([{ ...win, result: null }]),
    TypeError,
  );
});

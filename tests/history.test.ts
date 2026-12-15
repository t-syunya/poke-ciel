import assert from "node:assert/strict";
import { expectTypeOf, it } from "vitest";
import {
  activateBattle,
  finishBattle,
  setOpponent,
} from "../packages/domain/src/battle.ts";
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

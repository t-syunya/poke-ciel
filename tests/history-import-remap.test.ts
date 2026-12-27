import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expectTypeOf, it } from "vitest";
import type { Battle } from "../packages/domain/src/battle.ts";
import { showdownIdSchema } from "../packages/domain/src/index.ts";
import type { HistoryExport } from "../packages/history/src/export-json.ts";
import { remapHistoryIds } from "../packages/history/src/import-json.ts";
import { battleResource } from "./fixtures/battle-resource.mjs";

expectTypeOf<
  ReturnType<typeof remapHistoryIds>
>().toEqualTypeOf<HistoryExport>();

const uuid = (prefix: string, value: number) =>
  `${prefix}-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const oldUuid = (value: number) => uuid("00000000", value) as Battle["id"];
const newUuid = (value: number) => uuid("10000000", value);
const need = <T>(value: T | null | undefined): T =>
  value ?? assert.fail("Missing value");
const history = (...battles: Battle[]): HistoryExport => ({
  schemaVersion: 1,
  kind: "history-export",
  battles,
});
const order = (left: Battle, right: Battle) =>
  Date.parse(right.startedAt) - Date.parse(left.startedAt) ||
  left.id.localeCompare(right.id);

const fixture = new URL("./fixtures/domain/build-v1.json", import.meta.url);
const build = JSON.parse(readFileSync(fixture, "utf8"));
build.id = oldUuid(0x201);
const template = battleResource();
template.status = "finished";
template.latest = null;
template.own = Array(6).fill(null);
template.own[0] = {
  id: oldUuid(0x301),
  speciesId: "synthetic",
  startBuild: build,
  selection: { status: "unknown", order: null },
  revealed: {
    schemaVersion: 1,
    revision: 3,
    pokemonId: oldUuid(0x301),
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  },
} as unknown as Battle["own"][number];
const opponent = structuredClone(need(template.own[0]));
opponent.id = oldUuid(0x401);
opponent.revealed.pokemonId = opponent.id;
opponent.startBuild = null;
template.opponent[0] = opponent;
template.result = {
  outcome: "win",
  reason: "",
  tags: [],
  memo: "",
  finishedAt: "2026-12-06T00:10:00.000Z",
};

const make = (id: number, party: number, at: string, memo: string): Battle => {
  const value = structuredClone(template);
  value.id = oldUuid(id);
  value.partyId = oldUuid(party);
  value.startedAt = at;
  need(value.result).memo = memo;
  return value;
};

const base = make(0x1a1, 0x210, "2026-12-04T00:00:00.000Z", "単一");
const second = structuredClone(need(base.own[0]));
second.id = oldUuid(0x302);
second.revealed.pokemonId = second.id;
need(second.startBuild).id = oldUuid(0x202);
base.own[1] = second;

const idsOf = (input: HistoryExport) =>
  JSON.stringify(input).match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,
  ) ?? [];
const byMemo = (input: HistoryExport, memo: string) =>
  need(input.battles.find((row) => row.result?.memo === memo));
const firstOwn = (input: HistoryExport) => need(need(input.battles[0]).own[0]);

function sequence() {
  let calls = 0;
  return { next: () => newUuid(++calls), calls: () => calls };
}

function assertRejects(input: unknown, nextId = sequence().next): void {
  const before = structuredClone(input);
  assert.throws(() => remapHistoryIds(input as HistoryExport, nextId));
  assert.deepEqual(input, before);
}

it("ID・参照・共有対応を張り替え、非ID値と独立性を保ち新ID順に並べる", () => {
  const input = history(
    make(0x103, 0x202, "2026-12-05T23:59:59.999Z", "古い"),
    make(0x102, 0x201, "2026-12-06T00:00:00.000Z", "同時刻B"),
    make(0x101, 0x201, "2026-12-06T00:00:00.000Z", "同時刻A"),
  );
  const before = structuredClone(input);
  const allocation = sequence();
  const output = remapHistoryIds(input, allocation.next);

  assert.deepEqual(input, before);
  assert.equal(allocation.calls(), 8);
  const outputIds = new Set(idsOf(output));
  assert.deepEqual(
    [...outputIds].sort(),
    Array.from({ length: 8 }, (_, index) => newUuid(index + 1)).sort(),
  );
  assert.deepEqual(output.battles, [...output.battles].sort(order));
  assert.deepEqual(
    output.battles.map((battle) => need(battle.result).memo),
    ["同時刻B", "同時刻A", "古い"],
  );
  assert.equal(need(output.battles.at(-1)?.result).memo, "古い");

  const tieA = byMemo(output, "同時刻A");
  const tieB = byMemo(output, "同時刻B");
  const older = byMemo(output, "古い");
  assert.equal(tieA.partyId, tieB.partyId);
  assert.notEqual(older.partyId, tieA.partyId);
  const members = [tieA, tieB, older].map((row) => need(row.own[0]).id);
  const builds = [tieA, tieB, older].map(
    (row) => need(need(row.own[0]).startBuild).id,
  );
  assert.equal(new Set(members).size, 1);
  assert.equal(new Set(builds).size, 1);
  assert.notEqual(members[0], builds[0]);
  assert.notEqual(builds[0], tieA.partyId);
  for (const row of output.battles)
    for (const member of [...row.own, ...row.opponent])
      if (member) assert.equal(member.revealed.pokemonId, member.id);

  const source = byMemo(input, "同時刻A");
  const actualMember = need(tieA.own[0]);
  const actualOpponent = need(tieA.opponent[0]);
  assert.notEqual(actualOpponent.id, oldUuid(0x401));
  assert.equal(actualOpponent.revealed.pokemonId, actualOpponent.id);
  assert.equal(actualOpponent.startBuild, null);
  const expected = structuredClone(source);
  Object.assign(expected, { id: tieA.id, partyId: tieA.partyId });
  const expectedMember = need(expected.own[0]);
  expectedMember.id = expectedMember.revealed.pokemonId = actualMember.id;
  need(expectedMember.startBuild).id = need(actualMember.startBuild).id;
  const expectedOpponent = need(expected.opponent[0]);
  expectedOpponent.id = expectedOpponent.revealed.pokemonId = actualOpponent.id;
  assert.deepEqual(tieA, expected);

  const inputSnapshot = structuredClone(input);
  tieA.versions.engineVersion = "変更";
  need(tieA.result).tags.push("変更");
  actualMember.revealed.moves.push(showdownIdSchema.parse("tackle"));
  need(actualMember.startBuild).moves.push(showdownIdSchema.parse("tackle"));
  assert.deepEqual(input, inputSnapshot);

  const empty = history();
  let emptyCalls = 0;
  const emptyOutput = remapHistoryIds(empty, () => newUuid(++emptyCalls));
  assert.equal(emptyCalls, 0);
  assert.deepEqual(emptyOutput, empty);
  assert.notEqual(emptyOutput.battles, empty.battles);
});

it("終了状態・参照・同一対戦内IDを検証し、失敗時に変更しない", () => {
  assertRejects(history(battleResource()));
  const reject = (mutate: (input: HistoryExport) => void) => {
    const input = history(structuredClone(base));
    mutate(input);
    assertRejects(input);
  };
  reject((input) => {
    delete (firstOwn(input).revealed as unknown as { pokemonId?: string })
      .pokemonId;
  });
  reject((input) => {
    firstOwn(input).revealed.pokemonId = oldUuid(0x999);
  });
  reject((input) => {
    const own = need(input.battles[0]).own;
    need(own[1]).id = need(own[0]).id;
    need(own[1]).revealed.pokemonId = need(own[0]).id;
  });
  reject((input) => {
    const duplicate = structuredClone(need(input.battles[0]));
    duplicate.id = duplicate.id.toUpperCase() as Battle["id"];
    input.battles.push(duplicate);
  });
});

const failSecond = (first: string, second = first) => {
  let calls = 0;
  return () => {
    calls++;
    if (calls === 1) return first;
    if (calls === 2) return second;
    return newUuid(0xa00 + calls);
  };
};

const nextIdFailureCases: [string, (old: string) => () => string][] = [
  ["旧ID", (old: string) => failSecond(newUuid(0x901), old)],
  ["割当重複", (_old: string) => failSecond(newUuid(0x902))],
  ["不正UUID", (_old: string) => failSecond(newUuid(0x903), "not-a-uuid")],
];

it.each(
  nextIdFailureCases,
)("nextIdの衝突・重複・不正UUIDを拒否し変更しない: %s", (_name, getNextId) => {
  const input = history(structuredClone(base));
  assertRejects(input, getNextId(need(input.battles[0]).partyId));
});

it("nextId省略時はcrypto.randomUUIDを使う", () => {
  const input = history(base);
  const output = remapHistoryIds(input);
  const sourceIds = new Set(idsOf(input));
  const outputIds = new Set(idsOf(output));
  assert.equal(sourceIds.size, 7);
  assert.equal(outputIds.size, 7);
  for (const id of sourceIds) assert.equal(outputIds.has(id), false);
});

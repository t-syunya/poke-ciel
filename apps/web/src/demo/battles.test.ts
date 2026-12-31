import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Battle } from "../../../../packages/domain/src/battle";
import {
  showdownIdSchema,
  uuidSchema,
} from "../../../../packages/domain/src/index";
import rawCatalog from "../../../../tests/fixtures/m04-catalog.json";
import {
  createDemoBattleStore,
  type DemoBattleStore,
  validateDemoBattles,
} from "./battles";
import rawBattles from "./battles-v1.mjs";

const expectedBattles = cloneFixture(rawBattles);
const presentBattle = expectedBattles[0];
assert(presentBattle);

const presentIds = new Set(expectedBattles.map(({ id }) => id.toLowerCase()));
const missingId = [
  "00000000-0000-4000-8000-000000000000",
  "ffffffff-ffff-4fff-bfff-ffffffffffff",
].find((id) => !presentIds.has(id));
assert(missingId);

expectTypeOf<DemoBattleStore>().toEqualTypeOf<{
  list(): Promise<Battle[]>;
  load(id: string): Promise<Battle | null>;
}>();
expectTypeOf(createDemoBattleStore).returns.toEqualTypeOf<
  Promise<DemoBattleStore>
>();

describe("demo battle store", () => {
  it("rejects invalid catalogs, battles, versions, ids, and teams", async () => {
    const malformed = Object.assign(fixtureBattle(), { revision: "invalid" });
    const version = fixtureBattle();
    version.versions.dataVersion = "other";
    const duplicate = fixtureBattle();
    duplicate.id = uuidSchema.parse("aaaaaaaa-0000-4000-8000-000000000101");
    const illegal = fixtureBattle();
    const build = illegal.own[0]?.startBuild;
    assert(build);
    build.abilityId = "missing" as typeof build.abilityId;

    for (const [battles, catalog] of [
      [rawBattles, { ...rawCatalog, sha256: "0".repeat(64) }],
      [[malformed], rawCatalog],
      [[version], rawCatalog],
      [[illegal], rawCatalog],
      [
        [duplicate, { ...fixtureBattle(), id: duplicate.id.toUpperCase() }],
        rawCatalog,
      ],
    ] as const)
      await expect(
        validateDemoBattles(battles, catalog),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects unknown or missing opponent catalog references", async () => {
    const missingSpecies = fixtureBattle();
    firstOpponent(missingSpecies).speciesId = showdownIdSchema.parse("missing");

    const missingMove = fixtureBattle();
    firstOpponent(missingMove).revealed.moves = [
      showdownIdSchema.parse("missing"),
    ];

    const missingAbility = fixtureBattle();
    firstOpponent(missingAbility).revealed.abilityId =
      showdownIdSchema.parse("missing");

    const emptyMoves = fixtureBattle();
    firstOpponent(emptyMoves).revealed.moves = [];

    for (const battle of [
      missingSpecies,
      missingMove,
      missingAbility,
      emptyMoves,
    ])
      await expect(
        validateDemoBattles([battle], rawCatalog),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("exposes only list and load", async () => {
    const store = await createDemoBattleStore();

    expect(typeof store.list).toBe("function");
    expect(typeof store.load).toBe("function");
    expect("save" in store).toBe(false);
  });

  it("lists an ordered, independent copy of the fixture", async () => {
    const store = await createDemoBattleStore();
    const pending = store.list();

    expect(pending).toBeInstanceOf(Promise);
    const listed = await pending;
    expect(listed).toEqual(expectedBattles);
    const listedBattle = listed[0];
    assert(listedBattle);

    listedBattle.own.length = 0;
    listedBattle.revision += 1;
    listed.splice(1);

    expect(rawBattles).toEqual(expectedBattles);
    const reloaded = await store.list();
    expect(reloaded).toEqual(expectedBattles);
    expect(reloaded).not.toBe(listed);
    expect(reloaded[0]).not.toBe(listed[0]);
  });

  it("loads an independent copy by id", async () => {
    const store = await createDemoBattleStore();
    const listed = (await store.list()).find(
      ({ id }) => id === presentBattle.id,
    );
    const pending = store.load(presentBattle.id);

    expect(pending).toBeInstanceOf(Promise);
    const loaded = await pending;
    expect(loaded).toEqual(presentBattle);
    expect(loaded).not.toBe(listed);
    assert(loaded);

    loaded.own.length = 0;
    loaded.revision += 1;

    const reloaded = await store.load(presentBattle.id);
    expect(reloaded).toEqual(presentBattle);
    expect(reloaded).not.toBe(loaded);
    expect(await store.list()).toEqual(expectedBattles);
  });

  it("returns null for a valid but absent id", async () => {
    const store = await createDemoBattleStore();
    const pending = store.load(missingId);

    expect(pending).toBeInstanceOf(Promise);
    expect(await pending).toBeNull();
  });

  it.each([
    "not-a-uuid",
    "00000000-0000-0000-0000-000000000000",
  ])("rejects invalid UUID %s with TypeError", async (invalidId) => {
    const store = await createDemoBattleStore();
    const pending = store.load(invalidId);

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toBeInstanceOf(TypeError);
  });

  it("has no persistence, browser API, or normal sync connection", async () => {
    const store = await createDemoBattleStore();
    const source = readFileSync(
      new URL("./battles.ts", import.meta.url),
      "utf8",
    );

    expect(store).not.toHaveProperty("save");
    expect(source).not.toMatch(
      /\b(?:localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest|WebSocket|BroadcastChannel|EventSource)\b|\bcaches\s*\.|navigator\s*\.\s*(?:serviceWorker|storage)|document\s*\.\s*cookie/,
    );
    expect(source).not.toMatch(
      /\b(?:battleLocal|battleSync|SyncSession)\b|["'][^"']*(?:packages\/sync|\/sync)[^"']*["']/,
    );
  });
});

function cloneFixture(value: unknown): Battle[] {
  if (!Array.isArray(value)) {
    throw new TypeError("battles-v1 fixture must be an array");
  }
  return structuredClone(value) as Battle[];
}

function fixtureBattle(): Battle {
  assert(presentBattle);
  return structuredClone(presentBattle);
}

function firstOpponent(battle: Battle) {
  const opponent = battle.opponent[0];
  assert(opponent);
  return opponent;
}

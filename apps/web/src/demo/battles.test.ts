import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { calculateDamage } from "../../../../packages/battle-engine/src/calculation";
import {
  type Battle,
  finishBattle,
  setSelection,
} from "../../../../packages/domain/src/battle";
import {
  compareBattleState,
  createBattleEditor,
  editBattle,
  moveBattleHistory,
} from "../../../../packages/domain/src/battle-editor";
import {
  showdownIdSchema,
  uuidSchema,
} from "../../../../packages/domain/src/index";
import type { BattleCatalog } from "../BattleCalculation";
import {
  battleCalculations,
  opponentBaseline,
} from "../battleCalculationModel";
import type { BattleLocal } from "../battleLocal";
import {
  createDemoBattleStore,
  type DemoBattleStore,
  type DemoLocalBattle,
  validateDemoBattles,
} from "./battles";
import rawBattles from "./battles-v1.mjs";
import {
  createDemoBattleCatalog,
  createDemoBattleCatalogEnvelope,
} from "./catalog";

const expectedBattles = cloneFixture(rawBattles);
const presentBattle = expectedBattles[0];
assert(presentBattle);
const expectedRows = expectedBattles.map(rowFromBattle);

const presentIds = new Set(expectedBattles.map(({ id }) => id.toLowerCase()));
const missingId = [
  "00000000-0000-4000-8000-000000000000",
  "ffffffff-ffff-4fff-bfff-ffffffffffff",
].find((id) => !presentIds.has(id));
assert(missingId);

expectTypeOf<DemoLocalBattle>().toEqualTypeOf<{
  id: string;
  sequence: number;
  editor: ReturnType<typeof createBattleEditor>;
}>();
expectTypeOf<DemoBattleStore>().toMatchTypeOf<
  Pick<BattleLocal, "list" | "load" | "save" | "close">
>();
expectTypeOf<DemoBattleStore["reset"]>().toEqualTypeOf<
  (id: string) => Promise<DemoLocalBattle>
>();
expectTypeOf(createDemoBattleStore).returns.toEqualTypeOf<
  Promise<DemoBattleStore>
>();

describe("demo battle store", () => {
  it("provides consistent preparing, active, and endgame scenes", async () => {
    const battles = await validateDemoBattles(
      rawBattles,
      await createDemoBattleCatalogEnvelope(),
    );
    const [active, preparing, endgame] = battles;
    assert(active && preparing && endgame);
    expect(battles.map(({ status }) => status)).toEqual([
      "active",
      "preparing",
      "active",
    ]);
    for (const battle of battles) {
      expect(battle.versions.rulesetId).toBe("syntheticdemo");
      expect(battle.own).toHaveLength(6);
      expect(battle.own.every((member) => member !== null)).toBe(true);
      expect(new Set(battle.own.map((member) => member?.id)).size).toBe(6);
      expect(
        new Set(battle.own.map((member) => member?.startBuild?.id)).size,
      ).toBe(6);
      expect(firstOwn(battle).speciesId).toBe("garchomp");
      expect(firstOwn(battle).startBuild?.speciesId).toBe("garchomp");
      expect(firstOpponent(battle).speciesId).toBe("rotomwash");
    }

    for (const [battle, selected, activeSlots, hp] of [
      [active, true, true, [155, 155]],
      [preparing, false, false, [null, null]],
      [endgame, true, true, [31, 47]],
    ] as const) {
      assert(battle.latest);
      for (const [index, side] of (["own", "opponent"] as const).entries()) {
        const member = battle[side][0];
        assert(member);
        expect(member.selection).toEqual(
          selected
            ? { status: "selected", order: 1 }
            : { status: "unknown", order: null },
        );
        expect(member.revealed.moves).toEqual(
          expect.arrayContaining(["tackle", "bodyslam"]),
        );
        expect(battle.latest.activeSlots[side]).toEqual(
          activeSlots ? [member.id] : [],
        );
        const target = battle.latest.pokemon.find(
          ({ pokemonId }) => pokemonId === member.id,
        );
        assert(target);
        expect(target.maxHp).toBe(hp[index] === null ? null : 155);
        expect(target.state.currentHp).toEqual(
          hp[index] === null
            ? null
            : {
                kind: "exact",
                value: hp[index],
                full: hp[index] === 155,
                fainted: false,
              },
        );
      }
    }
  });

  it("初期場面の交代候補を含む4体にHPが設定される", async () => {
    const [battle] = await validateDemoBattles(
      rawBattles,
      await createDemoBattleCatalogEnvelope(),
    );
    assert(battle?.latest);

    expect(battle.opponent.filter(Boolean)).toHaveLength(2);
    expect(battle.latest.activeSlots).toEqual({
      own: ["00000000-0000-4000-8000-000000000103"],
      opponent: ["00000000-0000-4000-8000-000000000104"],
    });

    const ownSecond = battle.own.find(
      (member) => member?.id === "00000000-0000-4000-8000-000000000105",
    );
    const opponentSecond = battle.opponent.find(
      (member) => member?.id === "00000000-0000-4000-8000-000000000106",
    );
    assert(ownSecond?.startBuild && opponentSecond);
    expect(ownSecond.selection).toEqual({ status: "unknown", order: null });
    expect(opponentSecond.selection).toEqual({
      status: "unknown",
      order: null,
    });
    expect(ownSecond.startBuild).toMatchObject({
      speciesId: "rotomwash",
      itemId: null,
      moves: ["bodyslam"],
      statPoints: { atk: 30, def: 30 },
    });
    expect(ownSecond.revealed.moves).toEqual(["bodyslam"]);
    expect(opponentSecond.revealed.moves).toEqual(["bodyslam"]);

    const known = battle.latest.pokemon.filter((row) => row.maxHp !== null);
    expect(known).toHaveLength(4);
    for (const row of known) {
      expect(row.maxHp).toBe(155);
      expect(row.state.currentHp).toEqual({
        kind: "exact",
        value: 155,
        full: true,
        fainted: false,
      });
    }
  });

  it("recalculates both sides for switched targets with the battle engine", async () => {
    const [entry] = await (await createDemoBattleStore()).list();
    const catalog = await createDemoBattleCatalog();
    assert(entry);
    const battle = entry.editor.battle;
    const ownFirst = "00000000-0000-4000-8000-000000000103";
    const ownSecond = "00000000-0000-4000-8000-000000000105";
    const opponentFirst = "00000000-0000-4000-8000-000000000104";
    const opponentSecond = "00000000-0000-4000-8000-000000000106";

    const initial = calculateTargets(
      catalog,
      battle,
      ownFirst,
      opponentFirst,
      ["tackle", "bodyslam"],
      ["tackle", "bodyslam"],
    );
    expect(initial.own.ranges.tackle).not.toEqual(initial.own.ranges.bodyslam);
    expect(initial.opponent.ranges.tackle).not.toEqual(
      initial.opponent.ranges.bodyslam,
    );
    const ownSwitched = calculateTargets(
      catalog,
      battle,
      ownSecond,
      opponentFirst,
      ["bodyslam"],
      ["tackle", "bodyslam"],
    );
    const opponentSwitched = calculateTargets(
      catalog,
      battle,
      ownFirst,
      opponentSecond,
      ["tackle", "bodyslam"],
      ["bodyslam"],
    );

    expect(ownSwitched.own.moves).not.toEqual(initial.own.moves);
    expect(ownSwitched.own.attackerIds).not.toEqual(initial.own.attackerIds);
    expect(ownSwitched.opponent.defenderIds).not.toEqual(
      initial.opponent.defenderIds,
    );
    expect(opponentSwitched.opponent.moves).not.toEqual(initial.opponent.moves);
    expect(opponentSwitched.opponent.attackerIds).not.toEqual(
      initial.opponent.attackerIds,
    );
    expect(opponentSwitched.own.defenderIds).not.toEqual(
      initial.own.defenderIds,
    );

    for (const side of ["own", "opponent"] as const) {
      expect(ownSwitched[side].ranges.bodyslam).not.toEqual(
        initial[side].ranges.bodyslam,
      );
    }
    expect(opponentSwitched.opponent.ranges.bodyslam).not.toEqual(
      initial.opponent.ranges.bodyslam,
    );
  });

  it("rejects invalid catalogs, battles, versions, ids, and teams", async () => {
    const catalog = await createDemoBattleCatalogEnvelope();
    const malformed = Object.assign(fixtureBattle(), { revision: "invalid" });
    const version = fixtureBattle();
    version.versions.dataVersion = "other";
    const duplicate = fixtureBattle();
    duplicate.id = uuidSchema.parse("aaaaaaaa-0000-4000-8000-000000000101");
    const illegal = fixtureBattle();
    const build = illegal.own[0]?.startBuild;
    assert(build);
    build.abilityId = "missing" as typeof build.abilityId;

    for (const [battles, catalogInput] of [
      [rawBattles, { ...catalog, sha256: "0".repeat(64) }],
      [[malformed], catalog],
      [[version], catalog],
      [[illegal], catalog],
      [
        [duplicate, { ...fixtureBattle(), id: duplicate.id.toUpperCase() }],
        catalog,
      ],
    ] as const)
      await expect(
        validateDemoBattles(battles, catalogInput),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects unknown or missing opponent catalog references", async () => {
    const catalog = await createDemoBattleCatalogEnvelope();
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
        validateDemoBattles([battle], catalog),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects empty battle lists and missing active slots", async () => {
    const catalog = await createDemoBattleCatalogEnvelope();
    const missingOwn = fixtureBattle();
    assert(missingOwn.latest);
    missingOwn.latest.activeSlots.own = [];

    const missingOpponent = fixtureBattle();
    assert(missingOpponent.latest);
    missingOpponent.latest.activeSlots.opponent = [];

    const finished = finishBattle(fixtureBattle(), {
      outcome: "unknown",
      reason: "",
      tags: [],
      memo: "",
      finishedAt: "2026-12-30T09:00:00.000Z",
    });

    const preparingWithActive = fixtureBattle(1);
    assert(preparingWithActive.latest);
    const own = preparingWithActive.own[0];
    assert(own);
    preparingWithActive.latest.activeSlots.own = [own.id];

    for (const battles of [
      [],
      [missingOwn],
      [missingOpponent],
      [finished],
      [preparingWithActive],
    ])
      await expect(
        validateDemoBattles(battles, catalog),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("validates known catalog references on both sides", async () => {
    const catalog = await createDemoBattleCatalogEnvelope();
    const valid = fixtureBattle();
    const abilityId = showdownIdSchema.parse("pressure");
    const itemId = showdownIdSchema.parse("choiceband");
    for (const member of [...valid.own, ...valid.opponent]) {
      if (!member) continue;
      member.revealed.abilityId = abilityId;
      member.revealed.itemId = itemId;
    }
    assert(valid.latest);
    for (const pokemon of valid.latest.pokemon) {
      pokemon.state.abilityId = abilityId;
      pokemon.state.itemId = itemId;
    }
    await expect(validateDemoBattles([valid], catalog)).resolves.toEqual([
      valid,
    ]);

    const noItems = fixtureBattle();
    for (const member of [...noItems.own, ...noItems.opponent])
      if (member) member.revealed.itemId = null;
    assert(noItems.latest);
    for (const pokemon of noItems.latest.pokemon) pokemon.state.itemId = null;
    await expect(validateDemoBattles([noItems], catalog)).resolves.toEqual([
      noItems,
    ]);

    const missing = showdownIdSchema.parse("missing");
    const cases: Battle[] = [];
    const reject = (patch: (battle: Battle) => void) => {
      const battle = fixtureBattle();
      patch(battle);
      cases.push(battle);
    };
    reject((battle) => {
      firstOwn(battle).revealed.moves = [missing];
    });
    reject((battle) => {
      firstOwn(battle).revealed.abilityId = missing;
    });
    reject((battle) => {
      firstOwn(battle).revealed.itemId = missing;
    });
    reject((battle) => {
      firstOpponent(battle).revealed.itemId = missing;
    });
    reject((battle) => {
      firstPokemon(battle, 0).abilityId = missing;
    });
    reject((battle) => {
      firstPokemon(battle, 0).itemId = missing;
    });
    reject((battle) => {
      firstPokemon(battle, 1).abilityId = missing;
    });
    reject((battle) => {
      firstPokemon(battle, 1).itemId = missing;
    });

    for (const battle of cases)
      await expect(
        validateDemoBattles([battle], catalog),
      ).rejects.toBeInstanceOf(TypeError);
  });

  it("exposes list, load, reset, loadCatalog, save, and close", async () => {
    const store = await createDemoBattleStore();

    expect(typeof store.list).toBe("function");
    expect(typeof store.load).toBe("function");
    expect(typeof store.reset).toBe("function");
    expect(typeof store.loadCatalog).toBe("function");
    expect(typeof store.save).toBe("function");
    expect(typeof store.close).toBe("function");
    expect("adopt" in store).toBe(false);
    expect("recover" in store).toBe(false);
  });

  it("loads only the catalog matching the recorded version", async () => {
    const store = await createDemoBattleStore();

    await expect(store.loadCatalog("m04-synthetic")).resolves.toEqual(
      await createDemoBattleCatalogEnvelope(),
    );
    await expect(store.loadCatalog("other")).rejects.toThrow(
      "Demo catalog version mismatch",
    );
  });

  it("lists ordered, independent initial editors", async () => {
    const store = await createDemoBattleStore();
    const pending = store.list();

    expect(pending).toBeInstanceOf(Promise);
    const listed = await pending;
    expect(listed).toEqual(expectedRows);
    const listedRow = listed[0];
    assert(listedRow);

    listedRow.editor.battle.own.length = 0;
    listedRow.editor.battle.revision += 1;
    listed.splice(1);

    expect(rawBattles).toEqual(expectedBattles);
    const reloaded = await store.list();
    expect(reloaded).toEqual(expectedRows);
    expect(reloaded).not.toBe(listed);
    expect(reloaded[0]).not.toBe(listed[0]);
  });

  it("loads an independent copy by id", async () => {
    const store = await createDemoBattleStore();
    const listed = await store.list();
    for (const [index, expected] of expectedRows.entries()) {
      const pending = store.load(expected.id);
      expect(pending).toBeInstanceOf(Promise);
      const loaded = await pending;
      expect(loaded).toEqual(expected);
      expect(loaded).not.toBe(listed[index]);
      assert(loaded);

      loaded.editor.battle.own.length = 0;
      loaded.editor.battle.revision += 1;

      const reloaded = await store.load(expected.id);
      expect(reloaded).toEqual(expected);
      expect(reloaded).not.toBe(loaded);
    }
    expect(await store.list()).toEqual(expectedRows);
  });

  it("keeps edit order, reloads saves, and rejects stale versions", async () => {
    const store = await createDemoBattleStore();
    const initial = await store.load(presentBattle.id);
    assert(initial);
    const own = initial.editor.battle.own[0];
    assert(own);
    const firstEditor = editBattle(
      initial.editor,
      setSelection(initial.editor.battle, "own", own.id, {
        status: "unknown",
        order: null,
      }),
    );
    const first = await store.save(presentBattle.id, 0, firstEditor);
    expect(first.sequence).toBe(1);
    expect(first.editor).toEqual(firstEditor);
    expect(await store.load(presentBattle.id)).toEqual(first);

    const secondEditor = editBattle(
      first.editor,
      finishBattle(first.editor.battle, {
        outcome: "win",
        reason: "合成対戦の終了",
        tags: ["デモ"],
        memo: "",
        finishedAt: "2026-12-31T00:00:00.000Z",
      }),
    );
    const second = await store.save(presentBattle.id, 1, secondEditor);
    expect(second.sequence).toBe(2);
    expect(await store.load(presentBattle.id)).toEqual(second);

    const stale = editBattle(
      first.editor,
      setSelection(first.editor.battle, "own", own.id, {
        status: "selected",
        order: 1,
      }),
    );
    const staleBefore = structuredClone(stale);
    await expect(store.save(presentBattle.id, 1, stale)).rejects.toThrow(
      "Local battle conflict",
    );
    expect(stale).toEqual(staleBefore);
    expect(await store.load(presentBattle.id)).toEqual(second);
  });

  it("does not change other scenes when one scene is saved", async () => {
    const store = await createDemoBattleStore();
    const [first, ...others] = await store.list();
    assert(first);
    expect(others).toHaveLength(2);
    const own = first.editor.battle.own[0];
    assert(own);
    const editor = editBattle(
      first.editor,
      setSelection(first.editor.battle, "own", own.id, {
        status: "unknown",
        order: null,
      }),
    );

    const saved = await store.save(first.id, 0, editor);
    expect(saved.editor).toEqual(editor);
    expect(await store.list()).toEqual([saved, ...others]);
    for (const other of others)
      expect(await store.load(other.id)).toEqual(other);
  });

  it("resets only the requested scene to its verified initial data", async () => {
    const store = await createDemoBattleStore();
    const [first, second, third] = await store.list();
    assert(first && second && third);
    const firstOwn = first.editor.battle.own[0];
    const secondOwn = second.editor.battle.own[0];
    assert(firstOwn && secondOwn);

    let firstEditor = editBattle(
      first.editor,
      setSelection(first.editor.battle, "own", firstOwn.id, {
        status: "unknown",
        order: null,
      }),
    );
    firstEditor = editBattle(
      firstEditor,
      setSelection(firstEditor.battle, "own", firstOwn.id, {
        status: "selected",
        order: 1,
      }),
    );
    firstEditor = moveBattleHistory(firstEditor, "undo");
    firstEditor = compareBattleState(firstEditor, firstEditor.battle.latest);
    const savedFirst = await store.save(first.id, 0, firstEditor);
    expect(savedFirst.sequence).toBe(1);
    expect(savedFirst.editor.undo).toHaveLength(1);
    expect(savedFirst.editor.redo).toHaveLength(1);
    expect(savedFirst.editor.virtual).not.toBeNull();

    const savedSecond = await store.save(
      second.id,
      0,
      editBattle(
        second.editor,
        setSelection(second.editor.battle, "own", secondOwn.id, {
          status: "not-selected",
          order: null,
        }),
      ),
    );
    const pending = store.reset(first.id);
    expect(pending).toBeInstanceOf(Promise);
    const reset = await pending;

    expect(reset).toEqual(expectedRows[0]);
    expect(reset.sequence).toBe(0);
    expect(reset.editor.battle).toEqual(presentBattle);
    expect(reset.editor.undo).toEqual([]);
    expect(reset.editor.redo).toEqual([]);
    expect(reset.editor.virtual).toBeNull();
    expect(await store.list()).toEqual([reset, savedSecond, third]);
  });

  it("creates absent rows only once and rejects repeated inserts", async () => {
    const store = await createDemoBattleStore();
    const battle = structuredClone(presentBattle);
    battle.id = uuidSchema.parse(missingId);
    const input = createBattleEditor(battle);

    await expect(store.save(missingId, 0, input)).rejects.toThrow(
      "Local battle conflict",
    );

    const saved = await store.save(missingId, null, input);
    expect(saved.sequence).toBe(0);
    expect(saved.editor).toEqual(input);
    expect(await store.load(missingId)).toEqual(saved);

    const own = input.battle.own[0];
    assert(own);
    const changed = editBattle(
      input,
      setSelection(input.battle, "own", own.id, {
        status: "unknown",
        order: null,
      }),
    );
    const changedBefore = structuredClone(changed);
    await expect(store.save(missingId, null, changed)).rejects.toThrow(
      "Local battle conflict",
    );
    expect(changed).toEqual(changedBefore);
    expect(await store.load(missingId)).toEqual(saved);
  });

  it("rejects invalid saves without changing stored rows", async () => {
    const store = await createDemoBattleStore();
    const before = await store.list();
    const loaded = await store.load(presentBattle.id);
    assert(loaded);
    const wrongId = fixtureBattle();
    wrongId.id = uuidSchema.parse(missingId);

    await expect(
      store.save(presentBattle.id, 0, createBattleEditor(wrongId)),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      store.save(presentBattle.id, -1, loaded.editor),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      store.save(presentBattle.id, 0, { invalid: true }),
    ).rejects.toBeInstanceOf(TypeError);
    const changedStart = structuredClone(loaded.editor);
    changedStart.battle.startedAt = "2026-12-31T00:00:00.000Z";
    await expect(
      store.save(presentBattle.id, 0, changedStart),
    ).rejects.toBeInstanceOf(TypeError);
    const changedRevision = structuredClone(loaded.editor);
    changedRevision.battle.revision += 1;
    await expect(
      store.save(presentBattle.id, 0, changedRevision),
    ).rejects.toBeInstanceOf(TypeError);
    expect(await store.list()).toEqual(before);
  });

  it("returns null for a valid but absent id", async () => {
    const store = await createDemoBattleStore();
    const pending = store.load(missingId);

    expect(pending).toBeInstanceOf(Promise);
    expect(await pending).toBeNull();
  });

  it("rejects resetting an unknown scene without changing stored rows", async () => {
    const store = await createDemoBattleStore();
    const before = await store.list();
    const pending = store.reset(missingId);

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toBeInstanceOf(TypeError);
    expect(await store.list()).toEqual(before);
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

  it("rejects all operations after close", async () => {
    const store = await createDemoBattleStore();
    const loaded = await store.load(presentBattle.id);
    assert(loaded);

    store.close();
    store.close();
    await expect(store.list()).rejects.toThrow("Demo battle store closed");
    await expect(store.load(presentBattle.id)).rejects.toThrow(
      "Demo battle store closed",
    );
    await expect(store.reset(presentBattle.id)).rejects.toThrow(
      "Demo battle store closed",
    );
    await expect(
      store.save(presentBattle.id, 0, loaded.editor),
    ).rejects.toThrow("Demo battle store closed");
  });

  it("has no persistence, browser API, or normal sync connection", async () => {
    const store = await createDemoBattleStore();
    const source = readFileSync(
      new URL("./battles.ts", import.meta.url),
      "utf8",
    );

    expect(store).not.toHaveProperty("adopt");
    expect(store).not.toHaveProperty("recover");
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

function fixtureBattle(index = 0): Battle {
  const battle = expectedBattles[index];
  assert(battle);
  return structuredClone(battle);
}

function firstOpponent(battle: Battle) {
  const opponent = battle.opponent[0];
  assert(opponent);
  return opponent;
}

function firstOwn(battle: Battle) {
  const own = battle.own[0];
  assert(own);
  return own;
}

function firstPokemon(battle: Battle, index: number) {
  const pokemon = battle.latest?.pokemon[index];
  assert(pokemon);
  return pokemon.state;
}

function rowFromBattle(battle: Battle): DemoLocalBattle {
  return { id: battle.id, sequence: 0, editor: createBattleEditor(battle) };
}

function calculateTargets(
  catalog: BattleCatalog,
  battle: Battle,
  ownId: string,
  opponentId: string,
  ownMoves: string[],
  opponentMoves: string[],
) {
  const assumption = opponentBaseline(catalog, battle, opponentId);
  const rows = battleCalculations(catalog, battle, assumption, false, {
    own: ownId,
    opponent: opponentId,
  });
  const summarize = (side: "own" | "opponent") => {
    const sideRows = rows.filter((row) => row.side === side);
    const ranges = Object.fromEntries(
      [...new Set(sideRows.map(({ moveId }) => moveId))].map((moveId) => {
        const damages = sideRows
          .filter((row) => row.moveId === moveId && !row.critical)
          .flatMap((row) => {
            const result = calculateDamage(
              catalog,
              battle.versions,
              row.context,
            );
            if (!("distribution" in result))
              throw new Error(`Unsupported calculation for ${moveId}`);
            return result.distribution.outcomes.map(({ damage }) => damage);
          });
        return [moveId, [Math.min(...damages), Math.max(...damages)]] as const;
      }),
    );
    return {
      moves: [...(ranges ? Object.keys(ranges) : [])].sort(),
      attackerIds: [
        ...new Set(sideRows.map(({ context }) => context.attacker.id)),
      ],
      defenderIds: [
        ...new Set(sideRows.map(({ context }) => context.defender.id)),
      ],
      ranges,
    };
  };

  const own = summarize("own");
  const opponent = summarize("opponent");
  expect(own.moves).toEqual([...ownMoves].sort());
  expect(opponent.moves).toEqual([...opponentMoves].sort());
  expect(own.attackerIds).toEqual([ownId]);
  expect(own.defenderIds).toEqual([opponentId]);
  expect(opponent.attackerIds).toEqual([opponentId]);
  expect(opponent.defenderIds).toEqual([ownId]);
  return { own, opponent };
}

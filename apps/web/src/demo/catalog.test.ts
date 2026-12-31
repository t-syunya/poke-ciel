import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { calculateDamage } from "../../../../packages/battle-engine/src/calculation";
import rawCatalog from "../../../../tests/fixtures/m04-catalog.json";
import type { BattleCatalog } from "../BattleCalculation";
import {
  battleCalculations,
  opponentBaseline,
} from "../battleCalculationModel";
import { createDemoBattleStore } from "./battles";
import { createDemoBattleCatalog, validateDemoBattleCatalog } from "./catalog";

const expectedMaster = {
  ...structuredClone(rawCatalog.master),
  rulesets: [
    ...structuredClone(rawCatalog.master.rulesets),
    {
      bannedCombinations: [],
      evidence: "synthetic demo only",
      id: "syntheticdemo",
      itemClause: true,
      items: ["choiceband"],
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      maxTeam: 6,
      minLevel: 50,
      minTeam: 1,
      species: ["alpha", "beta"],
      speciesClause: false,
      unsupported: [],
      verified: true,
    },
  ],
} as BattleCatalog;
const ledgerSpecies = {
  alpha: { id: "garchomp", nameJa: "ガブリアス" },
  beta: { id: "rotomwash", nameJa: "ウォッシュロトム" },
} as const;
const mapSpeciesId = (id: string) =>
  Object.hasOwn(ledgerSpecies, id)
    ? ledgerSpecies[id as keyof typeof ledgerSpecies].id
    : id;
const rawMaster = structuredClone(rawCatalog.master);

for (const species of expectedMaster.species) {
  const mapped = ledgerSpecies[species.id as keyof typeof ledgerSpecies];
  if (mapped) Object.assign(species, mapped);
}
for (const ruleset of expectedMaster.rulesets)
  ruleset.species = ruleset.species.map(mapSpeciesId);

expectTypeOf(validateDemoBattleCatalog).parameter(0).toEqualTypeOf<unknown>();
expectTypeOf(validateDemoBattleCatalog).returns.toEqualTypeOf<
  Promise<BattleCatalog>
>();
expectTypeOf(createDemoBattleCatalog).returns.toEqualTypeOf<
  Promise<BattleCatalog>
>();

describe("demo battle catalog", () => {
  it("supplies the synthetic fixture with consistent Japanese data", async () => {
    const catalog = await createDemoBattleCatalog();

    expect(catalog).toEqual(expectedMaster);
    expect(rawCatalog.master.rulesets.map(({ id }) => id)).toEqual([
      "synthetic",
    ]);
    expect(expectedMaster).toMatchObject({
      dataVersion: "m04-synthetic",
      sources: [{ url: "fixture:m04", license: "synthetic test only" }],
    });
    expect(catalog.rulesets.map(({ id }) => id)).toEqual([
      "synthetic",
      "syntheticdemo",
    ]);

    const names = (entries: { id: string; nameJa?: string }[]) =>
      Object.fromEntries(entries.map(({ id, nameJa }) => [id, nameJa]));
    const abilityNames = names(catalog.abilities);
    const moveNames = names(catalog.moves);
    const typeNames = names(catalog.types);
    const typeById = new Map(catalog.types.map((type) => [type.id, type]));
    const speciesMoves = (species: BattleCatalog["species"][number]) =>
      (
        species as BattleCatalog["species"][number] & {
          moves: string[];
        }
      ).moves;

    expect(names(catalog.species)).toEqual({
      garchomp: "ガブリアス",
      rotomwash: "ウォッシュロトム",
    });
    expect(abilityNames).toEqual({ pressure: "試験特性" });
    expect(moveNames).toEqual({
      bodyslam: "試験技二",
      tackle: "試験技一",
    });
    expect(typeNames).toEqual({ normal: "試験タイプ" });

    for (const species of catalog.species) {
      expect(species.abilities.map((id) => abilityNames[id])).toEqual([
        "試験特性",
      ]);
      expect([...species.learnset].sort()).toEqual(["bodyslam", "tackle"]);
      expect([...speciesMoves(species)].sort()).toEqual(["bodyslam", "tackle"]);
      expect(species.types.map((id) => typeNames[id])).toEqual(["試験タイプ"]);
    }
    expect(catalog.moves.every(({ type }) => typeById.has(type))).toBe(true);
    expect(typeById.get("normal")?.effectiveness).toEqual({ normal: 1 });
  });

  it("rejects invalid, mismatched, and incomplete catalogs with TypeError", async () => {
    const incomplete = structuredClone(rawCatalog);
    delete (incomplete.master as Partial<typeof incomplete.master>).abilities;

    for (const input of [
      null,
      { ...rawCatalog, sha256: "0".repeat(64) },
      { ...rawCatalog, dataVersion: "other" },
      incomplete,
    ])
      await expect(validateDemoBattleCatalog(input)).rejects.toBeInstanceOf(
        TypeError,
      );
  });

  it("returns independent copies", async () => {
    const input = structuredClone(rawCatalog);
    const first = await validateDemoBattleCatalog(input);
    const firstSpecies = first.species[0];
    const firstMove = first.moves[0];
    assert(firstSpecies && firstMove);

    first.species.length = 0;
    firstMove.nameJa = "changed";

    expect(input).toEqual(rawCatalog);
    expect(rawCatalog.master).toEqual(rawMaster);
    const second = await createDemoBattleCatalog();
    expect(second).toEqual(expectedMaster);
    expect(second).not.toBe(first);
    expect(second.species[0]).not.toBe(firstSpecies);
  });

  it("calculates both directions from the demo opponent's revealed moves", async () => {
    const { battle, catalog } = await demoBattle();
    const own = battle.own[0];
    const opponent = battle.opponent[0];
    assert(own?.startBuild && opponent);

    expect(opponent.revealed.moves).toHaveLength(2);
    expect(opponent.revealed.moves).toEqual(
      expect.arrayContaining(["bodyslam", "tackle"]),
    );
    const assumption = opponentBaseline(catalog, battle, opponent.id);
    const rows = battleCalculations(catalog, battle, assumption, false);

    expect(rows).toHaveLength(8);
    for (const side of ["own", "opponent"] as const) {
      const sideRows = rows.filter((row) => row.side === side);
      expect(sideRows.map(({ moveId }) => moveId).sort()).toEqual([
        "bodyslam",
        "bodyslam",
        "tackle",
        "tackle",
      ]);
      for (const row of sideRows) {
        expect(row.context.attacker.id).toBe(
          side === "own" ? own.id : opponent.id,
        );
        expect(row.context.defender.id).toBe(
          side === "own" ? opponent.id : own.id,
        );
        expect(
          calculateDamage(catalog, battle.versions, row.context),
        ).toMatchObject({ status: "partial", verified: false });
      }
    }
  });

  it("fails explicitly for catalog version and species mismatches", async () => {
    const { battle, catalog } = await demoBattle();
    const own = battle.own[0];
    const opponent = battle.opponent[0];
    assert(own?.startBuild && opponent);
    const assumption = opponentBaseline(catalog, battle, opponent.id);
    const calculate = (master: BattleCatalog) =>
      battleCalculations(master, battle, assumption, false);

    expect(() => calculate({ ...catalog, dataVersion: "other" })).toThrow(
      TypeError,
    );
    expect(() => calculate({ ...catalog, dataVersion: "other" })).toThrow(
      "Catalog version mismatch",
    );

    for (const speciesId of [own.speciesId, opponent.speciesId]) {
      const missing = {
        ...catalog,
        species: catalog.species.filter((row) => row.id !== speciesId),
      };
      expect(() => calculate(missing)).toThrow(TypeError);
      expect(() => calculate(missing)).toThrow("Catalog species unavailable");
    }
  });

  it("has no persistence, browser API, or normal data connection", () => {
    const source = readFileSync(
      new URL("./catalog.ts", import.meta.url),
      "utf8",
    );

    expect(source).toMatch(/tests\/fixtures\/m04-catalog\.json/);
    expect(source).not.toMatch(
      /\b(?:localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest|WebSocket|BroadcastChannel|EventSource)\b|\bcaches\s*\.|navigator\s*\.\s*(?:serviceWorker|storage)|document\s*\.\s*cookie|https?:\/\//,
    );
    expect(source).not.toMatch(
      /\b(?:battleLocal|battleSync|SyncSession)\b|["'][^"']*(?:packages\/master\/data|\/api\/|\/sync)[^"']*["']/,
    );
  });
});

async function demoBattle() {
  const [entry] = await (await createDemoBattleStore()).list();
  assert(entry);
  return {
    battle: entry.editor.battle,
    catalog: await createDemoBattleCatalog(),
  };
}

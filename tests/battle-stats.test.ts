import { describe, expect, it } from "vitest";
import {
  calculateStats,
  validatePokemon,
} from "../packages/battle-engine/src/index";
import type { StatMaster } from "../packages/battle-engine/src/stats";
import fixture from "./fixtures/calc-spike.json";
import rawBuild from "./fixtures/domain/build-v1.json";

const master: StatMaster = {
  species: [
    {
      id: "synthetic",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 },
      abilities: ["ability"],
      learnset: ["synthetic"],
      requiredItems: [],
    },
  ],
  rulesets: [
    {
      id: "test",
      verified: true,
      unsupported: [],
      species: ["synthetic"],
      items: ["item"],
      minLevel: 1,
      maxLevel: 100,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
const build = {
  ...rawBuild,
  natureId: "hardy",
  abilityId: "ability",
  statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
};

describe("Champions stats", () => {
  it("calculates all six stats without trusting cached build stats", () => {
    expect(calculateStats(master, "test", build)).toEqual({
      status: "success",
      stats: { hp: 155, atk: 100, def: 100, spa: 100, spd: 100, spe: 100 },
      verified: false,
    });
  });
  it("matches every applicable pinned Showdown stat fixture", () => {
    for (const row of fixture.statRows) {
      const key = row.stat as keyof typeof build.statPoints;
      const data = structuredClone(master);
      const species = data.species[0];
      if (!species) throw new Error("Missing fixture species");
      species.baseStats[key] = row.base;
      const result = calculateStats(data, "test", {
        ...build,
        natureId: row.nature.toLowerCase(),
        statPoints: { ...build.statPoints, [key]: row.points },
      });
      if (key === "hp" && row.base === 1) {
        expect(result.status).toBe("unsupported");
      } else {
        expect(result.status).toBe("success");
        if (result.status === "success")
          expect(result.stats[key]).toBe(row.showdown);
      }
    }
  });
  it("applies all nature axes and floors fractional results", () => {
    for (const [nature, plus, minus] of [
      ["lonely", "atk", "def"],
      ["timid", "spe", "atk"],
      ["modest", "spa", "atk"],
      ["calm", "spd", "atk"],
    ] as const) {
      const result = calculateStats(master, "test", {
        ...build,
        natureId: nature,
        statPoints: { ...build.statPoints, [plus]: 1 },
      });
      expect(result.status).toBe("success");
      if (result.status === "success") {
        expect(result.stats[plus]).toBe(111);
        expect(result.stats[minus]).toBe(90);
      }
    }
  });
  it("keeps unknown and unverified conditions out of numerical results", () => {
    for (const change of [
      { natureId: null },
      { statPoints: null },
      { level: 49 },
      { natureId: "unknown" },
    ]) {
      expect(
        calculateStats(master, "test", { ...build, ...change }).status,
      ).toBe("unsupported");
    }
    expect(calculateStats(master, "missing", build).status).toBe("unsupported");
    const corrupt = structuredClone(master);
    const species = corrupt.species[0];
    if (!species) throw new Error("Missing fixture species");
    species.baseStats.atk = NaN;
    expect(calculateStats(corrupt, "test", build).status).toBe("unsupported");
  });
  it("validates illegal builds and point boundaries", () => {
    for (const points of [0, 1, 31, 32])
      expect(
        validatePokemon(master, "test", {
          ...build,
          statPoints: { ...build.statPoints, atk: points },
        }).status,
      ).toBe("legal");
    for (const change of [
      { statPoints: { ...build.statPoints, atk: 33 } },
      { statPoints: { hp: 32, atk: 32, def: 3, spa: 0, spd: 0, spe: 0 } },
      { speciesId: "missing" },
      { abilityId: null },
      { itemId: "missing" },
      { moves: [] },
      { moves: ["synthetic", "synthetic"] },
      { moves: ["missing"] },
      { level: NaN },
      { natureId: "missing" },
    ])
      expect(
        validatePokemon(master, "test", { ...build, ...change }).status,
      ).toBe("illegal");
    const restricted = structuredClone(master);
    const species = restricted.species[0];
    const rule = restricted.rulesets[0];
    if (!species || !rule) throw new Error("Missing fixture");
    species.requiredItems = ["item"];
    expect(validatePokemon(restricted, "test", build).reasons).toContain(
      "Required form item",
    );
    rule.bannedCombinations = [["synthetic"]];
    expect(
      validatePokemon(restricted, "test", { ...build, itemId: "item" }).reasons,
    ).toContain("Move combination");
    rule.unsupported = ["unknown"];
    expect(validatePokemon(restricted, "test", build).status).toBe(
      "unsupported",
    );
  });
  it("distinguishes unrestricted validation from rule-specific checks", () => {
    const unconstrained = {
      ...build,
      speciesId: "missing",
      itemId: "missing",
      abilityId: "missing",
      natureId: "missing",
      level: 1,
      moves: ["missing", "missing"],
      statPoints: { hp: 32, atk: 32, def: 3, spa: 0, spd: 0, spe: 0 },
    };
    for (const rulesetId of ["", "未選択"]) {
      expect(validatePokemon(master, rulesetId, unconstrained)).toEqual({
        status: "unrestricted",
        reasons: [],
      });
      expect(calculateStats(master, rulesetId, build).status).toBe(
        "unsupported",
      );
      expect(
        validatePokemon(master, rulesetId, { ...build, statPoints: null }),
      ).toEqual({ status: "illegal", reasons: ["Stat points"] });
      expect(
        validatePokemon(master, rulesetId, { ...build, level: 0 }),
      ).toEqual({ status: "illegal", reasons: ["Invalid domain build"] });
    }
    expect(validatePokemon(master, "unknown", build)).toEqual({
      status: "unsupported",
      reasons: ["Unknown or unsupported ruleset"],
    });
    expect(validatePokemon(master, "test", unconstrained).status).toBe(
      "illegal",
    );
  });
});

// DaWoblefet and Nails' Champions Grass Knot trial (April 2026).
// Only the reported stat, its neutral nature and zero points are under test.
it.each([
  { id: "alakazammega", key: "spa", base: 175, observed: 195 },
  { id: "torterra", key: "spd", base: 85, observed: 105 },
] as const)("matches the reported $id $key in the cartridge trial", ({
  id,
  key,
  base,
  observed,
}) => {
  const data = structuredClone(master);
  const species = data.species[0];
  const ruleset = data.rulesets[0];
  if (!species || !ruleset) throw new Error("Missing baseline fixture");
  species.id = id;
  species.baseStats[key] = base;
  ruleset.species = [id];
  const result = calculateStats(data, "test", { ...build, speciesId: id });
  expect(result.status).toBe("success");
  if (result.status === "success") expect(result.stats[key]).toBe(observed);
});

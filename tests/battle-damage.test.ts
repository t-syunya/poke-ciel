import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createBattleCalculationRunner } from "../apps/web/src/battleCalculationModel";
import {
  inferenceCalculations,
  inferenceCalculationVersions,
} from "../apps/web/src/inferenceCalculationModel";
import { runMatchupBatch } from "../packages/battle-engine/src/batch-runtime";
import { mixDamageDistribution } from "../packages/battle-engine/src/distribution";
import { createEngineRegistry } from "../packages/battle-engine/src/engine-registry";
import {
  calculateBulk,
  calculateDamage,
  calculateKOChance,
  calculateMatchups,
  calculateMoves,
  calculateSpeed,
  type DamageMaster,
} from "../packages/battle-engine/src/index";
import { calculateMoveDistribution } from "../packages/battle-engine/src/move-distribution";
import { bindPinnedEngine } from "../packages/battle-engine/src/pinned-engine";
import * as statCalculation from "../packages/battle-engine/src/stats";
import { calculateUnconditionalDamage } from "../packages/battle-engine/src/unconditional-damage";
import { startMatchupWorker } from "../packages/battle-engine/src/worker-browser";
import { installCalculationWorker } from "../packages/battle-engine/src/worker-install";
import { calculateDamage as calculateV1Damage } from "../packages/battle-engine/versions/v1/battle-engine/src/damage";
import {
  type Context,
  calculationResultSchema,
  canExclude,
  contextSchema,
  observationSchema,
  showdownIdSchema,
  type WorkerResponse,
  workerResponseSchema,
} from "../packages/domain/src/index";
import fixture from "./fixtures/calc-spike.json";
import rawBuild from "./fixtures/domain/build-v1.json";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing fixture entry");
  return value;
}

const versions = {
  rulesetId: "test",
  dataVersion: "fixed",
  engineVersion: "test1",
};
const points = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const moves = ["bodyslam", "flamethrower", "seismictoss", "pinmissile"];
const master: DamageMaster = {
  dataVersion: "fixed",
  species: [
    {
      id: "charizard",
      baseStats: { hp: 78, atk: 84, def: 78, spa: 109, spd: 85, spe: 100 },
      types: ["fire", "flying"],
      abilities: ["pressure"],
      learnset: moves,
    },
    {
      id: "snorlax",
      baseStats: { hp: 160, atk: 110, def: 65, spa: 65, spd: 110, spe: 30 },
      types: ["normal"],
      abilities: ["immunity"],
      learnset: moves,
    },
  ],
  moves: [
    {
      id: "bodyslam",
      type: "normal",
      category: "physical",
      basePower: 85,
      accuracy: 100,
      critRatio: 1,
    },
    { id: "flamethrower", type: "fire", category: "special", basePower: 90 },
    { id: "seismictoss", type: "fighting", category: "physical", basePower: 0 },
    { id: "pinmissile", type: "grass", category: "physical", basePower: 25 },
  ],
  types: [
    { id: "normal", effectiveness: { normal: 1, ghost: 0 } },
    { id: "fire", effectiveness: { normal: 1, fire: 0.5, grass: 2 } },
    { id: "fighting", effectiveness: { normal: 2, ghost: 0 } },
  ],
  rulesets: [
    {
      id: "test",
      verified: true,
      unsupported: [],
      species: ["charizard", "snorlax"],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
const state = {
  currentHp: { kind: "exact", value: 100, full: false, fainted: false },
  ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
  status: "healthy",
  abilityId: "pressure",
  itemId: null,
};

it("records applied corrections per branch without mistaking fixed damage or immunity for ordinary damage", () => {
  const c = context();
  c.attackerState.status = "brn";
  c.attackerState.ranks.atk = -1;
  c.defenderState.ranks.def = 1;
  c.defenderScreens.reflect = true;
  c.attackerState.itemId = showdownIdSchema.parse("lifeorb");
  const explain = (input: Context, data = master) => {
    const result = calculateDamage(data, versions, input);
    if (result.status !== "partial")
      throw new Error("Expected supported damage");
    calculationResultSchema.parse(result);
    return result.assumptions.filter((line) => line.startsWith("補正内訳（"));
  };
  const before = structuredClone(c);
  const normal = explain(c).join(" / ");
  expect(normal).toContain("通常・各打");
  expect(normal).toContain("ランク -1 → -1");
  expect(normal).toContain("ランク 1 → 1");
  expect(normal).toContain("やけど ×0.5");
  expect(normal).toContain("壁 ×0.5（重複なし）");
  expect(normal).toContain("最終合成倍率 2662/4096");
  const critical = explain({ ...c, critical: true }).join(" / ");
  expect(critical).toContain("急所・各打");
  expect(critical).toContain("ランク -1 → 0");
  expect(critical).toContain("ランク 1 → 0");
  expect(critical).toContain("壁 急所で無視");
  expect(critical).toContain("最終合成倍率 5324/4096");
  expect(c).toEqual(before);
  const fixed = explain({
    ...c,
    moveId: showdownIdSchema.parse("seismictoss"),
  });
  expect(fixed).toHaveLength(1);
  expect(fixed[0]).toContain("固定ダメージ");
  const immune = structuredClone(master);
  required(immune.species[1]).types = ["ghost"];
  const immunity = explain(c, immune);
  expect(immunity).toHaveLength(1);
  expect(immunity[0]).toContain("タイプ無効: ダメージ0");
  c.terrain = showdownIdSchema.parse("unknown");
  expect(calculateDamage(master, versions, c)).toMatchObject({
    status: "unsupported",
  });
  expect(calculateDamage(master, versions, c)).not.toHaveProperty(
    "assumptions",
  );
});

it("preserves branch-specific corrections in ordinary and multistrike unconditional distributions", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
    accuracy: 100,
    critRatio: 1,
  });
  required(data.species[0]).learnset.push("doublehit");
  for (const id of ["bodyslam", "doublehit"]) {
    const c = context();
    c.moveId = showdownIdSchema.parse(id);
    c.attacker.moves = [c.moveId];
    c.defenderScreens.reflect = true;
    const result = calculateMoveDistribution(data, versions, c);
    if (result.status !== "partial") throw new Error("Expected mixed result");
    calculationResultSchema.parse(result);
    expect(
      result.assumptions.some(
        (line) =>
          line.startsWith("補正内訳（通常・各打）:") &&
          line.includes("壁 ×0.5"),
      ),
    ).toBe(true);
    expect(
      result.assumptions.some(
        (line) =>
          line.startsWith("補正内訳（急所・各打）:") &&
          line.includes("壁 急所で無視"),
      ),
    ).toBe(true);
  }
});

it("rounds snow Defense before Fur Coat and keeps critical weather boosts", () => {
  const data = structuredClone(master);
  required(data.species[1]).types = ["ice"];
  required(data.types[0]).effectiveness.ice = 1;
  for (const critical of [false, true]) {
    for (const furCoat of [false, true]) {
      const c = context();
      c.weather = showdownIdSchema.parse("snow");
      c.critical = critical;
      c.defenderState.ranks.def = 1;
      c.defenderState.abilityId = showdownIdSchema.parse(
        furCoat ? "furcoat" : "immunity",
      );
      let defense = Math.ceil(
        Math.floor(85 * (critical ? 1 : 1.5)) * 1.5 - 0.5,
      );
      if (furCoat) defense *= 2;
      let base = Math.floor(Math.floor((22 * 85 * 104) / defense) / 50) + 2;
      if (critical) base = Math.floor(base * 1.5);
      const counts = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        const damage = Math.max(1, Math.floor((base * roll) / 100));
        counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
      }
      expect(outcomes(c, data)).toEqual(
        [...counts].map(([damage, probability]) => ({ damage, probability })),
      );
    }
  }
});

it("accepts the same sandstorm weather in damage and Sand Rush speed", () => {
  const weather = "sandstorm";
  const c = context();
  c.weather = showdownIdSchema.parse(weather);
  expect(calculateDamage(master, versions, c).status).toBe("partial");
  const speedState = { ...c.attackerState, abilityId: "sandrush" };
  const normal = calculateSpeed(master, "test", c.attacker, speedState, {
    weather: "none",
    tailwind: false,
  });
  const sand = calculateSpeed(master, "test", c.attacker, speedState, {
    weather,
    tailwind: false,
  });
  if (normal.status !== "success") throw new Error("Expected speed");
  expect(sand).toMatchObject({ status: "success", speed: normal.speed * 2 });
});

it("limits sand and snow to their selected stat and leaves fixed damage unchanged", () => {
  const data = structuredClone(master);
  for (const chart of data.types)
    Object.assign(chart.effectiveness, { rock: 1, ice: 1 });
  for (const weather of ["sandstorm", "snow"]) {
    for (const type of ["normal", "rock", "ice"]) {
      required(data.species[1]).types = [type];
      for (const move of ["bodyslam", "flamethrower", "seismictoss"]) {
        const c = context();
        c.moveId = showdownIdSchema.parse(move);
        const normal = outcomes(c, data);
        c.weather = showdownIdSchema.parse(weather);
        const boosted =
          (weather === "sandstorm" &&
            type === "rock" &&
            move === "flamethrower") ||
          (weather === "snow" && type === "ice" && move === "bodyslam");
        if (boosted)
          expect(outcomes(c, data)[0]?.damage).toBeLessThan(
            required(normal[0]).damage,
          );
        else expect(outcomes(c, data)).toEqual(normal);
      }
    }
  }
  const c = context();
  c.weather = showdownIdSchema.parse("hail");
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("applies Fur Coat to Defense after ranks, including Psyshock and critical hits", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "psyshock",
    type: "psychic",
    category: "special",
    basePower: 80,
  });
  data.types.push({ id: "psychic", effectiveness: { normal: 1 } });
  required(data.species[0]).learnset.push("psyshock");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("psyshock");
  c.defenderState.abilityId = showdownIdSchema.parse("furcoat");
  for (const [id, power, attack, physical] of [
    ["bodyslam", 85, 104, true],
    ["psyshock", 80, 129, false],
  ] as const) {
    c.moveId = showdownIdSchema.parse(id);
    for (const rank of [-1, 0, 1, 6]) {
      c.defenderState.ranks.def = rank;
      for (const critical of [false, true]) {
        c.critical = critical;
        c.attackerState.status = "brn";
        c.defenderScreens.reflect = true;
        c.defenderScreens.lightScreen = true;
        const effectiveRank = critical ? Math.min(0, rank) : rank;
        const defense =
          2 *
          Math.floor(
            85 *
              (effectiveRank >= 0
                ? (2 + effectiveRank) / 2
                : 2 / (2 - effectiveRank)),
          );
        let base =
          Math.floor(Math.floor((22 * power * attack) / defense) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const counts = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.floor((base * roll) / 100);
          if (physical) damage = Math.ceil(damage / 2 - 0.5);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          damage = Math.max(1, damage);
          counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...counts].map(([damage, probability]) => ({ damage, probability })),
        );
        expect(calculateDamage(data, versions, c)).toMatchObject({
          status: "partial",
          verified: false,
        });
      }
    }
  }
  c.defenderState.ranks.def = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("does not apply Fur Coat to special Defense, fixed damage or the attacker", () => {
  const c = context();
  for (const id of ["flamethrower", "seismictoss"] as const) {
    c.moveId = showdownIdSchema.parse(id);
    const normal = outcomes(c);
    c.defenderState.abilityId = showdownIdSchema.parse("furcoat");
    expect(outcomes(c)).toEqual(normal);
    c.defenderState.abilityId = showdownIdSchema.parse("pressure");
  }
  c.moveId = showdownIdSchema.parse("bodyslam");
  const normal = outcomes(c);
  c.attackerState.abilityId = showdownIdSchema.parse("furcoat");
  expect(outcomes(c)).toEqual(normal);
  c.defenderState.abilityId = null;
  expect(calculateDamage(master, versions, c).status).toBe("unsupported");
});

it("applies Technician to resolved power at 60 but not 61, before damage rolls", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "eruption",
    type: "fire",
    category: "special",
    basePower: 150,
  });
  required(data.species[0]).learnset.push("eruption");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("eruption");
  c.moveId = showdownIdSchema.parse("eruption");
  c.attackerState.abilityId = showdownIdSchema.parse("technician");
  // Max HP 153: HP 62/63 resolves to power 60/61. HP 1 resolves to 1.
  for (const [hp, power] of [
    [1, 1],
    [62, 90],
    [63, 61],
    [153, 150],
  ] as const) {
    c.attackerState.currentHp = {
      kind: "exact",
      value: hp,
      full: hp === 153,
      fainted: false,
    };
    for (const critical of [false, true]) {
      c.critical = critical;
      c.defenderScreens.lightScreen = true;
      let base = Math.floor(Math.floor((22 * power * 129) / 130) / 50) + 2;
      if (critical) base = Math.floor(base * 1.5);
      const expected = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        let damage = Math.ceil(Math.floor((base * roll) / 100) * 1.5 - 0.5);
        if (!critical) damage = Math.ceil(damage / 2 - 0.5);
        damage = Math.max(1, damage);
        expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
      }
      expect(outcomes(c, data)).toEqual(
        [...expected].map(([damage, probability]) => ({ damage, probability })),
      );
    }
  }
  c.attackerState.currentHp = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("applies Technician per strike and leaves fixed damage, defenders and immunity unchanged", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
  });
  required(data.species[0]).learnset.push("doublehit");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("doublehit");
  c.moveId = showdownIdSchema.parse("doublehit");
  c.attackerState.abilityId = showdownIdSchema.parse("technician");
  // Each strike uses power 52 (52.5 rounds down), not total power 70.
  const base = Math.floor(Math.floor((22 * 52 * 104) / 85) / 50) + 2;
  const expected = new Map<number, number>();
  for (let first = 85; first <= 100; first++)
    for (let second = 85; second <= 100; second++) {
      const damage =
        Math.floor((base * first) / 100) + Math.floor((base * second) / 100);
      expected.set(damage, (expected.get(damage) ?? 0) + 1 / 256);
    }
  expect(outcomes(c, data)).toEqual(
    [...expected].map(([damage, probability]) => ({ damage, probability })),
  );
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c, data)).toEqual([{ damage: 50, probability: 1 }]);
  c.moveId = showdownIdSchema.parse("bodyslam");
  const ordinary = outcomes(c, data);
  c.attackerState.abilityId = showdownIdSchema.parse("pressure");
  expect(outcomes(c, data)).toEqual(ordinary);
  c.moveId = showdownIdSchema.parse("doublehit");
  const unboosted = outcomes(c, data);
  c.defenderState.abilityId = showdownIdSchema.parse("technician");
  expect(outcomes(c, data)).toEqual(unboosted);
  c.attackerState.abilityId = showdownIdSchema.parse("technician");
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  c.attackerState.abilityId = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("selects Body Press and Foul Play stats without borrowing the source's effects", () => {
  for (const [id, type, power, rawAttack] of [
    ["bodypress", "fighting", 80, 98],
    ["foulplay", "dark", 95, 130],
  ] as const) {
    const data = structuredClone(master);
    data.moves.push({
      id,
      type,
      category: "physical",
      basePower: power,
      accuracy: 100,
      critRatio: 1,
    });
    data.types = [{ id: type, effectiveness: { normal: 1, ghost: 0 } }];
    required(data.species[0]).learnset.push(id);
    const c = context();
    c.moveId = showdownIdSchema.parse(id);
    c.attacker.moves = [c.moveId];
    // Neither the unused attack rank nor the defender's attack modifiers
    // belong to the selected source stat. Snow must not boost Body Press.
    c.attackerState.ranks.atk = null;
    c.defenderState.abilityId = showdownIdSchema.parse("hugepower");
    c.defenderState.itemId = showdownIdSchema.parse("choiceband");
    c.weather = showdownIdSchema.parse("snow");
    required(data.species[0]).types = ["ice"];
    for (let rank = -6; rank <= 6; rank++) {
      if (id === "bodypress") c.attackerState.ranks.def = rank;
      else c.defenderState.ranks.atk = rank;
      for (const critical of [false, true]) {
        c.critical = critical;
        for (const burn of [false, true]) {
          c.attackerState.status = burn ? "brn" : "healthy";
          // A burned source Pokemon does not halve Foul Play damage.
          c.defenderState.status = burn ? "healthy" : "brn";
          for (const band of [false, true]) {
            c.attackerState.itemId = band
              ? showdownIdSchema.parse("choiceband")
              : null;
            c.defenderScreens.reflect = true;
            const effectiveRank = critical ? Math.max(0, rank) : rank;
            let attack = Math.floor(
              rawAttack *
                (effectiveRank >= 0
                  ? (2 + effectiveRank) / 2
                  : 2 / (2 - effectiveRank)),
            );
            if (band) attack = Math.ceil(attack * 1.5 - 0.5);
            let base =
              Math.floor(Math.floor((22 * power * attack) / 85) / 50) + 2;
            if (critical) base = Math.floor(base * 1.5);
            const counts = new Map<number, number>();
            for (let roll = 85; roll <= 100; roll++) {
              let damage = Math.floor((base * roll) / 100);
              if (burn) damage = Math.ceil(damage / 2 - 0.5);
              if (!critical) damage = Math.ceil(damage / 2 - 0.5);
              damage = Math.max(1, damage);
              counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
            }
            const before = structuredClone(c);
            expect(outcomes(c, data)).toEqual(
              [...counts].map(([damage, probability]) => ({
                damage,
                probability,
              })),
            );
            expect(c).toEqual(before);
          }
        }
      }
    }
    if (id === "bodypress") c.attackerState.ranks.def = null;
    else c.defenderState.ranks.atk = null;
    expect(calculateDamage(data, versions, c).status).toBe("unsupported");
    if (id === "bodypress") c.attackerState.ranks.def = 0;
    else c.defenderState.ranks.atk = 0;
    required(data.species[1]).types = ["ghost"];
    expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
    required(data.moves.at(-1)).basePower++;
    expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  }
});

it("uses defense for Psyshock while retaining special ranks and screens", () => {
  const data = structuredClone(master);
  data.moves = [
    { id: "psyshock", type: "psychic", category: "special", basePower: 80 },
  ];
  data.types = [{ id: "psychic", effectiveness: { normal: 1, dark: 0 } }];
  required(data.species[0]).learnset.push("psyshock");
  const c = context();
  c.moveId = showdownIdSchema.parse("psyshock");
  c.attacker.moves = [c.moveId];
  c.attackerState.ranks.atk = 6;
  c.attackerState.ranks.spa = -1;
  c.defenderState.ranks.def = 1;
  c.defenderState.ranks.spd = -6;
  for (const critical of [false, true]) {
    c.critical = critical;
    for (const burn of [false, true]) {
      c.attackerState.status = burn ? "brn" : "healthy";
      for (const screen of ["reflect", "lightScreen", "auroraVeil"] as const) {
        c.defenderScreens = {
          reflect: false,
          lightScreen: false,
          auroraVeil: false,
        };
        c.defenderScreens[screen] = true;
        // SpA 129 (-1 => 86), Def 85 (+1 => 127); critical ignores both ranks.
        const attack = critical ? 129 : 86;
        const defense = critical ? 85 : 127;
        let base =
          Math.floor(Math.floor((22 * 80 * attack) / defense) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const expected = new Map<number, number>();
        for (let random = 85; random <= 100; random++) {
          let damage = Math.floor((base * random) / 100);
          if (!critical && screen !== "reflect")
            damage = Math.ceil(damage / 2 - 0.5);
          expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...expected].map(([damage, probability]) => ({
            damage,
            probability,
          })),
        );
      }
    }
  }
  c.defenderState.ranks.def = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.defenderState.ranks.def = 0;
  c.defenderState.ranks.spd = null;
  expect(calculateDamage(data, versions, c).status).toBe("partial");
  required(data.species[1]).types = ["dark"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  required(data.moves[0]).category = "physical";
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("rejects changed fixed-damage master semantics before returning numbers", () => {
  for (const [id, type, category, damage] of [
    ["seismictoss", "fighting", "physical", 50],
    ["nightshade", "ghost", "special", 50],
    ["dragonrage", "dragon", "special", 40],
    ["sonicboom", "normal", "special", 20],
  ] as const) {
    const data = structuredClone(master);
    data.moves = [{ id, type, category, basePower: 0 }];
    data.types = [{ id: type, effectiveness: { normal: 1, ghost: 0 } }];
    required(data.species[0]).learnset.push(id);
    const c = context();
    c.moveId = showdownIdSchema.parse(id);
    c.attacker.moves = [c.moveId];
    expect(outcomes(c, data)).toEqual([{ damage, probability: 1 }]);
    for (const change of [
      { category: "status" },
      { category: category === "physical" ? "special" : "physical" },
      { basePower: 1 },
      { basePower: NaN },
      { type: "water" },
    ]) {
      const altered = structuredClone(data);
      Object.assign(required(altered.moves[0]), change);
      const result = calculateDamage(altered, versions, c);
      expect(result.status).toBe("unsupported");
      expect(result).not.toHaveProperty("distribution");
    }
    required(data.species[1]).types = ["ghost"];
    expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  }
});

it("doubles Brine at half defender HP and rejects uncertain execution HP", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "brine",
    type: "water",
    category: "special",
    basePower: 65,
  });
  data.types.push({ id: "water", effectiveness: { normal: 1 } });
  required(data.species[0]).learnset.push("brine");
  const c = context();
  c.moveId = showdownIdSchema.parse("brine");
  c.attacker.moves[3] = c.moveId;
  // Snorlax has 235 HP; also test an even 236 HP maximum.
  for (const points of [0, 1]) {
    c.defender.statPoints = {
      hp: points,
      atk: 0,
      def: 0,
      spa: 0,
      spd: 0,
      spe: 0,
    };
    const maxHp = 235 + points;
    for (const hp of [1, 117, 118, 119, maxHp]) {
      c.defenderState.currentHp = {
        kind: "exact",
        value: hp,
        full: hp === maxHp,
        fainted: false,
      };
      for (const critical of [false, true]) {
        c.critical = critical;
        c.defenderScreens.lightScreen = true;
        const power = hp * 2 <= maxHp ? 130 : 65;
        let base = Math.floor(Math.floor((22 * power * 129) / 130) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const counts = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.floor((base * roll) / 100);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...counts].map(([damage, probability]) => ({ damage, probability })),
        );
        expect(calculateDamage(data, versions, c)).toMatchObject({
          status: "partial",
          verified: false,
          assumptions: expect.arrayContaining([
            "Power uses exact defender HP at execution",
          ]),
        });
      }
    }
  }
  for (const hp of [
    null,
    { kind: "rounded-percent", value: 50, full: false, fainted: false },
    { kind: "exact", value: 237, full: false, fainted: false },
    { kind: "exact", value: 0, full: false, fainted: true },
    { kind: "exact", value: 118, full: true, fainted: false },
    { kind: "exact", value: 236, full: false, fainted: false },
    { kind: "exact", value: 118, full: false, fainted: true },
  ]) {
    const result = calculateDamage(data, versions, {
      ...c,
      defenderState: { ...c.defenderState, currentHp: hp },
    });
    expect(result.status).toBe("unsupported");
    expect(result).not.toHaveProperty("distribution");
  }
  required(data.moves.at(-1)).basePower = 130;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("scales Hex from defender status and preserves screens, critical hits and immunity", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "hex",
    type: "ghost",
    category: "special",
    basePower: 65,
  });
  data.types.push({ id: "ghost", effectiveness: { normal: 0, fire: 1 } });
  required(data.species[0]).learnset.push("hex");
  required(data.species[1]).types = ["fire"];
  const c = context();
  c.moveId = showdownIdSchema.parse("hex");
  c.attacker.moves[3] = c.moveId;
  c.attackerState.status = "brn";
  c.defenderScreens.lightScreen = true;
  for (const status of [
    "healthy",
    "brn",
    "par",
    "psn",
    "tox",
    "slp",
    "frz",
  ] as const) {
    c.defenderState.status = status;
    for (const critical of [false, true]) {
      c.critical = critical;
      const power = status === "healthy" ? 65 : 130;
      let base = Math.floor(Math.floor((22 * power * 129) / 130) / 50) + 2;
      if (critical) base = Math.floor(base * 1.5);
      const counts = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        let damage = Math.floor((base * roll) / 100);
        if (!critical) damage = Math.ceil(damage / 2 - 0.5);
        counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
      }
      expect(outcomes(c, data)).toEqual(
        [...counts].map(([damage, probability]) => ({ damage, probability })),
      );
      expect(calculateDamage(data, versions, c)).toMatchObject({
        status: "partial",
        verified: false,
        assumptions: expect.arrayContaining([
          "Power uses defender status at execution",
        ]),
      });
    }
  }
  c.defenderState.status = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  expect(calculateDamage(data, versions, c)).not.toHaveProperty("distribution");
  c.defenderState.status = "psn";
  required(data.species[1]).types = ["normal"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  required(data.moves.at(-1)).basePower = 130;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("scales eruption and water spout from exact HP, rejecting uncertain or contradictory HP", () => {
  for (const [id, type] of [
    ["eruption", "fire"],
    ["waterspout", "water"],
  ] as const) {
    const m = structuredClone(master);
    m.moves.push({ id, type, category: "special", basePower: 150 });
    for (const species of m.species) species.learnset.push(id);
    if (type === "water")
      m.types.push({ id: type, effectiveness: { normal: 1 } });
    const c = context();
    c.attacker.moves = [showdownIdSchema.parse(id)];
    c.moveId = showdownIdSchema.parse(id);
    for (const hp of [153, 152, 77, 1]) {
      c.attackerState.currentHp = {
        kind: "exact",
        value: hp,
        full: hp === 153,
        fainted: false,
      };
      const result = calculateDamage(m, versions, c);
      if (result.status !== "partial")
        throw new Error("Expected partial damage");
      const power = Math.max(1, Math.floor((150 * hp) / 153));
      const base = Math.floor(Math.floor((22 * power * 129) / 130) / 50) + 2;
      const expected = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        const raw = Math.floor((base * roll) / 100);
        const damage = Math.max(
          1,
          type === "fire" ? Math.ceil(raw * 1.5 - 0.5) : raw,
        );
        expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
      }
      expect(result.distribution.outcomes).toEqual(
        [...expected].map(([damage, probability]) => ({ damage, probability })),
      );
      expect(result.verified).toBe(false);
    }
    for (const hp of [
      null,
      { kind: "rounded-percent", value: 100, full: true, fainted: false },
      { kind: "exact", value: 154, full: false, fainted: false },
      { kind: "exact", value: 0, full: false, fainted: true },
      { kind: "exact", value: 1, full: true, fainted: false },
      { kind: "exact", value: 153, full: false, fainted: false },
      { kind: "exact", value: 1, full: false, fainted: true },
    ]) {
      const result = calculateDamage(m, versions, {
        ...c,
        attackerState: { ...c.attackerState, currentHp: hp },
      });
      expect(result.status).toBe("unsupported");
      expect(result).not.toHaveProperty("distribution");
    }
    required(m.moves.find((move) => move.id === id)).basePower = 149;
    expect(calculateDamage(m, versions, c).status).toBe("unsupported");
  }
});
const context = (): Context =>
  contextSchema.parse({
    versions,
    attacker: {
      ...rawBuild,
      speciesId: "charizard",
      natureId: "hardy",
      abilityId: "pressure",
      statPoints: points,
      moves,
    },
    defender: {
      ...rawBuild,
      speciesId: "snorlax",
      natureId: "hardy",
      abilityId: "immunity",
      statPoints: points,
      moves,
    },
    attackerState: state,
    defenderState: { ...state, abilityId: "immunity" },
    moveId: "bodyslam",
    weather: "none",
    terrain: "none",
    attackerScreens: { reflect: false, lightScreen: false, auroraVeil: false },
    defenderScreens: { reflect: false, lightScreen: false, auroraVeil: false },
    critical: false,
  });

it("runs integer-HP inference and all four comparison modes through the real calculation engine", async () => {
  const now = Date.now();
  const c = context();
  c.versions.engineVersion = "m02-v2";
  c.defender.id = contextSchema.parse({
    ...c,
    defender: { ...c.defender, id: "00000000-0000-4000-8000-000000000002" },
  }).defender.id;
  const inferenceVersions = {
    ...c.versions,
    inferenceVersion: "m07-v1",
    metaVersion: null,
  };
  const source = observationSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: "00000000-0000-4000-8000-000000000101",
    battleId: "00000000-0000-4000-8000-000000000080",
    targetPokemonId: c.defender.id,
    eventId: "00000000-0000-4000-8000-000000000201",
    type: "damage",
    payload: {
      before: { kind: "exact", value: 200, full: null, fainted: null },
      after: { kind: "exact", value: 180, full: null, fainted: null },
    },
    context: c,
    reliability: "verified",
    enabled: true,
    expiresAt: new Date(now + 60_000).toISOString(),
  });
  const scope: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: (value: unknown) => void;
  } = { onmessage: null, postMessage: () => {} };
  const output: unknown[] = [];
  let finish: (value: WorkerResponse) => void = () => {};
  const completed = new Promise<WorkerResponse>((resolve) => {
    finish = resolve;
  });
  scope.postMessage = (value) => {
    output.push(value);
    if (
      value &&
      typeof value === "object" &&
      "kind" in value &&
      (value.kind === "result" || value.kind === "error")
    )
      finish(workerResponseSchema.parse(value));
  };
  vi.stubGlobal("self", scope);
  try {
    await import("../packages/inference/src/worker-entry");
    scope.onmessage?.(
      new MessageEvent("message", {
        data: {
          kind: "initialize-inference",
          versions: inferenceVersions,
          master,
          pool: [{ build: c.defender, usage: null, stage: "unlisted" }],
          expiresAt: now + 60_000,
        },
      }),
    );
    expect(output[0]).toEqual({
      kind: "inference-ready",
      versions: inferenceVersions,
    });
    scope.onmessage?.(
      new MessageEvent("message", {
        data: {
          protocolVersion: 1,
          requestId: "00000000-0000-4000-8000-000000000090",
          revision: 0,
          versions: inferenceVersions,
          kind: "infer",
          payload: {
            targetPokemonId: c.defender.id,
            speciesId: c.defender.speciesId,
            observations: [source],
            revealedInfo: {
              schemaVersion: 1,
              revision: 0,
              pokemonId: c.defender.id,
              moves: [],
              abilityId: null,
              itemId: { kind: "unknown" },
            },
          },
        },
      }),
    );
    const response = await completed;
    expect(response.kind).toBe("result");
    if (response.kind !== "result" || !("candidates" in response.payload))
      throw new Error("Inference failed");
    const result = response.payload;
    expect(result.candidates).toHaveLength(1);
    expect(result.evidence?.[0]?.reason).toBe("unverified-calculation");
    const envelope = {
      schemaVersion: 1 as const,
      battleId: source.battleId,
      ownerId: "owner",
      revision: 0,
      lastAcceptedEditAt: now,
      finishedAt: null,
      deletedAt: null,
      payload: source,
    };
    for (const mode of ["most-likely", "likely", "all", "specified"] as const) {
      const rows = inferenceCalculations(
        envelope,
        result,
        mode,
        c.defender.id,
        Date.now(),
      );
      let published: unknown;
      const runner = createBattleCalculationRunner(
        () => {
          const events = new EventTarget();
          let receive: (event: MessageEvent) => void = () => {};
          let closed = false;
          installCalculationWorker({
            addEventListener: (_type, listener) => {
              receive = listener;
            },
            postMessage: (data) =>
              queueMicrotask(() => {
                if (!closed)
                  events.dispatchEvent(new MessageEvent("message", { data }));
              }),
            close: () => {
              closed = true;
            },
          });
          const worker = {
            postMessage: (data: unknown) =>
              queueMicrotask(() => {
                if (!closed) receive(new MessageEvent("message", { data }));
              }),
            addEventListener: events.addEventListener.bind(events),
            removeEventListener: events.removeEventListener.bind(events),
            terminate: () => {
              closed = true;
            },
          };
          return startMatchupWorker(
            master,
            inferenceCalculationVersions(result),
            () => {},
            () => worker as unknown as Worker,
            { distribution: "conditional" },
          );
        },
        (results, failed) => {
          if (results || failed) published = { results, failed };
        },
      );
      try {
        await runner.run(rows);
        expect(published).toMatchObject({
          failed: false,
          results: [{ status: "partial" }],
        });
      } finally {
        runner.cancel();
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("selects exact local historical code and preserves registrations across mutation", async () => {
  const masterJson = JSON.stringify(master);
  const sha256 = createHash("sha256").update(masterJson).digest("hex");
  const calls: string[] = [];
  const entries = ["old", "new"].map((engineVersion) => ({
    versions: { ...versions, engineVersion },
    masterJson,
    sha256,
    create: ((data, pinned) => {
      calls.push(engineVersion);
      return bindPinnedEngine(data, pinned);
    }) as typeof bindPinnedEngine,
  }));
  const registry = createEngineRegistry(entries, (json) => JSON.parse(json));
  required(entries[0]).masterJson = "tampered";
  required(entries[0]).versions.engineVersion = "changed";
  required(entries[0]).create = () => {
    throw new Error("Mutated factory");
  };
  entries.splice(0);
  const oldVersions = { ...versions, engineVersion: "old" };
  const old = await registry.select(oldVersions);
  oldVersions.engineVersion = "changed-after-selection";
  const c = { ...context(), versions: { ...versions, engineVersion: "old" } };
  expect(old.calculateDamage(c)).toEqual(
    calculateDamage(master, c.versions, c),
  );
  expect(old.versions.engineVersion).toBe("old");
  const current = await registry.select({ ...versions, engineVersion: "new" });
  expect(current.versions.engineVersion).toBe("new");
  expect(calls).toEqual(["old", "new"]);
  for (const change of [
    { engineVersion: "latest" },
    { dataVersion: "missing" },
    { rulesetId: "missing" },
  ])
    await expect(registry.select({ ...versions, ...change })).rejects.toThrow(
      "Exact engine version unavailable",
    );
  await expect(registry.select(null)).rejects.toThrow();
  expect(calls).toEqual(["old", "new"]);
});

it("verifies bytes before master validation or code invocation and rejects conflicts", async () => {
  const masterJson = JSON.stringify(master);
  const sha256 = createHash("sha256").update(masterJson).digest("hex");
  let decodes = 0;
  let creates = 0;
  const entry = {
    versions,
    masterJson,
    sha256,
    create: ((data, pinned) => {
      creates++;
      return bindPinnedEngine(data, pinned);
    }) as typeof bindPinnedEngine,
  };
  const decode = (json: string): DamageMaster => {
    decodes++;
    return JSON.parse(json);
  };
  await expect(
    createEngineRegistry(
      [{ ...entry, masterJson: `${masterJson} ` }],
      decode,
    ).select(versions),
  ).rejects.toThrow("Master hash mismatch");
  expect(decodes).toBe(0);
  expect(creates).toBe(0);
  expect(() => createEngineRegistry([entry, entry], decode)).toThrow(
    "Duplicate engine version tuple",
  );
  expect(() =>
    createEngineRegistry([{ ...entry, sha256: "bad" }], decode),
  ).toThrow("Invalid master SHA-256");
  await expect(
    createEngineRegistry([entry], () => {
      throw new Error("Invalid M01 master");
    }).select(versions),
  ).rejects.toThrow("Invalid M01 master");
  await expect(
    createEngineRegistry([entry], () => ({
      ...master,
      dataVersion: "wrong",
    })).select(versions),
  ).rejects.toThrow("Master version mismatch");
  await expect(
    createEngineRegistry([entry], () => ({ ...master, rulesets: [] })).select(
      versions,
    ),
  ).rejects.toThrow("Ruleset unavailable");
  expect(creates).toBe(0);
});

it("rejects factories that substitute any part of the pinned version tuple", async () => {
  const masterJson = JSON.stringify(master);
  const sha256 = createHash("sha256").update(masterJson).digest("hex");
  for (const change of [
    { engineVersion: "different" },
    { dataVersion: "different" },
    { rulesetId: "different" },
  ]) {
    const registry = createEngineRegistry(
      [
        {
          versions,
          masterJson,
          sha256,
          create: (data, pinned) => {
            const engine = bindPinnedEngine(data, pinned);
            return { ...engine, versions: { ...engine.versions, ...change } };
          },
        },
      ],
      (json) => JSON.parse(json),
    );
    await expect(registry.select(versions)).rejects.toThrow(
      "Factory engine version mismatch",
    );
  }
  const registry = createEngineRegistry(
    [
      {
        versions,
        masterJson,
        sha256,
        create: (data, pinned) => {
          const substituted = { ...versions, engineVersion: "different" };
          Object.assign(pinned as object, substituted);
          return bindPinnedEngine(data, substituted);
        },
      },
    ],
    (json) => JSON.parse(json),
  );
  await expect(registry.select(versions)).rejects.toThrow(
    "Factory engine version mismatch",
  );
});

it("chains defender Thick Fat with Specs before rounding the attacking stat", () => {
  for (const boosted of [false, true]) {
    for (const critical of [false, true]) {
      const c = context();
      c.moveId = showdownIdSchema.parse("flamethrower");
      c.defenderState.abilityId = showdownIdSchema.parse("thickfat");
      c.attackerState.itemId = boosted
        ? showdownIdSchema.parse("choicespecs")
        : null;
      c.defenderScreens.lightScreen = true;
      c.critical = critical;
      // SpA 129: half rounds to 64; the combined 0.75 rounds to 97.
      const attack = boosted ? 97 : 64;
      let base = Math.floor(Math.floor((22 * 90 * attack) / 130) / 50) + 2;
      if (critical) base = Math.floor(base * 1.5);
      const expected = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        let damage = Math.ceil(Math.floor((base * roll) / 100) * 1.5 - 0.5);
        if (!critical) damage = Math.ceil(damage / 2 - 0.5);
        damage = Math.max(1, damage);
        expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
      }
      expect(outcomes(c)).toEqual(
        [...expected].map(([damage, probability]) => ({ damage, probability })),
      );
    }
  }
});

it("limits Thick Fat to the defender's Fire and Ice damage", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "icebeam",
    type: "ice",
    category: "special",
    basePower: 90,
  });
  data.types.push({ id: "ice", effectiveness: { normal: 1 } });
  required(data.species[0]).learnset.push("icebeam");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("icebeam");
  c.moveId = showdownIdSchema.parse("icebeam");
  c.defenderState.abilityId = showdownIdSchema.parse("thickfat");
  const base = Math.floor(Math.floor((22 * 90 * 64) / 130) / 50) + 2;
  const expected = new Map<number, number>();
  for (let roll = 85; roll <= 100; roll++) {
    const damage = Math.floor((base * roll) / 100);
    expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
  }
  expect(outcomes(c, data)).toEqual(
    [...expected].map(([damage, probability]) => ({ damage, probability })),
  );
  for (const move of ["bodyslam", "seismictoss", "flamethrower"]) {
    const plain = context();
    plain.moveId = showdownIdSchema.parse(move);
    const baseline = outcomes(plain);
    plain.attackerState.abilityId = showdownIdSchema.parse("thickfat");
    expect(outcomes(plain)).toEqual(baseline);
    if (move !== "flamethrower") {
      plain.defenderState.abilityId = showdownIdSchema.parse("thickfat");
      expect(outcomes(plain)).toEqual(baseline);
    }
  }
  c.defenderState.abilityId = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

function outcomes(c: Context, data = master) {
  const result = calculateDamage(data, versions, c);
  expect(calculationResultSchema.parse(result)).toEqual(result);
  if (result.status === "unsupported") throw new Error(result.reason);
  expect(result.verified).toBe(false);
  expect(
    result.distribution.outcomes.reduce((sum, o) => sum + o.probability, 0),
  ).toBe(1);
  return result.distribution.outcomes;
}

it("derives ordinary accuracy and critical rates across all 169 rank pairs", () => {
  for (let accuracy = -6; accuracy <= 6; accuracy++) {
    for (let evasion = -6; evasion <= 6; evasion++) {
      const c = context();
      c.critical = "unknown";
      c.attackerState.ranks.accuracy = accuracy;
      c.defenderState.ranks.evasion = evasion;
      c.defenderScreens.reflect = true;
      const before = structuredClone(c);
      const result = calculateMoveDistribution(master, versions, c);
      if (result.status !== "partial") throw new Error("Expected distribution");
      expect(calculationResultSchema.parse(result)).toEqual(result);
      expect(result.verified).toBe(false);
      expect(result.distribution.condition).toBe("unconditional");
      const rank = Math.max(-6, Math.min(6, accuracy - evasion));
      const hit =
        Math.min(
          100,
          Math.floor(100 * (rank >= 0 ? (3 + rank) / 3 : 3 / (3 - rank))),
        ) / 100;
      const expected = new Map<number, number>();
      if (hit < 1) expected.set(0, 1 - hit);
      for (let roll = 85; roll <= 100; roll++) {
        for (const [damage, weight] of [
          [
            Math.ceil(Math.floor((47 * roll) / 100) / 2 - 0.5),
            (hit * 23) / 24 / 16,
          ],
          [Math.floor((70 * roll) / 100), hit / 24 / 16],
        ] as const)
          expected.set(damage, (expected.get(damage) ?? 0) + weight);
      }
      expect(result.distribution.outcomes.map((o) => o.damage)).toEqual(
        [...expected.keys()].sort((a, b) => a - b),
      );
      for (const outcome of result.distribution.outcomes)
        expect(outcome.probability).toBeCloseTo(
          expected.get(outcome.damage) ?? -1,
          14,
        );
      expect(c).toEqual(before);
    }
  }
});

it("applies 90-percent accuracy to fixed damage and rejects unknown rate mechanics", () => {
  const data = structuredClone(master);
  data.moves.push({
    accuracy: 90,
    critRatio: 1,
    id: "sonicboom",
    type: "normal",
    category: "special",
    basePower: 0,
  });
  required(data.species[0]).learnset.push("sonicboom");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("sonicboom");
  c.moveId = showdownIdSchema.parse("sonicboom");
  c.attackerState.ranks.accuracy = -4;
  const result = calculateMoveDistribution(data, versions, c);
  if (result.status !== "partial") throw new Error("Expected distribution");
  expect(result.distribution.outcomes.map((o) => o.damage)).toEqual([0, 20]);
  expect(result.distribution.outcomes[0]?.probability).toBeCloseTo(0.62, 14);
  expect(result.distribution.outcomes[1]?.probability).toBeCloseTo(0.38, 14);
  for (const bad of [
    null,
    { ...c, critical: null },
    { ...c, versions: { ...versions, dataVersion: "other" } },
    { ...c, moveId: "pinmissile" },
    {
      ...c,
      attackerState: {
        ...c.attackerState,
        ranks: { ...c.attackerState.ranks, accuracy: null },
      },
    },
    {
      ...c,
      defenderState: {
        ...c.defenderState,
        ranks: { ...c.defenderState.ranks, evasion: null },
      },
    },
    { ...c, attackerState: { ...c.attackerState, abilityId: "superluck" } },
    { ...c, attackerState: { ...c.attackerState, itemId: "scopelens" } },
  ]) {
    const rejected = calculateMoveDistribution(data, versions, bad);
    expect(rejected.status).toBe("unsupported");
    expect(rejected).not.toHaveProperty("distribution");
  }
});

it("connects landed damage branches to explicit miss and critical rates without changing input", () => {
  const c = context();
  c.critical = "unknown";
  c.defenderScreens.reflect = true;
  const before = structuredClone(c);
  const result = calculateUnconditionalDamage(master, versions, c, 0.8, 0.25);
  expect(calculationResultSchema.parse(result)).toEqual(result);
  if (result.status !== "partial") throw new Error("Expected partial damage");
  expect(result.verified).toBe(false);
  expect(result.versions).toEqual(versions);
  expect(result.distribution.condition).toBe("unconditional");
  // Independent integer formula: level 50, power 85, Attack 104, Defense 85.
  // Critical damage ignores Reflect; each branch has 16 equiprobable rolls.
  const expected = new Map<number, number>([[0, 0.2]]);
  for (let roll = 85; roll <= 100; roll++) {
    for (const [damage, weight] of [
      [Math.ceil(Math.floor((47 * roll) / 100) / 2 - 0.5), 0.6 / 16],
      [Math.floor((70 * roll) / 100), 0.2 / 16],
    ] as const)
      expected.set(damage, (expected.get(damage) ?? 0) + weight);
  }
  expect(result.distribution.outcomes.map((o) => o.damage)).toEqual(
    [...expected.keys()].sort((a, b) => a - b),
  );
  for (const outcome of result.distribution.outcomes)
    expect(outcome.probability).toBeCloseTo(
      expected.get(outcome.damage) ?? -1,
      14,
    );
  expect(result.assumptions.some((a) => a.startsWith("Conditioned on"))).toBe(
    false,
  );
  expect(result.warnings.length).toBeGreaterThan(0);
  expect(c).toEqual(before);
  for (const flag of [false, true, "unknown"] as const) {
    c.critical = flag;
    expect(
      calculateUnconditionalDamage(master, versions, c, 0.8, 0.25),
    ).toEqual(result);
  }
});

it("rejects unsupported and invalid branches even when their probability is zero", () => {
  for (const rate of [NaN, Infinity, -Infinity, -0.1, 1.1]) {
    expect(() =>
      calculateUnconditionalDamage(master, versions, context(), rate, 0),
    ).toThrow(RangeError);
    expect(() =>
      calculateUnconditionalDamage(master, versions, context(), 1, rate),
    ).toThrow(RangeError);
  }
  for (const c of [
    null,
    { ...context(), critical: null },
    { ...context(), versions: { ...versions, engineVersion: "unknown" } },
    { ...context(), moveId: "pinmissile" },
    { ...context(), attackerState: { ...state, abilityId: null } },
  ]) {
    const result = calculateUnconditionalDamage(master, versions, c, 0, 0);
    expect(result.status).toBe("unsupported");
    expect(result).not.toHaveProperty("distribution");
  }
  for (const [hit, crit] of [
    [0, 1],
    [1, 0],
    [1, 1],
  ] as const) {
    const result = calculateUnconditionalDamage(
      master,
      versions,
      context(),
      hit,
      crit,
    );
    if (result.status === "unsupported") throw new Error(result.reason);
    expect(
      result.distribution.outcomes.reduce((sum, o) => sum + o.probability, 0),
    ).toBe(1);
    if (hit === 0)
      expect(result.distribution.outcomes).toEqual([
        { damage: 0, probability: 1 },
      ]);
    else
      expect(result.distribution.outcomes).toEqual(
        outcomes({ ...context(), critical: crit === 1 }),
      );
  }
});

it("does not treat a multihit move's critical chance as one shared critical flag", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
  });
  required(data.species[0]).learnset.push("doublehit");
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("doublehit");
  c.moveId = showdownIdSchema.parse("doublehit");
  expect(calculateDamage(data, versions, c).status).toBe("partial");
  for (const hit of [0, 1]) {
    const result = calculateUnconditionalDamage(data, versions, c, hit, 0);
    expect(result.status).toBe("unsupported");
    expect(result).not.toHaveProperty("distribution");
  }
});

it("applies Blaze at one-third HP to the attacking stat before damage", () => {
  const c = context();
  c.moveId = showdownIdSchema.parse("flamethrower");
  c.attackerState.abilityId = showdownIdSchema.parse("blaze");
  const data = structuredClone(master);
  for (const maxHp of [153, 154, 155]) {
    required(data.species[0]).baseStats.hp = maxHp - 75;
    for (const hp of [1, 51, 52, maxHp]) {
      c.attackerState.currentHp = {
        kind: "exact",
        value: hp,
        full: hp === maxHp,
        fainted: false,
      };
      for (const critical of [false, true]) {
        c.critical = critical;
        c.defenderScreens.lightScreen = true;
        const attack = hp * 3 <= maxHp ? 193 : 129;
        let base = Math.floor(Math.floor((22 * 90 * attack) / 130) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const expected = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.ceil(Math.floor((base * roll) / 100) * 1.5 - 0.5);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          damage = Math.max(1, damage);
          expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...expected].map(([damage, probability]) => ({
            damage,
            probability,
          })),
        );
      }
    }
  }
  c.attackerState.currentHp = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.currentHp = {
    kind: "exact",
    value: 51,
    full: true,
    fainted: false,
  };
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("does not use Blaze HP for other types, fixed damage or defenders", () => {
  const c = context();
  const baseline = outcomes(c);
  c.attackerState.abilityId = showdownIdSchema.parse("blaze");
  c.attackerState.currentHp = null;
  expect(outcomes(c)).toEqual(baseline);
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c)).toEqual([{ damage: 50, probability: 1 }]);
  c.moveId = showdownIdSchema.parse("flamethrower");
  c.attackerState.abilityId = showdownIdSchema.parse("pressure");
  const fireBaseline = outcomes(c);
  c.defenderState.abilityId = showdownIdSchema.parse("blaze");
  c.defenderState.currentHp = null;
  expect(outcomes(c)).toEqual(fireBaseline);
  c.attackerState.abilityId = showdownIdSchema.parse("blaze");
  for (const hp of [0, 154]) {
    c.attackerState.currentHp = {
      kind: "exact",
      value: hp,
      full: false,
      fainted: false,
    };
    expect(calculateDamage(master, versions, c).status).toBe("unsupported");
  }
});

it("applies Torrent at one-third HP to the attacking stat before damage", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "surf",
    type: "water",
    category: "special",
    basePower: 90,
  });
  required(data.species[0]).learnset.push("surf");
  required(data.species[0]).types = ["water"];
  data.types.push({ id: "water", effectiveness: { normal: 1 } });
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("surf");
  c.moveId = showdownIdSchema.parse("surf");
  c.attackerState.abilityId = showdownIdSchema.parse("torrent");

  for (const maxHp of [153, 154, 155]) {
    required(data.species[0]).baseStats.hp = maxHp - 75;
    for (const hp of [1, 51, 52, maxHp]) {
      c.attackerState.currentHp = {
        kind: "exact",
        value: hp,
        full: hp === maxHp,
        fainted: false,
      };
      for (const critical of [false, true]) {
        c.critical = critical;
        c.defenderScreens.lightScreen = true;
        const attack = hp * 3 <= maxHp ? 193 : 129;
        let base = Math.floor(Math.floor((22 * 90 * attack) / 130) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const expected = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.ceil(Math.floor((base * roll) / 100) * 1.5 - 0.5);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          damage = Math.max(1, damage);
          expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...expected].map(([damage, probability]) => ({
            damage,
            probability,
          })),
        );
      }
    }
  }
  c.attackerState.currentHp = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.currentHp = {
    kind: "exact",
    value: 51,
    full: true,
    fainted: false,
  };
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("does not use Torrent HP for other types, fixed damage or defenders", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "surf",
    type: "water",
    category: "special",
    basePower: 90,
  });
  required(data.species[0]).learnset.push("surf");
  required(data.species[0]).types = ["water"];
  data.types.push({ id: "water", effectiveness: { normal: 1 } });
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse("surf");
  const baseline = outcomes(c, data);
  c.attackerState.abilityId = showdownIdSchema.parse("torrent");
  c.attackerState.currentHp = null;
  expect(outcomes(c, data)).toEqual(baseline);
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c, data)).toEqual([{ damage: 50, probability: 1 }]);
  c.moveId = showdownIdSchema.parse("surf");
  c.attackerState.abilityId = showdownIdSchema.parse("pressure");
  const fireBaseline = outcomes(c, data);
  c.defenderState.abilityId = showdownIdSchema.parse("torrent");
  c.defenderState.currentHp = null;
  expect(outcomes(c, data)).toEqual(fireBaseline);
  c.attackerState.abilityId = showdownIdSchema.parse("torrent");
  for (const hp of [0, 154]) {
    c.attackerState.currentHp = {
      kind: "exact",
      value: hp,
      full: false,
      fainted: false,
    };
    expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  }
});

it("wraps an amplified Facade strike from 86754 to 21218", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "facade",
    type: "normal",
    category: "physical",
    basePower: 70,
  });
  const attacker = required(data.species[0]);
  attacker.learnset.push("facade");
  attacker.types = ["normal"];
  attacker.baseStats.atk = 94;
  const defender = required(data.species[1]);
  defender.baseStats.def = 1;
  defender.types = ["rock", "steel"];
  required(data.types[0]).effectiveness = { rock: 2, steel: 2 };
  const c = context();
  c.moveId = showdownIdSchema.parse("facade");
  c.attacker.moves[3] = c.moveId;
  c.attackerState.abilityId = showdownIdSchema.parse("hugepower");
  c.attackerState.itemId = showdownIdSchema.parse("lifeorb");
  c.attackerState.status = "psn";
  c.attackerState.ranks.atk = 6;
  c.defenderState.ranks.def = -6;
  // 99% roll: base 11237, STAB, 4x effectiveness, then Life Orb.
  expect(outcomes(c, data)).toContainEqual({
    damage: 21218,
    probability: 1 / 16,
  });
});

it.each([
  ["overgrow", "energyball", "grass"],
  ["swarm", "bugbuzz", "bug"],
])("applies %s at one-third HP before damage", (ability, move, type) => {
  const data = structuredClone(master);
  data.moves.push({
    id: move,
    type: type,
    category: "special",
    basePower: 90,
  });
  required(data.species[0]).learnset.push(move);
  required(data.species[0]).types = [type];
  data.types.push({ id: type, effectiveness: { normal: 1 } });
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse(move);
  c.moveId = showdownIdSchema.parse(move);
  c.attackerState.abilityId = showdownIdSchema.parse(ability);

  for (const maxHp of [153, 154, 155]) {
    required(data.species[0]).baseStats.hp = maxHp - 75;
    for (const hp of [1, 51, 52, maxHp]) {
      c.attackerState.currentHp = {
        kind: "exact",
        value: hp,
        full: hp === maxHp,
        fainted: false,
      };
      for (const critical of [false, true]) {
        c.critical = critical;
        c.defenderScreens.lightScreen = true;
        const attack = hp * 3 <= maxHp ? 193 : 129;
        let base = Math.floor(Math.floor((22 * 90 * attack) / 130) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const expected = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.ceil(Math.floor((base * roll) / 100) * 1.5 - 0.5);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          damage = Math.max(1, damage);
          expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...expected].map(([damage, probability]) => ({
            damage,
            probability,
          })),
        );
      }
    }
  }
  c.attackerState.currentHp = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.currentHp = {
    kind: "exact",
    value: 51,
    full: true,
    fainted: false,
  };
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it.each([
  ["overgrow", "energyball", "grass"],
  ["swarm", "bugbuzz", "bug"],
])("does not use %s HP for other types, fixed damage or defenders", (ability, move, type) => {
  const data = structuredClone(master);
  data.moves.push({
    id: move,
    type: type,
    category: "special",
    basePower: 90,
  });
  required(data.species[0]).learnset.push(move);
  required(data.species[0]).types = [type];
  data.types.push({ id: type, effectiveness: { normal: 1 } });
  const c = context();
  c.attacker.moves[3] = showdownIdSchema.parse(move);
  const baseline = outcomes(c, data);
  c.attackerState.abilityId = showdownIdSchema.parse(ability);
  c.attackerState.currentHp = null;
  expect(outcomes(c, data)).toEqual(baseline);
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c, data)).toEqual([{ damage: 50, probability: 1 }]);
  c.moveId = showdownIdSchema.parse(move);
  c.attackerState.abilityId = showdownIdSchema.parse("pressure");
  const matchingBaseline = outcomes(c, data);
  c.defenderState.abilityId = showdownIdSchema.parse(ability);
  c.defenderState.currentHp = null;
  expect(outcomes(c, data)).toEqual(matchingBaseline);
  c.attackerState.abilityId = showdownIdSchema.parse(ability);
  for (const hp of [0, 154]) {
    c.attackerState.currentHp = {
      kind: "exact",
      value: hp,
      full: false,
      fainted: false,
    };
    expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  }
});

it("binds all eight functions to independent master and version snapshots", () => {
  const data = structuredClone(master);
  const pinned = { ...versions };
  const engine = bindPinnedEngine(data, pinned);
  const c = context();
  const expected = calculateDamage(master, versions, c);
  data.species.length = 0;
  data.rulesets.length = 0;
  pinned.dataVersion = "changed";
  engine.versions.dataVersion = "changed-again";
  expect(engine.versions).toEqual(versions);
  expect(engine.validatePokemon(c.attacker).status).toBe("legal");
  expect(engine.calculateStats(c.attacker).status).toBe("success");
  expect(engine.calculateDamage(c)).toEqual(expected);
  expect(engine.calculateMoves(c, [c.moveId])[0]?.result).toEqual(expected);
  expect(engine.calculateMatchups([c]).results[0]?.result).toEqual(expected);
  expect(
    engine.calculateSpeed(c.attacker, c.attackerState, {
      weather: "none",
      tailwind: false,
    }).status,
  ).toBe("success");
  expect(engine.calculateBulk(c).status).toBe("partial");
  expect(
    engine.calculateKOChance(
      { condition: "on-hit", outcomes: [{ damage: 1, probability: 1 }] },
      1,
      1,
    ).probability,
  ).toBe(1);
  expect(engine.calculateDamage({ ...c, versions: pinned }).status).toBe(
    "unsupported",
  );
});

it("rejects pinned master/ruleset mismatches without selecting latest", () => {
  expect(() =>
    bindPinnedEngine(master, { ...versions, dataVersion: "missing" }),
  ).toThrow("Master version mismatch");
  expect(() =>
    bindPinnedEngine(master, { ...versions, rulesetId: "missing" }),
  ).toThrow("Ruleset unavailable");
  expect(() => bindPinnedEngine(master, {})).toThrow();
});

it("matches all six applicable pinned Showdown damage distributions", () => {
  for (const row of fixture.damageRows) {
    const c = context();
    if (row.id === "champions-slash") continue;
    c.moveId =
      row.move === "Body Slam"
        ? required(c.attacker.moves[0])
        : required(c.attacker.moves[1]);
    c.critical = row.id === "critical";
    if (row.id === "burn") c.attackerState.status = "brn";
    if (row.id === "rain") c.weather = showdownIdSchema.parse("rain");
    if (row.id === "points-max")
      c.attacker.statPoints = { ...points, atk: 32, spa: 32 };
    expect(outcomes(c)).toEqual(row.distribution);
  }
});

it("handles ranks, critical rank bypass, screens and burn in sequence", () => {
  const c = context();
  c.attackerState.ranks.atk = -6;
  c.defenderState.ranks.def = 6;
  expect(outcomes(c).at(-1)?.damage).toBeLessThan(10);
  c.critical = true;
  const critical = outcomes(c);
  c.attackerState.ranks.atk = 0;
  c.defenderState.ranks.def = 0;
  c.defenderScreens.reflect = true;
  c.defenderScreens.auroraVeil = true;
  expect(outcomes(c)).toEqual(critical);
  c.critical = false;
  expect(outcomes(c).at(-1)?.damage).toBe(23);
  c.attackerState.status = "brn";
  expect(outcomes(c).at(-1)?.damage).toBe(11);
});

it("distinguishes immunity, resistance, fixed damage and critical conditioning", () => {
  const c = context();
  const data = structuredClone(master);
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  c.moveId = required(c.attacker.moves[2]);
  expect(outcomes(c)).toEqual([{ damage: 50, probability: 1 }]);
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  c.critical = true;
  expect(calculateDamage(master, versions, c)).toMatchObject({
    distribution: { condition: "on-critical-hit" },
  });
  c.moveId = required(c.attacker.moves[1]);
  required(data.species[1]).types = ["fire"];
  const resisted = outcomes(c, data);
  required(data.species[1]).types = ["grass"];
  expect(required(outcomes(c, data).at(-1)).damage).toBeGreaterThan(
    required(resisted.at(-1)).damage,
  );
});

it("returns no numbers for invalid, unknown, mismatched or unsupported mechanics", () => {
  const cases: unknown[] = [
    null,
    {},
    { ...context(), weather: null },
    { ...context(), critical: "unknown" },
  ];
  for (const change of [
    { abilityId: "levitate" },
    { itemId: { kind: "unknown" } },
    { itemId: "leftovers" },
    { status: null },
    { ranks: { ...context().attackerState.ranks, atk: null } },
  ])
    cases.push({
      ...context(),
      attackerState: { ...context().attackerState, ...change },
    });
  cases.push({
    ...context(),
    versions: { ...versions, engineVersion: "other" },
  });
  cases.push({ ...context(), moveId: "pinmissile" });
  for (const input of cases) {
    const result = calculateDamage(master, versions, input);
    expect(result.status).toBe("unsupported");
    expect(result).not.toHaveProperty("distribution");
  }
  const data = structuredClone(master);
  required(data.moves[0]).basePower = 1;
  expect(calculateDamage(data, versions, context()).status).toBe("unsupported");
  data.dataVersion = "other";
  expect(calculateDamage(data, versions, context()).status).toBe("unsupported");
});

it("retains inference candidates across public comparisons for unverified and unsupported results", async () => {
  for (const distribution of ["conditional", "unconditional"] as const) {
    const options = { distribution };
    const supported = context();
    const unknown = context();
    unknown.attackerState.abilityId = showdownIdSchema.parse("levitate");
    const results = [
      calculateDamage(master, versions, supported, options),
      calculateDamage(master, versions, unknown, options),
      ...calculateMoves(
        master,
        versions,
        supported,
        ["bodyslam", "pinmissile"],
        options,
      ).map((row) => row.result),
      ...calculateMatchups(
        master,
        versions,
        [supported, unknown],
        options,
      ).results.map((row) => row.result),
      ...(
        await runMatchupBatch(master, versions, [supported, unknown], options)
      ).results.map((row) => row.result),
    ];
    for (const result of results) {
      calculationResultSchema.parse(result);
      expect(canExclude(result)).toBe(false);
      if (result.status === "unsupported") {
        expect(result).not.toHaveProperty("distribution");
      } else {
        expect(result.status).toBe("partial");
        if (result.status !== "partial")
          throw new Error("Unverified calculations must remain partial");
        expect(result.verified).toBe(false);
        expect(result.warnings.length).toBeGreaterThan(0);
      }
    }
    const bulk = calculateBulk(master, versions, unknown, options);
    expect(bulk.status).toBe("unsupported");
    expect(bulk).not.toHaveProperty("oneHitKO");
    expect(bulk).not.toHaveProperty("damagePercent");
  }
});

it("preserves move identity, duplicates, unsupported entries and bounds", () => {
  const c = context();
  const ids = ["bodyslam", "pinmissile", "bodyslam"];
  const result = calculateMoves(master, versions, c, ids);
  expect(result.map((r) => r.moveId)).toEqual(ids);
  expect(required(result[0]).result).toEqual(
    calculateDamage(master, versions, c),
  );
  expect(required(result[1]).result.status).toBe("unsupported");
  expect(calculateMoves(master, versions, c, [])).toEqual([]);
  expect(() =>
    calculateMoves(master, versions, c, Array(5).fill("bodyslam")),
  ).toThrow(RangeError);
  expect(() => calculateMoves(master, versions, c, ["INVALID"])).toThrow();
});

it("matches sequential results at 6x6x4 limit and rejects overflow", () => {
  const inputs = Array.from({ length: 144 }, () => context());
  const result = calculateMatchups(master, versions, inputs);
  expect(result.status).toBe("completed");
  expect(result.results).toHaveLength(144);
  expect(
    result.results.every(
      (r, i) =>
        r.index === i &&
        JSON.stringify(r.result) ===
          JSON.stringify(calculateDamage(master, versions, inputs[i])),
    ),
  ).toBe(true);
  expect(() =>
    calculateMatchups(master, versions, [...inputs, context()]),
  ).toThrow(RangeError);
  expect(calculateMatchups(master, versions, []).results).toEqual([]);
});

it("pins synchronous batch mechanics and versions before every progress callback", () => {
  for (const mutateAt of [0, 1]) {
    const data = structuredClone(master);
    const pinned = { ...versions };
    const inputs = [context(), context()];
    const expected = calculateMatchups(data, pinned, inputs);
    const progress: number[] = [];
    const actual = calculateMatchups(data, pinned, inputs, {
      onProgress(completed) {
        progress.push(completed);
        if (completed !== mutateAt) return;
        required(data.moves[0]).basePower = 1;
        required(data.species[0]).baseStats.atk = 1;
        data.dataVersion = "changed";
        pinned.engineVersion = "changed";
        inputs[1] = contextSchema.parse({ ...context(), moveId: "pinmissile" });
      },
    });
    expect(actual).toEqual(expected);
    expect(progress).toEqual([0, 1, 2]);
    // The mutation really occurred, but affects only subsequent calls.
    expect(calculateMatchups(data, pinned, inputs)).not.toEqual(expected);
  }
});

it("reports progress and cancellation while preserving the original snapshots", () => {
  const controller = new AbortController();
  const inputs = [context(), context(), context()];
  const progress: number[] = [];
  const result = calculateMatchups(master, versions, inputs, {
    signal: controller.signal,
    onProgress: (completed, total) => {
      expect(total).toBe(3);
      progress.push(completed);
      required(inputs[0]).critical = true;
      if (completed === 1) controller.abort();
    },
  });
  expect(result.status).toBe("cancelled");
  expect(progress).toEqual([0, 1]);
  expect(required(result.results[0]).result).toEqual(
    calculateDamage(master, versions, context()),
  );
});

it("calculates conditional bulk percentages and exact-HP KO without inventing HP", () => {
  const c = context();
  c.defenderState.currentHp = {
    kind: "exact",
    value: 47,
    full: false,
    fainted: false,
  };
  const result = calculateBulk(master, versions, c);
  expect(result).toMatchObject({
    maxHp: 235,
    remainingHp: 47,
    oneHitKO: { condition: "on-hit", probability: 1 / 16 },
  });
  expect(
    calculateBulk(master, versions, {
      ...c,
      defenderState: { ...c.defenderState, currentHp: null },
    }).status,
  ).toBe("unsupported");
  c.defenderState.currentHp.value = 236;
  expect(calculateBulk(master, versions, c).status).toBe("unsupported");
  expect(
    calculateBulk(master, versions, { ...c, moveId: "pinmissile" }),
  ).not.toHaveProperty("damagePercent");
});

it("rejects contradictory HP flags and handles zero HP and pre-cancellation", () => {
  for (const hp of [
    { value: 1, full: true, fainted: false },
    { value: 235, full: false, fainted: false },
    { value: 1, full: false, fainted: true },
    { value: 0, full: false, fainted: false },
  ]) {
    const c = context();
    c.defenderState.currentHp = { kind: "exact", ...hp };
    expect(calculateBulk(master, versions, c).status).toBe("unsupported");
  }
  const c = context();
  c.defenderState.currentHp = {
    kind: "exact",
    value: 0,
    full: false,
    fainted: true,
  };
  expect(calculateBulk(master, versions, c)).toMatchObject({
    oneHitKO: { probability: 1 },
  });
  const controller = new AbortController();
  controller.abort();
  expect(
    calculateMatchups(master, versions, [c], { signal: controller.signal }),
  ).toMatchObject({
    status: "cancelled",
    results: [],
    total: 1,
  });
});

it("keeps all rank combinations finite, normalized and monotone", () => {
  for (let defense = -6; defense <= 6; defense++) {
    let previous = 0;
    for (let attack = -6; attack <= 6; attack++) {
      const c = context();
      c.attackerState.ranks.atk = attack;
      c.defenderState.ranks.def = defense;
      const distribution = outcomes(c);
      const mean = distribution.reduce(
        (sum, o) => sum + o.damage * o.probability,
        0,
      );
      expect(mean).toBeGreaterThanOrEqual(previous);
      expect(
        distribution.every(
          (o) => Number.isSafeInteger(o.damage) && o.damage >= 1,
        ),
      ).toBe(true);
      previous = mean;
    }
  }
});

it("runs async batches in stable order with task yields and sequential results", async () => {
  const contexts = [context(), context(), context()];
  const mutableMaster = structuredClone(master);
  const mutableVersions = { ...versions };
  required(contexts[1]).moveId = showdownIdSchema.parse("pinmissile");
  const expected = calculateMatchups(master, versions, contexts);
  const progress: number[][] = [];
  let yields = 0;
  const actual = await runMatchupBatch(
    mutableMaster,
    mutableVersions,
    contexts,
    {
      onProgress(completed, total) {
        progress.push([completed, total]);
        // A caller cannot mutate queued snapshots via its source array.
        if (completed === 0) {
          contexts.splice(0);
          mutableMaster.species.splice(0);
          mutableVersions.engineVersion = "changed";
        }
      },
    },
    async () => {
      yields++;
    },
  );
  expect(actual).toEqual(expected);
  expect(yields).toBe(3);
  expect(progress).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

it("accepts cancellation delivered by a task between two matchup calculations", async () => {
  const controller = new AbortController();
  const result = await runMatchupBatch(
    master,
    versions,
    [context(), context(), context()],
    {
      signal: controller.signal,
      onProgress(completed) {
        if (completed === 1) setTimeout(() => controller.abort(), 0);
      },
    },
  );
  expect(result).toEqual({
    status: "cancelled",
    total: 3,
    results: [
      { index: 0, result: calculateDamage(master, versions, context()) },
    ],
  });
});

it("bounds async batches and handles empty, pre-cancelled and scheduler failures", async () => {
  expect(await runMatchupBatch(master, versions, [])).toEqual({
    status: "completed",
    total: 0,
    results: [],
  });
  await expect(
    runMatchupBatch(master, versions, Array(145).fill(null)),
  ).rejects.toThrow(RangeError);
  const controller = new AbortController();
  controller.abort();
  let yields = 0;
  const yieldTask = async () => {
    yields++;
  };
  expect(
    await runMatchupBatch(
      master,
      versions,
      [context()],
      { signal: controller.signal },
      yieldTask,
    ),
  ).toEqual({
    status: "cancelled",
    total: 1,
    results: [],
  });
  expect(yields).toBe(0);
  const full = await runMatchupBatch(
    master,
    versions,
    Array(144).fill(null),
    {},
    yieldTask,
  );
  expect(full.results).toHaveLength(144);
  expect(
    full.results.every((entry) => entry.result.status === "unsupported"),
  ).toBe(true);
  expect(yields).toBe(144);
  await expect(
    runMatchupBatch(master, versions, [context()], {}, async () => {
      throw new Error("scheduler unavailable");
    }),
  ).rejects.toThrow("scheduler unavailable");
});

it("applies Adaptability only to attacker STAB after random damage", () => {
  for (const stab of [false, true]) {
    for (const critical of [false, true]) {
      for (const burned of [false, true]) {
        const data = structuredClone(master);
        required(data.species[0]).types = stab ? ["normal"] : ["fire"];
        const c = context();
        c.attackerState.abilityId = showdownIdSchema.parse("adaptability");
        c.attackerState.status = burned ? "brn" : "healthy";
        c.critical = critical;
        c.defenderScreens.reflect = true;
        let base = Math.floor(Math.floor((22 * 85 * 104) / 85) / 50) + 2;
        if (critical) base = Math.floor(base * 1.5);
        const expected = new Map<number, number>();
        for (let roll = 85; roll <= 100; roll++) {
          let damage = Math.floor((base * roll) / 100);
          if (stab) damage *= 2;
          if (burned) damage = Math.ceil(damage / 2 - 0.5);
          if (!critical) damage = Math.ceil(damage / 2 - 0.5);
          expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
        }
        expect(outcomes(c, data)).toEqual(
          [...expected].map(([damage, probability]) => ({
            damage,
            probability,
          })),
        );
      }
    }
  }
  const c = context();
  const baseline = outcomes(c);
  c.defenderState.abilityId = showdownIdSchema.parse("adaptability");
  expect(outcomes(c)).toEqual(baseline);
  c.attackerState.abilityId = showdownIdSchema.parse("adaptability");
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c)).toEqual([{ damage: 50, probability: 1 }]);
  const data = structuredClone(master);
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  c.attackerState.abilityId = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("chains Life Orb and screens once after STAB, burn and critical rolls", () => {
  for (const special of [false, true]) {
    for (const critical of [false, true]) {
      for (const burned of [false, true]) {
        for (const screened of [false, true]) {
          const c = context();
          c.moveId = showdownIdSchema.parse(
            special ? "flamethrower" : "bodyslam",
          );
          c.attackerState.itemId = showdownIdSchema.parse("lifeorb");
          c.attackerState.status = burned ? "brn" : "healthy";
          c.critical = critical;
          c.defenderScreens.reflect = screened;
          c.defenderScreens.lightScreen = screened;
          c.defenderScreens.auroraVeil = screened;
          let base = special
            ? Math.floor(Math.floor((22 * 90 * 129) / 130) / 50) + 2
            : Math.floor(Math.floor((22 * 85 * 104) / 85) / 50) + 2;
          if (critical) base = Math.floor((base * 3) / 2);
          const expected = new Map<number, number>();
          for (let roll = 85; roll <= 100; roll++) {
            let damage = Math.floor((base * roll) / 100);
            if (special) damage = Math.floor((damage * 3) / 2);
            if (!special && burned) damage = Math.floor(damage / 2);
            const factor = screened && !critical ? 2662 : 5324;
            damage = Math.max(1, Math.floor((damage * factor + 2047) / 4096));
            expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
          }
          expect(outcomes(c)).toEqual(
            [...expected].map(([damage, probability]) => ({
              damage,
              probability,
            })),
          );
        }
      }
    }
  }
  const c = context();
  const ordinary = outcomes(c);
  c.defenderState.itemId = showdownIdSchema.parse("lifeorb");
  expect(outcomes(c)).toEqual(ordinary);
  c.attackerState.itemId = showdownIdSchema.parse("lifeorb");
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c)).toEqual([{ damage: 50, probability: 1 }]);
  const data = structuredClone(master);
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  c.attackerState.itemId = { kind: "unknown" };
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it.each([
  65534, 65535, 65536, 65537,
])("truncates final damage %i to 16 bits after minimum damage", (maximum) => {
  const data = structuredClone(master);
  // Synthetic stats isolate the final boundary from stat-range constraints.
  const stats = {
    hp: 175,
    atk: Math.ceil(((maximum - 2) * 50) / 22),
    def: 85,
    spa: 129,
    spd: 130,
    spe: 120,
  };
  const stub = vi
    .spyOn(statCalculation, "calculateStats")
    .mockReturnValue({ status: "success", stats, verified: false });
  try {
    const expected = new Map<number, number>();
    for (let roll = 85; roll <= 100; roll++) {
      const damage = Math.floor((maximum * roll) / 100) % 65536;
      expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
    }
    const actual = outcomes(context(), data).sort(
      (a, b) => a.damage - b.damage,
    );
    expect(actual).toEqual(
      [...expected]
        .sort(([a], [b]) => a - b)
        .map(([damage, probability]) => ({ damage, probability })),
    );
    expect(actual).toContainEqual({
      damage: maximum % 65536,
      probability: 1 / 16,
    });
  } finally {
    stub.mockRestore();
  }
});

it("truncates each strike before conditional and unconditional convolution", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
    accuracy: true,
    critRatio: 0,
    willCrit: false,
  });
  required(data.species[0]).learnset.push("doublehit");
  const stats = {
    hp: 175,
    atk: Math.ceil((69998 * 85 * 50) / (22 * 35)),
    def: 85,
    spa: 129,
    spd: 130,
    spe: 120,
  };
  const stub = vi
    .spyOn(statCalculation, "calculateStats")
    .mockReturnValue({ status: "success", stats, verified: false });
  try {
    const c = context();
    c.moveId = showdownIdSchema.parse("doublehit");
    c.attacker.moves[3] = c.moveId;
    // Base damage 70000: rolls span both sides of 65536; sums may exceed it.
    const strikes = Array.from(
      { length: 16 },
      (_, i) => Math.floor((70000 * (85 + i)) / 100) % 65536,
    );
    const expected = new Map<number, number>();
    for (const first of strikes) {
      for (const second of strikes) {
        const damage = first + second;
        expected.set(damage, (expected.get(damage) ?? 0) + 1 / 256);
      }
    }
    const distribution = [...expected]
      .sort(([a], [b]) => a - b)
      .map(([damage, probability]) => ({ damage, probability }));
    expect(outcomes(c, data).sort((a, b) => a.damage - b.damage)).toEqual(
      distribution,
    );
    expect(distribution.some(({ damage }) => damage > 65535)).toBe(true);
    expect(calculateMoveDistribution(data, versions, c)).toMatchObject({
      status: "partial",
      distribution: { condition: "unconditional", outcomes: distribution },
    });
  } finally {
    stub.mockRestore();
  }
});

it("applies Life Orb per strike before convolving a two-hit move", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
  });
  required(data.species[0]).learnset.push("doublehit");
  const c = context();
  c.moveId = showdownIdSchema.parse("doublehit");
  c.attacker.moves[3] = c.moveId;
  c.attackerState.itemId = showdownIdSchema.parse("lifeorb");
  c.defenderScreens.reflect = true;
  const base = Math.floor(Math.floor((22 * 35 * 104) / 85) / 50) + 2;
  const single = (roll: number) =>
    Math.max(
      1,
      Math.floor((Math.floor((base * roll) / 100) * 2662 + 2047) / 4096),
    );
  const expected = new Map<number, number>();
  for (let first = 85; first <= 100; first++) {
    for (let second = 85; second <= 100; second++) {
      const damage = single(first) + single(second);
      expected.set(damage, (expected.get(damage) ?? 0) + 1 / 256);
    }
  }
  expect(outcomes(c, data)).toEqual(
    [...expected].map(([damage, probability]) => ({ damage, probability })),
  );
});

it("applies physical abilities and choice items before the base damage formula", () => {
  // Independent arithmetic: level factor 22, power 85, defense 85, no STAB.
  for (const [ability, item, status, attack] of [
    ["hugepower", null, "healthy", 208],
    ["purepower", "choiceband", "healthy", 312],
    ["guts", null, "brn", 156],
    ["guts", "choiceband", "psn", 234],
    ["guts", null, "healthy", 104],
    ["pressure", "choiceband", "healthy", 156],
    ["pressure", "choicespecs", "healthy", 104],
  ] as const) {
    const c = context();
    c.attackerState.abilityId = showdownIdSchema.parse(ability);
    c.attackerState.itemId =
      item === null ? null : showdownIdSchema.parse(item);
    c.attackerState.status = status;
    const base = Math.floor(Math.floor((22 * 85 * attack) / 85) / 50) + 2;
    const expected = new Map<number, number>();
    for (let random = 85; random <= 100; random++) {
      const damage = Math.floor((base * random) / 100);
      expected.set(damage, (expected.get(damage) ?? 0) + 1 / 16);
    }
    expect(outcomes(c)).toEqual(
      [...expected].map(([damage, probability]) => ({ damage, probability })),
    );
  }
});

it("rounds chained attack factors once and keeps special and fixed attacks independent", () => {
  const c = context();
  c.attacker.statPoints = { ...points, atk: 1 };
  c.attackerState.abilityId = showdownIdSchema.parse("guts");
  c.attackerState.status = "brn";
  c.attackerState.itemId = showdownIdSchema.parse("choiceband");
  // 105 * 2.25 = 236.25 -> 236, rather than rounding twice to 235.
  expect(outcomes(c).at(-1)?.damage).toBe(105);
  c.moveId = showdownIdSchema.parse("flamethrower");
  const ordinary = outcomes(c);
  c.attackerState.abilityId = showdownIdSchema.parse("purepower");
  expect(outcomes(c)).toEqual(ordinary);
  c.attackerState.itemId = showdownIdSchema.parse("choicespecs");
  // SpA 129 -> 193 (half down); SpD 130; base 60, then fire STAB 90.
  expect(outcomes(c).at(-1)?.damage).toBe(90);
  c.moveId = showdownIdSchema.parse("seismictoss");
  expect(outcomes(c)).toEqual([{ damage: 50, probability: 1 }]);
  c.attackerState.itemId = { kind: "unknown" };
  expect(calculateDamage(master, versions, c).status).toBe("unsupported");
});

it("convolves fixed two-hit moves after per-strike rounding", () => {
  const data = structuredClone(master);
  const c = context();
  for (const [id, type, power, effectiveness] of [
    ["doublehit", "normal", 35, 1],
    ["doublekick", "fighting", 30, 2],
  ] as const) {
    data.moves.push({
      id,
      type,
      category: "physical",
      basePower: power,
      accuracy: 100,
      critRatio: 1,
    });
    required(data.species[0]).learnset.push(id);
    c.attacker.moves[3] = showdownIdSchema.parse(id);
    c.moveId = showdownIdSchema.parse(id);
    for (const burned of [false, true]) {
      c.attackerState.status = burned ? "brn" : "healthy";
      c.defenderScreens.reflect = true;
      const base = Math.floor(Math.floor((22 * power * 104) / 85) / 50) + 2;
      const counts = new Map<number, number>();
      const single = (roll: number) => {
        let damage = Math.floor((base * roll) / 100) * effectiveness;
        if (burned) damage = Math.ceil(damage / 2 - 0.5);
        return Math.max(1, Math.ceil(damage / 2 - 0.5));
      };
      for (let first = 85; first <= 100; first++)
        for (let second = 85; second <= 100; second++) {
          const total = single(first) + single(second);
          counts.set(total, (counts.get(total) ?? 0) + 1 / 256);
        }
      expect(outcomes(c, data)).toEqual(
        [...counts].map(([damage, probability]) => ({ damage, probability })),
      );
      expect(calculateDamage(data, versions, c)).toMatchObject({
        assumptions: expect.arrayContaining([
          "Both strikes land without critical hits, with independent damage rolls",
        ]),
      });
    }
    c.critical = true;
    expect(calculateDamage(data, versions, c)).toMatchObject({
      status: "unsupported",
      reason: "Per-hit critical combinations are not supported",
    });
    c.critical = false;
  }
});

it("scales Facade only for burn, paralysis and poison without burn reduction", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "facade",
    type: "normal",
    category: "physical",
    basePower: 70,
  });
  required(data.species[0]).learnset.push("facade");
  const c = context();
  c.moveId = showdownIdSchema.parse("facade");
  c.attacker.moves[3] = c.moveId;
  for (const status of [
    "healthy",
    "brn",
    "par",
    "psn",
    "tox",
    "slp",
    "frz",
  ] as const) {
    c.attackerState.status = status;
    for (const critical of [false, true]) {
      c.critical = critical;
      c.defenderScreens.reflect = true;
      const power = ["brn", "par", "psn", "tox"].includes(status) ? 140 : 70;
      let base = Math.floor(Math.floor((22 * power * 104) / 85) / 50) + 2;
      if (critical) base = Math.floor(base * 1.5);
      const counts = new Map<number, number>();
      for (let roll = 85; roll <= 100; roll++) {
        let damage = Math.floor((base * roll) / 100);
        if (!critical) damage = Math.ceil(damage / 2 - 0.5);
        counts.set(damage, (counts.get(damage) ?? 0) + 1 / 16);
      }
      expect(outcomes(c, data)).toEqual(
        [...counts].map(([damage, probability]) => ({ damage, probability })),
      );
    }
  }
  c.attackerState.status = null;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.status = "brn";
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  required(data.moves.at(-1)).basePower = 140;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it("preserves immunity and rejects changed parameters for two-hit moves", () => {
  const data = structuredClone(master);
  const c = context();
  data.moves.push({
    id: "doublehit",
    type: "normal",
    category: "physical",
    basePower: 35,
  });
  required(data.species[0]).learnset.push("doublehit");
  c.attacker.moves[3] = showdownIdSchema.parse("doublehit");
  c.moveId = showdownIdSchema.parse("doublehit");
  c.defenderState.currentHp = {
    kind: "exact",
    value: 40,
    full: false,
    fainted: false,
  };
  // Only the pair (100, 100) reaches 40; KO uses the convolved distribution.
  expect(calculateBulk(data, versions, c)).toMatchObject({
    oneHitKO: { condition: "on-hit", probability: 1 / 256 },
  });
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  required(data.moves.at(-1)).basePower = 36;
  expect(calculateDamage(data, versions, c)).toMatchObject({
    status: "unsupported",
  });
});

it("mixes ordinary variable hit counts after per-strike rounding", () => {
  for (const [id, type, power, effectiveness] of [
    ["bulletseed", "grass", 25, 1],
    ["iciclespear", "ice", 25, 2],
    ["rockblast", "rock", 25, 0.5],
    ["armthrust", "fighting", 15, 2],
  ] as const) {
    const data = structuredClone(master);
    data.moves.push({
      id,
      type,
      category: "physical",
      basePower: power,
      accuracy: 100,
      critRatio: 1,
    });
    data.types = data.types.filter((entry) => entry.id !== type);
    data.types.push({
      id: type,
      effectiveness: { normal: effectiveness, ghost: 0 },
    });
    required(data.species[0]).learnset.push(id);
    const c = context();
    c.moveId = showdownIdSchema.parse(id);
    c.attacker.moves[3] = c.moveId;
    for (const burned of [false, true]) {
      c.attackerState.status = burned ? "brn" : "healthy";
      c.defenderScreens.reflect = true;
      const before = structuredClone({ data, c });
      const base = Math.floor(Math.floor((22 * power * 104) / 85) / 50) + 2;
      const single = (roll: number) => {
        let damage = Math.floor(
          Math.floor((base * roll) / 100) * effectiveness,
        );
        if (burned) damage = Math.ceil(damage / 2 - 0.5);
        return Math.max(1, Math.ceil(damage / 2 - 0.5));
      };
      const expected = new Map<number, number>();
      const singleRolls = Array.from({ length: 16 }, (_, i) => single(85 + i));
      // Enumerate every ordered roll sequence, independently of production convolution.
      for (const [hits, weight] of [
        [2, 0.35],
        [3, 0.35],
        [4, 0.15],
        [5, 0.15],
      ] as const) {
        const counts = new Map<number, number>();
        const visit = (remaining: number, total: number) => {
          if (remaining === 0) {
            counts.set(total, (counts.get(total) ?? 0) + 1);
            return;
          }
          for (const damage of singleRolls)
            visit(remaining - 1, total + damage);
        };
        visit(hits, 0);
        for (const [damage, count] of counts)
          expected.set(
            damage,
            (expected.get(damage) ?? 0) + (weight * count) / 16 ** hits,
          );
      }
      const result = calculateDamage(data, versions, c);
      expect(result.status).toBe("partial");
      if (result.status !== "partial") throw new Error("Expected distribution");
      calculationResultSchema.parse(result);
      expect(result.verified).toBe(false);
      expect(result.distribution.condition).toBe("on-hit");
      expect(result.distribution.outcomes).toHaveLength(expected.size);
      for (const { damage, probability } of result.distribution.outcomes)
        expect(probability).toBeCloseTo(required(expected.get(damage)), 12);
      expect(
        result.distribution.outcomes.reduce(
          (sum, entry) => sum + entry.probability,
          0,
        ),
      ).toBeCloseTo(1, 12);
      expect(result.assumptions).toContain(
        "Standard 2/3/4/5-hit probabilities 35/35/15/15 percent",
      );
      expect({ data, c }).toEqual(before);
      const hp = 10;
      c.defenderState.currentHp = {
        kind: "exact",
        value: hp,
        full: false,
        fainted: false,
      };
      const chance = [...expected].reduce(
        (sum, [damage, probability]) => sum + (damage >= hp ? probability : 0),
        0,
      );
      const bulk = calculateBulk(data, versions, c);
      expect(bulk.status).toBe("partial");
      if (bulk.status === "partial")
        expect(bulk.oneHitKO.probability).toBeCloseTo(chance, 12);
    }
  }
});

it.each([
  "conditional",
  "unconditional",
] as const)("handles lethal multistrike rounding error in %s bulk", (distribution) => {
  const data = structuredClone(master);
  required(data.species[0]).learnset.push("bulletseed");
  data.moves.push({
    id: "bulletseed",
    type: "grass",
    category: "physical",
    basePower: 25,
    accuracy: 100,
    critRatio: 1,
  });
  data.types.push({ id: "grass", effectiveness: { normal: 1 } });
  const c = context();
  c.moveId = showdownIdSchema.parse("bulletseed");
  c.attacker.moves[3] = c.moveId;
  c.defenderState.currentHp = {
    kind: "exact",
    value: 1,
    full: false,
    fainted: false,
  };
  const options = { distribution };
  required(data.species[0]).baseStats.atk =
    distribution === "conditional" ? 80 : 104;
  const result = calculateDamage(data, versions, c, options);
  if (result.status !== "partial") throw new Error("Expected distribution");
  expect(
    result.distribution.outcomes.reduce((sum, o) => sum + o.probability, 0),
  ).toBeGreaterThan(1);
  expect(calculateBulk(data, versions, c, options)).toMatchObject({
    status: "partial",
    result,
    remainingHp: 1,
    oneHitKO: {
      condition: result.distribution.condition,
      probability: 1,
    },
  });
});

it("handles unconditional multistrike supports larger than 4096 in KO and bulk", () => {
  const data = structuredClone(master);
  required(data.species[0]).baseStats.atk = 130;
  required(data.species[0]).types = ["grass"];
  required(data.species[1]).baseStats.def = 68;
  required(data.species[1]).types = ["water", "ground"];
  required(data.species[0]).learnset.push("bulletseed");
  data.moves.push({
    id: "bulletseed",
    type: "grass",
    category: "physical",
    basePower: 25,
    accuracy: 100,
    critRatio: 1,
  });
  data.types.push({ id: "grass", effectiveness: { water: 2, ground: 2 } });
  const c = context();
  c.moveId = showdownIdSchema.parse("bulletseed");
  c.attacker.moves[3] = c.moveId;
  c.attacker.natureId = showdownIdSchema.parse("adamant");
  c.attacker.statPoints = { ...points, atk: 32 };
  c.attackerState.ranks.atk = 6;
  c.attackerState.abilityId = showdownIdSchema.parse("technician");
  c.attackerState.itemId = showdownIdSchema.parse("choiceband");
  c.defenderState.ranks.def = -6;
  c.critical = "unknown";
  const options = { distribution: "unconditional" as const };
  const result = calculateDamage(data, versions, c, options);
  if (result.status !== "partial") throw new Error("Expected distribution");
  expect(result.distribution.outcomes.length).toBe(5217);
  expect(calculateKOChance(result.distribution, 100, 1)).toMatchObject({
    condition: "unconditional",
    probability: 1,
  });
  const total = result.distribution.outcomes.reduce(
    (sum, o) => sum + o.probability,
    0,
  );
  for (const hp of [0, 100]) {
    c.defenderState.currentHp = {
      kind: "exact",
      value: hp,
      full: false,
      fainted: hp === 0,
    };
    const bulk = calculateBulk(data, versions, c, options);
    if (bulk.status !== "partial") throw new Error("Expected bulk");
    expect(bulk.result).toEqual(result);
    expect(bulk.oneHitKO.condition).toBe("unconditional");
    expect(bulk.oneHitKO.probability).toBeCloseTo(
      result.distribution.outcomes.reduce(
        (sum, o) => sum + (o.damage >= hp ? o.probability : 0),
        0,
      ) / total,
      12,
    );
  }
});

it("rejects per-hit criticals and count-changing mechanics for variable strikes", () => {
  const data = structuredClone(master);
  data.moves.push({
    id: "bulletseed",
    type: "grass",
    category: "physical",
    basePower: 25,
  });
  data.types.push({ id: "grass", effectiveness: { normal: 1, ghost: 0 } });
  required(data.species[0]).learnset.push("bulletseed");
  const c = context();
  c.moveId = showdownIdSchema.parse("bulletseed");
  c.attacker.moves[3] = c.moveId;
  for (const critical of [true, "unknown"] as const) {
    c.critical = critical;
    expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  }
  c.critical = false;
  c.attackerState.abilityId = showdownIdSchema.parse("skilllink");
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.abilityId = showdownIdSchema.parse("pressure");
  c.attackerState.itemId = showdownIdSchema.parse("loadeddice");
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
  c.attackerState.itemId = null;
  required(data.species[1]).types = ["ghost"];
  expect(outcomes(c, data)).toEqual([{ damage: 0, probability: 1 }]);
  required(data.moves.at(-1)).basePower = 26;
  expect(calculateDamage(data, versions, c).status).toBe("unsupported");
});

it.each([
  "move",
  "ability",
  "item",
])("retains the candidate without a numeric result for an unsupported %s", (kind) => {
  const c = context();
  if (kind === "move") c.moveId = showdownIdSchema.parse("pinmissile");
  if (kind === "ability")
    c.defenderState.abilityId = showdownIdSchema.parse("levitate");
  if (kind === "item")
    c.defenderState.itemId = showdownIdSchema.parse("leftovers");
  const result = calculateDamage(master, versions, c);
  expect(result).toEqual({
    status: "unsupported",
    versions,
    reason: expect.any(String),
  });
  expect(canExclude(result)).toBe(false);
});

it("mixes per-strike criticals independently for all six ordinary multistrikes", () => {
  for (const [id, type, power, hit, variable] of [
    ["doublehit", "normal", 35, 0.9, false],
    ["doublekick", "fighting", 30, 1, false],
    ["bulletseed", "grass", 25, 1, true],
    ["iciclespear", "ice", 25, 1, true],
    ["rockblast", "rock", 25, 0.9, true],
    ["armthrust", "fighting", 15, 1, true],
  ] as const) {
    const data = structuredClone(master);
    data.moves.push({
      id,
      type,
      category: "physical",
      basePower: power,
      accuracy: hit * 100,
      critRatio: id === "doublehit" ? 2 : 1,
    });
    data.types = [{ id: type, effectiveness: { normal: 1, ghost: 0 } }];
    required(data.species[0]).learnset.push(id);
    const c = context();
    c.moveId = showdownIdSchema.parse(id);
    c.attacker.moves[3] = c.moveId;
    c.attackerState.status = "brn";
    c.defenderScreens.reflect = true;
    const before = structuredClone({ data, c });
    // Independent integer damage oracle, including critical screen bypass and burn.
    const base = Math.floor(Math.floor((22 * power * 104) / 85) / 50) + 2;
    const single = new Map<number, number>();
    for (const critical of [false, true])
      for (let roll = 85; roll <= 100; roll++) {
        const rolled = Math.floor(
          ((critical ? Math.floor(base * 1.5) : base) * roll) / 100,
        );
        let damage = Math.ceil(rolled / 2 - 0.5);
        if (!critical) damage = Math.ceil(damage / 2 - 0.5);
        damage = Math.max(1, damage);
        single.set(
          damage,
          (single.get(damage) ?? 0) +
            (critical
              ? id === "doublehit"
                ? 1 / 8
                : 1 / 24
              : id === "doublehit"
                ? 7 / 8
                : 23 / 24) /
              16,
        );
      }
    const expected = new Map<number, number>();
    if (hit < 1) expected.set(0, 1 - hit);
    // Recursive sequence enumeration, rather than production dynamic convolution.
    const visit = (remaining: number, total: number, probability: number) => {
      if (!remaining) {
        expected.set(total, (expected.get(total) ?? 0) + probability);
        return;
      }
      for (const [damage, weight] of single)
        visit(remaining - 1, total + damage, probability * weight);
    };
    for (let count = 2; count <= (variable ? 5 : 2); count++)
      visit(count, 0, hit * (variable ? (count <= 3 ? 0.35 : 0.15) : 1));
    const result = calculateMoveDistribution(data, versions, c);
    expect(
      calculateDamage(data, versions, c, { distribution: "unconditional" }),
    ).toEqual(result);
    if (result.status !== "partial")
      throw new Error("Expected multistrike distribution");
    calculationResultSchema.parse(result);
    expect(result.distribution.condition).toBe("unconditional");
    expect(canExclude(result)).toBe(false);
    expect(result.distribution.outcomes.map((o) => o.damage)).toEqual(
      [...expected.keys()].sort((a, b) => a - b),
    );
    for (const outcome of result.distribution.outcomes)
      expect(outcome.probability).toBeCloseTo(
        expected.get(outcome.damage) ?? -1,
        11,
      );
    expect(
      result.distribution.outcomes.reduce((sum, o) => sum + o.probability, 0),
    ).toBeCloseTo(1, 12);
    expect({ data, c }).toEqual(before);
    c.critical = "unknown";
    expect(calculateMoveDistribution(data, versions, c)).toEqual(result);
    c.attackerState.ranks.accuracy = -6;
    const reduced = calculateMoveDistribution(data, versions, c);
    if (reduced.status !== "partial")
      throw new Error("Expected reduced accuracy");
    expect(
      reduced.distribution.outcomes.find((o) => o.damage === 0)?.probability,
    ).toBeCloseTo(1 - Math.floor((hit * 100) / 3) / 100, 12);
    c.attackerState.ranks.accuracy = 0;
    data.dataVersion = "other";
    expect(calculateMoveDistribution(data, versions, c).status).toBe(
      "unsupported",
    );
    data.dataVersion = "fixed";
    required(data.species[1]).types = ["ghost"];
    expect(calculateMoveDistribution(data, versions, c)).toMatchObject({
      distribution: {
        condition: "unconditional",
        outcomes: [{ damage: 0, probability: expect.closeTo(1, 12) }],
      },
    });
    required(data.species[1]).types = ["normal"];
    c.attackerState.ranks.accuracy = null;
    expect(calculateMoveDistribution(data, versions, c).status).toBe(
      "unsupported",
    );
    c.attackerState.ranks.accuracy = 0;
    c.attackerState.abilityId = showdownIdSchema.parse("skilllink");
    expect(calculateMoveDistribution(data, versions, c).status).toBe(
      "unsupported",
    );
  }
});

it("selects unconditional distributions through all eight-API bindings without changing the default", async () => {
  const c = context();
  c.attackerState.ranks.accuracy = -1;
  c.defenderState.ranks.evasion = 0;
  const original = structuredClone(c);
  const options = { distribution: "unconditional" as const };
  const expected = calculateMoveDistribution(master, versions, c);
  expect(expected.status).toBe("partial");
  if (expected.status === "unsupported") throw new Error(expected.reason);
  expect(expected.distribution.condition).toBe("unconditional");
  expect(
    expected.distribution.outcomes.find((o) => o.damage === 0)?.probability,
  ).toBe(0.25);
  expect(calculateDamage(master, versions, c, options)).toEqual(expected);
  expect(calculateDamage(master, versions, c)).toEqual(
    calculateDamage(master, versions, c, { distribution: "conditional" }),
  );
  expect(
    calculateMoves(master, versions, c, ["bodyslam"], options)[0]?.result,
  ).toEqual(expected);
  expect(
    calculateMatchups(master, versions, [c], options).results[0]?.result,
  ).toEqual(expected);
  expect(
    (await runMatchupBatch(master, versions, [c], options)).results[0]?.result,
  ).toEqual(expected);
  const pinned = bindPinnedEngine(master, versions);
  expect(pinned.calculateDamage(c, options)).toEqual(expected);
  expect(pinned.calculateMoves(c, ["bodyslam"], options)[0]?.result).toEqual(
    expected,
  );
  expect(pinned.calculateMatchups([c], options).results[0]?.result).toEqual(
    expected,
  );
  const hp = {
    kind: "exact",
    value: 100,
    full: false,
    fainted: false,
  } as const;
  c.defenderState.currentHp = hp;
  const bulk = calculateBulk(master, versions, c, options);
  expect(pinned.calculateBulk(c, options)).toEqual(bulk);
  expect(bulk).toMatchObject({
    status: "partial",
    result: expected,
    oneHitKO: { condition: "unconditional" },
  });
  expect({
    ...c,
    defenderState: {
      ...c.defenderState,
      currentHp: original.defenderState.currentHp,
    },
  }).toEqual(original);
  expect(() =>
    calculateDamage(master, versions, c, {
      distribution: "invalid" as "conditional",
    }),
  ).toThrow(RangeError);
  expect(
    calculateDamage(master, { ...versions, dataVersion: "wrong" }, c, options)
      .status,
  ).toBe("unsupported");
  c.attackerState.ranks.accuracy = null;
  expect(calculateDamage(master, versions, c, options).status).toBe(
    "unsupported",
  );
});

it("pins unconditional selection at Worker initialization and rejects unknown modes", async () => {
  vi.useFakeTimers();
  try {
    const c = context();
    const versions = { ...c.versions, engineVersion: "m02-v2" };
    c.versions = versions;
    c.attackerState.ranks.accuracy = -1;
    c.defenderState.ranks.evasion = 0;
    for (const engineVersion of ["m02-v1", "m02-v2"]) {
      versions.engineVersion = engineVersion;
      for (const distribution of [
        undefined,
        "conditional",
        "unconditional",
        "invalid",
      ]) {
        let receive: (event: MessageEvent) => void = () => {};
        const output: unknown[] = [];
        let closed = false;
        installCalculationWorker({
          addEventListener: (_type, listener) => {
            receive = listener;
          },
          postMessage: (data) => {
            output.push(data);
          },
          close: () => {
            closed = true;
          },
        });
        const initialization = {
          kind: "initialize-calculation",
          master,
          versions,
          distribution,
        };
        receive(new MessageEvent("message", { data: initialization }));
        if (
          distribution === "invalid" ||
          (engineVersion === "m02-v1" && distribution === "unconditional")
        ) {
          expect(closed).toBe(true);
          expect(output).toEqual([
            { kind: "calculation-initialization-failed" },
          ]);
          continue;
        }
        initialization.distribution = "invalid";
        expect(output[0]).toEqual({ kind: "calculation-ready", versions });
        receive(
          new MessageEvent("message", {
            data: {
              protocolVersion: 1,
              requestId: rawBuild.id,
              revision: 0,
              versions: {
                ...versions,
                inferenceVersion: "test1",
                metaVersion: null,
              },
              kind: "calculate",
              payload: c,
            },
          }),
        );
        await vi.runAllTimersAsync();
        const response = output.at(-1) as { kind: string; payload: unknown };
        expect(response.kind).toBe("result");
        const expected =
          engineVersion === "m02-v1"
            ? calculateV1Damage(master, versions, c)
            : calculateDamage(master, versions, c, {
                distribution: distribution as
                  | "conditional"
                  | "unconditional"
                  | undefined,
              });
        expect(response.payload).toEqual(expected);
        expect(closed).toBe(false);
      }
    }
  } finally {
    vi.useRealTimers();
  }
});

it("pins batch distribution mode before progress callbacks and task yields", async () => {
  const c = context();
  c.attackerState.ranks.accuracy = -1;
  c.defenderState.ranks.evasion = 0;
  const expected = calculateDamage(master, versions, c, {
    distribution: "unconditional",
  });
  for (const asynchronous of [false, true]) {
    const options: {
      distribution: "unconditional" | "conditional";
      onProgress: () => void;
    } = {
      distribution: "unconditional",
      onProgress: () => {
        options.distribution = "conditional";
      },
    };
    const result = asynchronous
      ? await runMatchupBatch(master, versions, [c, c], options)
      : calculateMatchups(master, versions, [c, c], options);
    expect(result.results.map((r) => r.result)).toEqual([expected, expected]);
  }
});

it("uses pinned move rates and refuses missing or malformed rate attributes", () => {
  const data = structuredClone(master);
  const move = required(data.moves[0]);
  const c = context();
  const calculate = () =>
    calculateDamage(data, versions, c, { distribution: "unconditional" });
  move.accuracy = 25;
  let result = calculate();
  if (result.status !== "partial") throw new Error("Expected distribution");
  expect(
    result.distribution.outcomes.find((o) => o.damage === 0)?.probability,
  ).toBeCloseTo(0.75);
  for (const rank of [0, 1, 2, 3, 4]) {
    move.accuracy = true;
    move.critRatio = rank;
    c.attackerState.ranks.accuracy = null;
    c.defenderState.ranks.evasion = null;
    result = calculate();
    expect(result.status).toBe("partial");
    if (result.status !== "partial") throw new Error("Expected guaranteed hit");
    expect(result.distribution.outcomes.some((o) => o.damage === 0)).toBe(
      false,
    );
    const normal = calculateDamage(data, versions, { ...c, critical: false });
    const critical = calculateDamage(data, versions, { ...c, critical: true });
    if (normal.status !== "partial" || critical.status !== "partial")
      throw new Error("Expected branches");
    const expected = mixDamageDistribution(
      normal.distribution,
      critical.distribution,
      1,
      required([0, 1 / 24, 1 / 8, 1 / 2, 1][rank]),
    );
    expect(result.distribution).toEqual(expected.distribution);
  }
  move.willCrit = true;
  result = calculate();
  const critical = calculateDamage(data, versions, { ...c, critical: true });
  if (result.status !== "partial" || critical.status !== "partial")
    throw new Error("Expected critical");
  expect(result.distribution.outcomes).toEqual(critical.distribution.outcomes);
  move.willCrit = false;
  result = calculate();
  const normal = calculateDamage(data, versions, { ...c, critical: false });
  if (result.status !== "partial" || normal.status !== "partial")
    throw new Error("Expected noncritical");
  expect(result.distribution.outcomes).toEqual(normal.distribution.outcomes);
  delete move.willCrit;
  for (const attribute of ["accuracy", "critRatio"] as const) {
    const copy = { ...move };
    delete move[attribute];
    expect(calculate().status).toBe("unsupported");
    Object.assign(move, copy);
  }
  for (const critRatio of [-1, 1.5, 5, NaN]) {
    move.critRatio = critRatio;
    expect(calculate().status).toBe("unsupported");
  }
  move.critRatio = 1;
  for (const willCrit of [null, 0, "false"]) {
    Object.assign(move, { willCrit });
    expect(calculate().status).toBe("unsupported");
  }
});

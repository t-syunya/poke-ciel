import { expect, it } from "vitest";
import {
  calculateSpeed,
  type SpeedField,
} from "../packages/battle-engine/src/index";
import type { StatMaster } from "../packages/battle-engine/src/stats";
import rawBuild from "./fixtures/domain/build-v1.json";

const master: StatMaster = {
  species: [
    {
      id: "synthetic",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 81 },
      abilities: ["pressure"],
      learnset: ["synthetic"],
    },
  ],
  rulesets: [
    {
      id: "test",
      verified: true,
      unsupported: [],
      species: ["synthetic"],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
const build = {
  ...rawBuild,
  natureId: "hardy",
  abilityId: "pressure",
  statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
};
const state = {
  currentHp: null,
  ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
  status: "healthy",
  abilityId: "pressure",
  itemId: null,
};
const field: SpeedField = { weather: "none", tailwind: false };
const speed = (change = {}, environment: SpeedField = field) =>
  calculateSpeed(master, "test", build, { ...state, ...change }, environment);

it("calculates speed ranks with flooring at both boundaries", () => {
  for (const [rank, expected] of [
    [-6, 25],
    [-1, 67],
    [0, 101],
    [1, 151],
    [6, 404],
  ]) {
    expect(speed({ ranks: { ...state.ranks, spe: rank } })).toMatchObject({
      status: "success",
      speed: expected,
      verified: false,
    });
  }
});

it("combines items, Tailwind and paralysis in order with half-down rounding", () => {
  expect(speed({ itemId: "choicescarf" })).toMatchObject({ speed: 151 });
  expect(speed({ itemId: "ironball" })).toMatchObject({ speed: 50 });
  expect(
    speed(
      { itemId: "choicescarf", status: "par" },
      { ...field, tailwind: true },
    ),
  ).toMatchObject({ speed: 151 });
  expect(speed({ status: "par" })).toMatchObject({ speed: 50 });
});

it("applies weather abilities and Quick Feet without doubling the paralysis penalty", () => {
  for (const [abilityId, weather] of [
    ["swiftswim", "rain"],
    ["chlorophyll", "sun"],
    ["sandrush", "sandstorm"],
    ["slushrush", "snow"],
  ] as const) {
    expect(speed({ abilityId }, { ...field, weather })).toMatchObject({
      speed: 202,
    });
    expect(speed({ abilityId })).toMatchObject({ speed: 101 });
  }
  expect(speed({ abilityId: "quickfeet", status: "par" })).toMatchObject({
    speed: 151,
  });
  expect(speed({ abilityId: "quickfeet" })).toMatchObject({ speed: 101 });
});

it("keeps unknown, unsupported and invalid state out of numerical results", () => {
  for (const change of [
    { ranks: { ...state.ranks, spe: null } },
    { ranks: { ...state.ranks, spe: 7 } },
    { status: null },
    { abilityId: null },
    { abilityId: "unburden" },
    { itemId: { kind: "unknown" } },
    { itemId: "quickpowder" },
  ]) {
    expect(speed(change)).toMatchObject({ status: "unsupported" });
    expect(speed(change)).not.toHaveProperty("speed");
  }
  expect(speed({}, { ...field, weather: null }).status).toBe("unsupported");
  expect(calculateSpeed(master, "test", {}, state, field).status).toBe(
    "unsupported",
  );
});

it("preserves same-speed ties and leaves priority and Trick Room to callers", () => {
  expect(speed()).toEqual(
    speed({
      currentHp: { kind: "exact", value: 1, full: false, fainted: false },
    }),
  );
  const result = speed();
  if (result.status !== "success") throw new Error("Expected supported speed");
  expect(result.modifiers).toEqual([
    { source: "rank", numerator: 2, denominator: 2 },
  ]);
});

it("matches the published M-1 Choice Scarf Weavile speed benchmark", () => {
  const data = structuredClone(master);
  const species = data.species[0];
  const rule = data.rulesets[0];
  if (!species || !rule) throw new Error("Missing speed fixture");
  species.id = "weavile";
  species.baseStats.spe = 125;
  rule.species = ["weavile"];
  rule.items = ["choicescarf"];
  const teamBuild = {
    ...build,
    speciesId: "weavile",
    natureId: "adamant",
    itemId: "choicescarf",
    statPoints: { ...build.statPoints, atk: 32, spe: 32 },
  };
  expect(
    calculateSpeed(
      data,
      "test",
      teamBuild,
      { ...state, itemId: "choicescarf" },
      field,
    ),
  ).toMatchObject({ status: "success", speed: 265, verified: false });
});

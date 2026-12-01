import { expect, it } from "vitest";
import {
  inspect,
  refresh,
  runSpike,
  sources,
} from "../scripts/battle-data-spike.mjs";
import evidence from "./fixtures/battle-data-spike.json";

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing test input");
  return value;
}

// Synthetic inputs, not copied API rows.
const sample = () => ({
  format: "Singles",
  showdownId: "garchomp",
  season: "Current",
  date: null,
  rows: [
    "move",
    "held_item",
    "teammate",
    "stat_alignment",
    "stat_points",
    "ability",
  ].map((category) => ({
    category,
    rank: 1,
    percentage: "0%",
    percentage_value: 0,
    hp_points: 0,
    attack_points: 32,
    defense_points: 0,
    sp_atk_points: 0,
    sp_def_points: 0,
    speed_points: 32,
  })),
});
it("pins the 52-row aggregate evidence without raw responses", () => {
  expect(evidence.sources).toEqual(sources);
  expect(
    Object.values(evidence.statistics).reduce((n, group) => n + group.count, 0),
  ).toBe(52);
  expect(evidence.statistics.teammate.missingPercentage).toBe(10);
  expect(evidence.statistics.move.percentageSum).toBe(293.4);
});
it("accepts 0/100 and points 0/32; preserves null separately from zero", () => {
  const data = sample();
  present(data.rows[0]).percentage_value = 100;
  present(data.rows[0]).percentage = "100%";
  expect(present(inspect(data).move).percentageSum).toBe(100);
  const nullable = {
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      percentage_value: null,
      percentage: "",
    })),
  };
  expect(present(inspect(nullable).move).missingPercentage).toBe(1);
});
it("rejects invalid percentages, missing categories, duplicate ranks and invalid points", () => {
  for (const p of [-1, 101, Number.NaN, Number.POSITIVE_INFINITY]) {
    const data = sample();
    present(data.rows[0]).percentage_value = p;
    expect(() => inspect(data)).toThrow();
  }
  const data = sample();
  data.rows.pop();
  expect(() => inspect(data)).toThrow();
  const duplicate = sample();
  duplicate.rows.push(present(duplicate.rows[0]));
  expect(() => inspect(duplicate)).toThrow();
  for (const p of [-1, 33, 0.5]) {
    const bad = sample();
    present(bad.rows[4]).hp_points = p;
    expect(() => inspect(bad)).toThrow();
  }
  expect(() => inspect({})).toThrow();
  expect(() => runSpike("data/nonexistent-battle-spike")).toThrow();
});
it("retains the previous good result for retrieval, JSON and quality failures", async () => {
  const previous = inspect(sample());
  expect((await refresh(previous, async () => sample())).status).toBe(
    "updated",
  );
  for (const load of [
    async () => {
      throw new Error("timeout/429/503");
    },
    async () => ({}),
    async () => JSON.parse("invalid"),
  ]) {
    const result = await refresh(previous, load);
    expect(result.status).toBe("stale");
    expect(result.current).toBe(previous);
    expect((await refresh(null, load)).status).toBe("unavailable");
  }
});

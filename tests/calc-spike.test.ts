import { describe, expect, it } from "vitest";
import {
  compare,
  distribution,
  revisions,
  runSpike,
} from "../scripts/calc-spike.mjs";
import fixture from "./fixtures/calc-spike.json";

describe("P00-04 pinned comparison evidence", () => {
  it("records all stat boundaries and isolates the base-1 HP discrepancy", () => {
    expect(fixture.revisions).toEqual(revisions);
    expect(fixture.statRows).toHaveLength(216);
    const differences = fixture.statRows.filter(
      (row) => row.calc !== row.showdown,
    );
    expect(differences).toHaveLength(12);
    for (const row of fixture.statRows) {
      expect(row.status).toBe(compare(row.calc, row.showdown));
      expect(row.status === "unsupported").toBe(
        row.stat === "hp" && row.base === 1,
      );
    }
    expect(new Set(fixture.statRows.map((row) => row.points))).toEqual(
      new Set([0, 1, 31, 32]),
    );
  });

  it("compares every roll and preserves probability mass for physical, special and modifiers", () => {
    expect(fixture.damageRows.map((row) => row.id)).toEqual([
      "physical",
      "special-stab",
      "critical",
      "burn",
      "points-max",
      "rain",
      "champions-slash",
    ]);
    for (const row of fixture.damageRows) {
      expect(row.calc).toHaveLength(16);
      expect(row.calc).toEqual(row.showdown);
      expect(row.status).toBe("supported");
      expect(row.distribution).toEqual(distribution(row.calc));
      expect(
        row.distribution.reduce((sum, bin) => sum + bin.probability, 0),
      ).toBe(1);
    }
  });

  it("does not hide a single interior-roll difference behind equal endpoints", () => {
    const rolls = Array.from({ length: 16 }, (_, i) => i + 10);
    const changed = [...rolls];
    changed[7] = 16;
    expect(compare(rolls, changed)).toBe("unsupported");
  });

  it("aggregates duplicates including zero and rejects malformed distributions", () => {
    expect(distribution(Array(16).fill(0))).toEqual([
      { damage: 0, probability: 1 },
    ]);
    expect(distribution([...Array(8).fill(1), ...Array(8).fill(2)])).toEqual([
      { damage: 1, probability: 0.5 },
      { damage: 2, probability: 0.5 },
    ]);
    for (const values of [
      [],
      Array(15).fill(1),
      Array(17).fill(1),
      Array(16).fill(-1),
      Array(16).fill(0.5),
      Array(16).fill(Number.NaN),
    ]) {
      expect(() => distribution(values)).toThrow("sixteen nonnegative integer");
    }
  });

  it("fails when required local source material is missing", () => {
    expect(() => runSpike("tests/fixtures/absent-source")).toThrow();
  });
});

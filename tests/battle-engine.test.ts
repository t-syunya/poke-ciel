import { describe, expect, it } from "vitest";
import { calculateKOChance } from "../packages/battle-engine/src/index";

const distribution = (
  outcomes: { damage: number; probability: number }[],
  condition: "on-hit" | "on-critical-hit" | "unconditional" = "on-hit",
) => ({ condition, outcomes });
const coin = distribution([
  { damage: 0, probability: 0.5 },
  { damage: 10, probability: 0.5 },
]);

describe("calculateKOChance", () => {
  it("convolves independent attacks and includes exact HP", () => {
    expect(calculateKOChance(coin, 10, 1).probability).toBe(0.5);
    expect(calculateKOChance(coin, 10, 2).probability).toBe(0.75);
    expect(calculateKOChance(coin, 20, 2).probability).toBe(0.25);
    expect(calculateKOChance(coin, 21, 2).probability).toBe(0);
  });
  it("preserves conditions and records independence assumptions", () => {
    for (const condition of [
      "on-hit",
      "on-critical-hit",
      "unconditional",
    ] as const) {
      const result = calculateKOChance(
        distribution(coin.outcomes, condition),
        10,
        2,
      );
      expect(result.condition).toBe(condition);
      expect(result.assumptions).toHaveLength(2);
    }
  });
  it("aggregates duplicate damage and ignores zero probability", () => {
    const duplicate = distribution([
      { damage: 10, probability: 0.25 },
      { damage: 0, probability: 0.5 },
      { damage: 10, probability: 0.25 },
      { damage: Number.MAX_SAFE_INTEGER, probability: 0 },
    ]);
    expect(calculateKOChance(duplicate, 20, 3)).toEqual(
      calculateKOChance(coin, 20, 3),
    );
  });
  it("handles no attacks, fainted targets, zero damage and guaranteed KO", () => {
    expect(calculateKOChance(coin, 10, 0).probability).toBe(0);
    expect(calculateKOChance(coin, 0, 0).probability).toBe(1);
    expect(calculateKOChance(coin, 0, 100).probability).toBe(1);
    expect(
      calculateKOChance(distribution([{ damage: 0, probability: 1 }]), 1, 100)
        .probability,
    ).toBe(0);
    expect(
      calculateKOChance(distribution([{ damage: 10, probability: 1 }]), 10, 1)
        .probability,
    ).toBe(1);
  });
  it("normalizes tolerated rounding error and avoids integer overflow", () => {
    expect(
      calculateKOChance(
        distribution([{ damage: 1, probability: 0.9999999999 }]),
        1,
        1,
      ).probability,
    ).toBe(1);
    expect(
      calculateKOChance(
        distribution([{ damage: Number.MAX_SAFE_INTEGER - 1, probability: 1 }]),
        Number.MAX_SAFE_INTEGER,
        2,
      ).probability,
    ).toBe(1);
  });
  it("rejects invalid HP and hit counts", () => {
    for (const hp of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => calculateKOChance(coin, hp, 1)).toThrow();
    }
    for (const hits of [-1, 0.5, NaN, Infinity, 101]) {
      expect(() => calculateKOChance(coin, 10, hits)).toThrow();
    }
  });
  it("rejects malformed, nonfinite and unnormalized distributions", () => {
    for (const input of [
      null,
      {},
      { outcomes: null },
      distribution([]),
      distribution([{ damage: -1, probability: 1 }]),
      distribution([{ damage: 0.5, probability: 1 }]),
      distribution([{ damage: NaN, probability: 1 }]),
      distribution([{ damage: 1, probability: -1 }]),
      distribution([{ damage: 1, probability: NaN }]),
      distribution([{ damage: 1, probability: Infinity }]),
      distribution([{ damage: 1, probability: 0 }]),
      distribution([{ damage: 1, probability: 0.9 }]),
      { condition: "unknown", outcomes: coin.outcomes },
      distribution(
        Array.from({ length: 500_001 }, () => ({
          damage: 1,
          probability: 1 / 500_001,
        })),
      ),
    ]) {
      expect(() => calculateKOChance(input, 10, 1)).toThrow();
    }
  });
  it("caps and aggregates large supports before limiting convolution work", () => {
    const wide = distribution(
      Array.from({ length: 500_000 }, (_, damage) => ({
        damage: damage === 0 ? 0 : damage + 100,
        probability: damage === 0 ? 0.5 : 0.5 / 499_999,
      })),
    );
    expect(calculateKOChance(wide, 100, 2).probability).toBeCloseTo(0.75, 9);
  });
  it("bounds convolution work", () => {
    const large = distribution(
      Array.from({ length: 1024 }, (_, damage) => ({
        damage,
        probability: 1 / 1024,
      })),
    );
    expect(() => calculateKOChance(large, 50_000, 100)).toThrow(/work limit/);
  });
  it("resolves impossible and guaranteed KOs without exhausting convolution work", () => {
    const wide = distribution(
      Array.from({ length: 4096 }, (_, damage) => ({
        damage: damage + 1000,
        probability: 1 / 4096,
      })),
    );
    expect(calculateKOChance(wide, 509_501, 100).probability).toBe(0);
    expect(calculateKOChance(wide, 100_000, 100).probability).toBe(1);
    expect(
      calculateKOChance(wide, Number.MAX_SAFE_INTEGER, 100).probability,
    ).toBe(0);
    // Zero-weight extremes do not affect the reachable damage bounds.
    expect(
      calculateKOChance(
        distribution([
          { damage: 0, probability: 0 },
          { damage: 10, probability: 1 },
          { damage: Number.MAX_SAFE_INTEGER, probability: 0 },
        ]),
        20,
        2,
      ).probability,
    ).toBe(1);
  });
  it("matches exhaustive ordered attack sequences across HP and repetition boundaries", () => {
    const values = [0, 2, 2, 5];
    const input = distribution(
      values.map((damage) => ({ damage, probability: 1 / values.length })),
    );
    const before = structuredClone(input);
    for (let hits = 0; hits <= 5; hits++) {
      // Independent oracle: enumerate every equally likely ordered sequence,
      // without aggregation, capping, or an absorbing KO state.
      let totals = [0];
      for (let hit = 0; hit < hits; hit++)
        totals = totals.flatMap((total) =>
          values.map((value) => total + value),
        );
      for (let hp = 0; hp <= 26; hp++) {
        const expected =
          totals.filter((total) => total >= hp).length / totals.length;
        expect(calculateKOChance(input, hp, hits).probability).toBe(expected);
      }
    }
    expect(input).toEqual(before);
  });
  it("is monotone in attacks and antitone in HP", () => {
    for (let hits = 0; hits < 8; hits++) {
      for (let hp = 1; hp < 45; hp++) {
        const value = calculateKOChance(coin, hp, hits).probability;
        expect(value).toBeLessThanOrEqual(
          calculateKOChance(coin, hp, hits + 1).probability,
        );
        expect(value).toBeGreaterThanOrEqual(
          calculateKOChance(coin, hp + 1, hits).probability,
        );
      }
    }
  });
});

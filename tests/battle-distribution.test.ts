import { describe, expect, it } from "vitest";
import { mixDamageDistribution } from "../packages/battle-engine/src/distribution";
import { calculateKOChance } from "../packages/battle-engine/src/index";

const normal = {
  condition: "on-hit",
  outcomes: [{ damage: 10, probability: 1 }],
};
const critical = {
  condition: "on-critical-hit",
  outcomes: [{ damage: 20, probability: 1 }],
};

describe("unconditional damage arithmetic", () => {
  it("mixes misses and conditional critical hits with a hand-calculated KO", () => {
    const result = mixDamageDistribution(normal, critical, 0.8, 0.25);
    const outcomes = result.distribution.outcomes;
    expect(result.distribution.condition).toBe("unconditional");
    expect(outcomes.map((o) => o.damage)).toEqual([0, 10, 20]);
    for (const [i, probability] of [0.2, 0.6, 0.2].entries())
      expect(outcomes[i]?.probability).toBeCloseTo(probability, 14);
    expect(
      calculateKOChance(result.distribution, 20, 2).probability,
    ).toBeCloseTo(0.72, 14);
    expect(result.assumptions).toHaveLength(3);
  });

  it("handles exact zero and one rates without spurious support", () => {
    expect(mixDamageDistribution(normal, critical, 0, 1).distribution).toEqual({
      condition: "unconditional",
      outcomes: [{ damage: 0, probability: 1 }],
    });
    for (const [rate, damage] of [
      [0, 10],
      [1, 20],
    ] as const)
      expect(
        mixDamageDistribution(normal, critical, 1, rate).distribution.outcomes,
      ).toEqual([{ damage, probability: 1 }]);
  });

  it("aggregates duplicate and immune outcomes, normalizes tolerated error, and preserves inputs", () => {
    const branch = {
      condition: "on-hit",
      outcomes: [
        { damage: 0, probability: 0.5 },
        { damage: 10, probability: 0.25 },
        { damage: 10, probability: 0.2499999999 },
        { damage: 99, probability: 0 },
      ],
    };
    const before = structuredClone(branch);
    const result = mixDamageDistribution(
      branch,
      { condition: "on-critical-hit", outcomes: branch.outcomes },
      0.5,
      0.5,
    );
    expect(result.distribution.outcomes.map((o) => o.damage)).toEqual([0, 10]);
    expect(result.distribution.outcomes[0]?.probability).toBeCloseTo(0.75, 9);
    expect(branch).toEqual(before);
    for (const outcome of result.distribution.outcomes) outcome.probability = 0;
    expect(branch).toEqual(before);
  });

  it("rejects unknown rates and malformed branches even at zero branch weight", () => {
    for (const rate of [NaN, Infinity, -Infinity, -0.01, 1.01]) {
      expect(() => mixDamageDistribution(normal, critical, rate, 0)).toThrow();
      expect(() => mixDamageDistribution(normal, critical, 1, rate)).toThrow();
    }
    for (const invalid of [
      null,
      {},
      { ...normal, outcomes: null },
      { ...normal, outcomes: [] },
      { ...normal, outcomes: [{ damage: 10, probability: 0.9 }] },
      { ...normal, outcomes: [{ damage: NaN, probability: 1 }] },
      { ...normal, outcomes: [{ damage: 10, probability: -1 }] },
      {
        ...normal,
        outcomes: Array.from({ length: 4097 }, () => ({
          damage: 10,
          probability: 1 / 4097,
        })),
      },
      critical,
    ])
      expect(() => mixDamageDistribution(invalid, critical, 0, 1)).toThrow();
    expect(() => mixDamageDistribution(normal, normal, 1, 0)).toThrow();
  });

  it("conserves total probability across a grid of rates", () => {
    for (let hit = 0; hit <= 10; hit++) {
      for (let crit = 0; crit <= 10; crit++) {
        const { distribution } = mixDamageDistribution(
          normal,
          critical,
          hit / 10,
          crit / 10,
        );
        expect(
          distribution.outcomes.reduce((sum, o) => sum + o.probability, 0),
        ).toBeCloseTo(1, 14);
        expect(distribution.outcomes.every((o) => o.probability > 0)).toBe(
          true,
        );
      }
    }
  });
});

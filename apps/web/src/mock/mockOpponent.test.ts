import { describe, expect, it } from "vitest";
import { calculateStats } from "../../../../packages/battle-engine/src/stats";
import { createMockBattle, mockOpponentMemberId } from "./mockBattle";
import { MOCK_OPPONENT_PARTY, MOCK_RULESET, mockCatalog } from "./mockCatalog";
import {
  defaultMockSpread,
  MOCK_NATURES,
  MOCK_POINTS_TOTAL,
  mockNatureEffect,
  mockOpponentBuild,
  mockPointTotal,
  setMockPoint,
} from "./mockOpponent";

const battle = createMockBattle();
const species = MOCK_OPPONENT_PARTY[0];
const memberId = mockOpponentMemberId(0);

function statsOf(spread: ReturnType<typeof defaultMockSpread>) {
  const build = mockOpponentBuild(mockCatalog, battle, memberId, spread);
  const result = calculateStats(mockCatalog, MOCK_RULESET, build);
  if (result.status !== "success") throw new Error("stats unavailable");
  return result.stats;
}

describe("mock opponent spread", () => {
  it("starts every opponent within the point budget", () => {
    for (const row of MOCK_OPPONENT_PARTY) {
      const spread = defaultMockSpread(row);
      expect(mockPointTotal(spread.statPoints)).toBeLessThanOrEqual(
        MOCK_POINTS_TOTAL,
      );
      expect(spread.natureId).toBe(row.physical ? "adamant" : "modest");
    }
  });

  it("never exceeds 32 points per stat or 66 in total", () => {
    let spread = defaultMockSpread(species);
    const defence = spread.statPoints.def;
    spread = setMockPoint(spread, "def", 32);
    expect(spread.statPoints.def).toBe(defence);

    spread = setMockPoint(spread, "atk", 0);
    spread = setMockPoint(spread, "def", 32);
    expect(spread.statPoints.def).toBe(32);
    expect(mockPointTotal(spread.statPoints)).toBeLessThanOrEqual(
      MOCK_POINTS_TOTAL,
    );

    spread = setMockPoint(spread, "hp", -10);
    expect(spread.statPoints.hp).toBe(0);
  });

  it("applies the spread and nature to the calculation build", () => {
    const base = defaultMockSpread(species);
    const build = mockOpponentBuild(mockCatalog, battle, memberId, base);
    expect(build.statPoints).toEqual(base.statPoints);
    expect(build.natureId).toBe("adamant");

    const fullHp = statsOf(base).hp;
    const zeroHp = statsOf({
      ...base,
      statPoints: { ...base.statPoints, hp: 0 },
    }).hp;
    expect(fullHp - zeroHp).toBe(32);
  });

  it("reports nature effects and lists all 25 natures", () => {
    expect(mockNatureEffect("adamant")).toEqual({
      plus: "atk",
      minus: "spa",
    });
    expect(mockNatureEffect("modest")).toEqual({
      plus: "spa",
      minus: "atk",
    });
    expect(mockNatureEffect("hardy")).toBeNull();
    expect(MOCK_NATURES).toHaveLength(25);
    expect(new Set(MOCK_NATURES.map((nature) => nature.id)).size).toBe(25);
  });
});

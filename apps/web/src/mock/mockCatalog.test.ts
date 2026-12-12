import { expect, it } from "vitest";
import { calculateDamage } from "../../../../packages/battle-engine/src/damage";
import { calculateStats } from "../../../../packages/battle-engine/src/stats";
import {
  battleCalculations,
  opponentBaseline,
} from "../battleCalculationModel";
import { createMockBattle } from "./mockBattle";
import { MOCK_RULESET, mockCatalog } from "./mockCatalog";

it("mock catalog runs the real engine against the mock battle", () => {
  const battle = createMockBattle();
  expect(battle.versions).toEqual({
    rulesetId: "mock",
    dataVersion: "mock-synthetic-1",
    engineVersion: "m02-v2",
  });
  expect(mockCatalog.dataVersion).toBe(battle.versions.dataVersion);
  expect(battle.own).toHaveLength(6);
  expect(battle.opponent).toHaveLength(6);
  expect(battle.latest?.pokemon).toHaveLength(12);

  for (const slot of battle.own) {
    const build = slot?.startBuild;
    expect(build).not.toBeNull();
    if (!build) continue;
    expect(calculateStats(mockCatalog, MOCK_RULESET, build).status).toBe(
      "success",
    );
  }

  const firstOpponent = battle.opponent[0];
  expect(firstOpponent).toBeTruthy();
  if (!firstOpponent) return;
  const opponent = opponentBaseline(mockCatalog, battle, firstOpponent.id);
  expect(calculateStats(mockCatalog, MOCK_RULESET, opponent).status).toBe(
    "success",
  );

  const rows = battleCalculations(mockCatalog, battle, opponent, true);
  expect(rows.length).toBeGreaterThan(0);

  const first = rows.find((row) => row.side === "own" && !row.critical);
  expect(first).toBeDefined();
  if (!first) return;
  const result = calculateDamage(mockCatalog, battle.versions, first.context);
  expect(result.status).toBe("partial");
});

it("createMockBattle is deterministic", () => {
  expect(createMockBattle()).toEqual(createMockBattle());
});

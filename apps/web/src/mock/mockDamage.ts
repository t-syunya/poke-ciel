import type { DamageMaster } from "../../../../packages/battle-engine/src/damage";
import { calculateStats } from "../../../../packages/battle-engine/src/stats";
import type {
  Build,
  CalculationResult,
} from "../../../../packages/domain/src/index";

/** Max HP of a build under the mock ruleset, or null when not computable. */
export function mockMaxHp(
  master: DamageMaster,
  rulesetId: string,
  build: Build,
): number | null {
  const result = calculateStats(master, rulesetId, build);
  return result.status === "success" ? result.stats.hp : null;
}

/** Remaining HP for a rounded percent, never above the computed maximum. */
export function remainingHp(
  maxHp: number | null,
  percent: number,
): number | null {
  if (maxHp === null) return null;
  return Math.max(0, Math.min(maxHp, Math.round((maxHp * percent) / 100)));
}

export type DamageSummary =
  | { kind: "unsupported"; reason: string }
  | {
      kind: "range";
      min: number;
      max: number;
      minPct: number | null;
      maxPct: number | null;
      ko: string;
    };

function positiveOutcomes(result: CalculationResult) {
  if (result.status === "unsupported") return [];
  return result.distribution.outcomes.filter(
    (outcome) => outcome.probability > 0,
  );
}

export function summarizeDamage(
  result: CalculationResult | undefined,
  maxHp: number | null,
  remaining: number | null,
): DamageSummary | null {
  if (!result) return null;
  if (result.status === "unsupported") {
    return { kind: "unsupported", reason: result.reason };
  }
  const outcomes = positiveOutcomes(result);
  if (!outcomes.length) return null;
  const min = Math.min(...outcomes.map((outcome) => outcome.damage));
  const max = Math.max(...outcomes.map((outcome) => outcome.damage));
  const pct = (value: number) =>
    maxHp && maxHp > 0 ? Math.round((value / maxHp) * 100) : null;
  return {
    kind: "range",
    min,
    max,
    minPct: pct(min),
    maxPct: pct(max),
    ko: koLabel(min, max, remaining),
  };
}

/** Guaranteed / possible KO counts for a damage range and remaining HP. */
export function koLabel(
  min: number,
  max: number,
  remaining: number | null,
): string {
  if (remaining === null) return "—";
  if (remaining <= 0) return "瀕死";
  if (max <= 0) return "無効";
  const possible = Math.ceil(remaining / max);
  const guaranteed =
    min > 0 ? Math.ceil(remaining / min) : Number.POSITIVE_INFINITY;
  if (possible > 4) return `${possible}発〜`;
  if (guaranteed === possible) return `確定${possible}発`;
  if (guaranteed > 4) return `${possible}発〜`;
  return `${possible}〜${guaranteed}発`;
}

/** Average damage as a percent of max HP, used for the action ranking. */
export function expectedPercent(
  result: CalculationResult | undefined,
  maxHp: number | null,
): number | null {
  if (!result || result.status === "unsupported" || !maxHp) return null;
  const outcomes = positiveOutcomes(result);
  if (!outcomes.length) return null;
  const total = outcomes.reduce((sum, outcome) => sum + outcome.probability, 0);
  const average =
    outcomes.reduce(
      (sum, outcome) => sum + outcome.damage * outcome.probability,
      0,
    ) / total;
  return Math.round((average / maxHp) * 1000) / 10;
}

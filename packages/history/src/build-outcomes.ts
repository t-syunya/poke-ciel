import type { Battle } from "../../domain/src/battle.ts";
import type { UUID } from "../../domain/src/index.ts";
import { searchHistory } from "./search.ts";

export type BuildOutcomeSummary = {
  partyId: UUID;
  partyRevision: number;
  total: number;
  wins: number;
  losses: number;
  draws: number;
  unknown: number;
  decided: number;
  winRate: number | null;
};

export function summarizeBuildOutcomes(
  input: readonly Battle[],
): BuildOutcomeSummary[] {
  const summaries = new Map<string, BuildOutcomeSummary>();
  for (const battle of searchHistory(input)) {
    const partyId = battle.partyId.toLowerCase() as UUID;
    const key = `${partyId}:${battle.partyRevision}`;
    let summary = summaries.get(key);
    if (!summary) {
      summary = {
        partyId,
        partyRevision: battle.partyRevision,
        total: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        unknown: 0,
        decided: 0,
        winRate: null,
      };
      summaries.set(key, summary);
    }
    summary.total++;
    const outcome = battle.result?.outcome ?? "unknown";
    if (outcome === "win") summary.wins++;
    else if (outcome === "loss") summary.losses++;
    else if (outcome === "draw") summary.draws++;
    else summary.unknown++;
    summary.decided = summary.wins + summary.losses;
    summary.winRate = summary.decided ? summary.wins / summary.decided : null;
  }
  return [...summaries.values()].sort(
    (left, right) =>
      left.partyId.localeCompare(right.partyId) ||
      left.partyRevision - right.partyRevision,
  );
}

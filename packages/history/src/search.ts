import { type Battle, battleSchema } from "../../domain/src/battle.ts";

export type HistoryFilter = {
  from?: string;
  to?: string;
  outcome?: string;
  partyId?: string;
  opponent?: string;
  rulesetId?: string;
  tag?: string;
};

export function searchHistory(
  input: readonly Battle[],
  filter: HistoryFilter = {},
): Battle[] {
  const start = filter.from ? Date.parse(filter.from) : -Infinity;
  const end = filter.to ? Date.parse(filter.to) : Infinity;
  if (Number.isNaN(start) || Number.isNaN(end))
    throw new TypeError("Invalid date");
  if (start > end) throw new TypeError("Invalid range");
  return input
    .map(battleSchema.parse)
    .filter(
      (battle) =>
        battle.status === "finished" &&
        Date.parse(battle.startedAt) >= start &&
        Date.parse(battle.startedAt) <= end &&
        (!filter.outcome || battle.result?.outcome === filter.outcome) &&
        (!filter.partyId ||
          battle.partyId.toLowerCase() === filter.partyId.toLowerCase()) &&
        (!filter.rulesetId || battle.versions.rulesetId === filter.rulesetId) &&
        (!filter.tag || battle.result?.tags.includes(filter.tag)) &&
        (!filter.opponent ||
          battle.opponent.some(
            (member) => member?.speciesId === filter.opponent,
          )),
    )
    .sort(
      (left, right) =>
        Date.parse(right.startedAt) - Date.parse(left.startedAt) ||
        left.id.localeCompare(right.id),
    );
}

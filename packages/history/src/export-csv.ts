import type { Battle } from "../../domain/src/battle.ts";
import { type HistoryFilter, searchHistory } from "./search.ts";

export const HISTORY_CSV_COLUMNS = [
  "id",
  "startedAt",
  "finishedAt",
  "outcome",
  "partyId",
  "partyRevision",
  "rulesetId",
  "dataVersion",
  "engineVersion",
  "own",
  "opponent",
  "tags",
  "reason",
  "memo",
] as const;

const FORMULA_PREFIX = /^[=+\-@\t\r\n]/;
const CSV_SPECIAL_CHARACTER = /[",\r\n]/;

function escapeCell(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  if (!CSV_SPECIAL_CHARACTER.test(safe)) return safe;
  return `"${safe.replaceAll('"', '""')}"`;
}

function members(members: Battle["own"]): string {
  return members.map((member) => member?.speciesId ?? "").join("|");
}

function tags(values: readonly string[]): string {
  return values
    .map((tag) => tag.replaceAll("\\", "\\\\").replaceAll("|", "\\|"))
    .join("|");
}

function toRow(battle: Battle): string[] {
  const result = battle.result;
  if (!result) throw new TypeError("Invalid battle input");
  return [
    battle.id,
    battle.startedAt,
    result.finishedAt,
    result.outcome,
    battle.partyId,
    String(battle.partyRevision),
    battle.versions.rulesetId,
    battle.versions.dataVersion,
    battle.versions.engineVersion,
    members(battle.own),
    members(battle.opponent),
    tags(result.tags),
    result.reason,
    result.memo,
  ];
}

export function exportHistoryCsv(
  input: readonly Battle[],
  filter: HistoryFilter = {},
): string {
  const rows = [
    [...HISTORY_CSV_COLUMNS],
    ...searchHistory(input, filter).map(toRow),
  ];
  return rows.map((row) => row.map(escapeCell).join(",")).join("\r\n");
}

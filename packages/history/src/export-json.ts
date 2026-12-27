import type { Battle } from "../../domain/src/battle.ts";
import { searchHistory } from "./search.ts";

export type HistoryExport = {
  schemaVersion: 1;
  kind: "history-export";
  battles: Battle[];
};

const battleKeys = [
  "schemaVersion",
  "kind",
  "id",
  "revision",
  "startedAt",
  "status",
  "versions",
  "partyId",
  "partyRevision",
  "own",
  "opponent",
  "latest",
  "result",
] as const;
const memberKeys = [
  "id",
  "speciesId",
  "startBuild",
  "selection",
  "revealed",
] as const;
const buildKeys = [
  "schemaVersion",
  "revision",
  "id",
  "speciesId",
  "level",
  "stats",
  "natureId",
  "statPoints",
  "abilityId",
  "itemId",
  "moves",
] as const;
const versionKeys = ["rulesetId", "dataVersion", "engineVersion"] as const;
const statKeys = ["hp", "atk", "def", "spa", "spd", "spe"] as const;
const revealedKeys = [
  "schemaVersion",
  "revision",
  "pokemonId",
  "moves",
  "abilityId",
  "itemId",
] as const;
const selectionKeys = ["status", "order"] as const;
const resultKeys = ["outcome", "reason", "tags", "memo", "finishedAt"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pick(input: Record<string, unknown>, keys: readonly string[]) {
  const output: Record<string, unknown> = {};
  for (const key of keys)
    if (Object.hasOwn(input, key)) output[key] = input[key];
  return output;
}

function sanitizeBuild(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const output = pick(input, buildKeys);
  if (Object.hasOwn(input, "stats"))
    output.stats = isRecord(input.stats)
      ? pick(input.stats, statKeys)
      : input.stats;
  if (Object.hasOwn(input, "statPoints"))
    output.statPoints = isRecord(input.statPoints)
      ? pick(input.statPoints, statKeys)
      : input.statPoints;
  return output;
}

function sanitizeRevealed(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const output = pick(input, revealedKeys);
  if (Object.hasOwn(input, "itemId") && isRecord(input.itemId))
    output.itemId = pick(input.itemId, ["kind"]);
  return output;
}

function sanitizeMember(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const output = pick(input, memberKeys);
  if (Object.hasOwn(input, "startBuild"))
    output.startBuild = sanitizeBuild(input.startBuild);
  if (Object.hasOwn(input, "selection"))
    output.selection = isRecord(input.selection)
      ? pick(input.selection, selectionKeys)
      : input.selection;
  if (Object.hasOwn(input, "revealed"))
    output.revealed = sanitizeRevealed(input.revealed);
  return output;
}

function sanitizeSlots(input: unknown): unknown {
  return Array.isArray(input) ? input.map(sanitizeMember) : input;
}

function sanitizeBattle(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const output = pick(input, battleKeys);
  if (Object.hasOwn(input, "own")) output.own = sanitizeSlots(input.own);
  if (Object.hasOwn(input, "opponent"))
    output.opponent = sanitizeSlots(input.opponent);
  if (Object.hasOwn(input, "versions"))
    output.versions = isRecord(input.versions)
      ? pick(input.versions, versionKeys)
      : input.versions;
  if (Object.hasOwn(input, "result"))
    output.result =
      input.result === null
        ? null
        : isRecord(input.result)
          ? pick(input.result, resultKeys)
          : input.result;
  return output;
}

export function buildHistoryExport(input: readonly Battle[]): HistoryExport {
  const battles = input.map((battle) => sanitizeBattle(battle) as Battle);
  return {
    schemaVersion: 1,
    kind: "history-export",
    battles: searchHistory(battles),
  };
}

export function exportHistoryJson(input: readonly Battle[]): string {
  return JSON.stringify(buildHistoryExport(input));
}

import { type BattleMember, battleSchema } from "../../domain/src/battle.ts";
import { type UUID, uuidSchema } from "../../domain/src/index.ts";
import type { HistoryExport } from "./export-json.ts";
import { searchHistory } from "./search.ts";

export const HISTORY_JSON_MAX_BYTES = 1_048_576;

function rejectDuplicateKeys(text: string): void {
  const objects: (Set<string> | null)[] = [];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      const start = index;
      for (index++; text[index] !== '"'; index++)
        if (text[index] === "\\") index++;
      let next = index + 1;
      while (
        text[next] === " " ||
        text[next] === "\t" ||
        text[next] === "\n" ||
        text[next] === "\r"
      )
        next++;
      if (text[next] === ":") {
        const keys = objects.at(-1);
        if (keys) {
          const key = JSON.parse(text.slice(start, index + 1)) as string;
          if (keys.has(key)) throw new TypeError("Duplicate history JSON key");
          keys.add(key);
        }
      }
      index = next - 1;
    } else if (char === "{") objects.push(new Set());
    else if (char === "[") objects.push(null);
    else if (char === "}" || char === "]") objects.pop();
  }
}

function parseHistoryBattles(input: unknown): HistoryExport["battles"] {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Invalid history export");
  const root = input as Record<string, unknown>;
  if (
    Object.keys(root).length !== 3 ||
    !Object.hasOwn(root, "schemaVersion") ||
    !Object.hasOwn(root, "kind") ||
    !Object.hasOwn(root, "battles") ||
    root.schemaVersion !== 1 ||
    root.kind !== "history-export" ||
    !Array.isArray(root.battles)
  )
    throw new TypeError("Invalid history export");

  const battles: HistoryExport["battles"] = [];
  const ids = new Set<string>();
  for (const candidate of root.battles) {
    const battle = battleSchema.parse(candidate);
    if (battle.status !== "finished")
      throw new TypeError("Unfinished battle in history export");
    const id = battle.id.toLowerCase();
    if (ids.has(id)) throw new TypeError("Duplicate battle ID");
    ids.add(id);
    battles.push(battle);
  }
  return battles;
}

export function parseHistoryJson(text: string): HistoryExport {
  if (typeof text !== "string") throw new TypeError("Invalid history JSON");
  if (
    text.length > HISTORY_JSON_MAX_BYTES ||
    new TextEncoder().encode(text).byteLength > HISTORY_JSON_MAX_BYTES
  )
    throw new TypeError("History JSON too large");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw error;
    throw new TypeError("Invalid history JSON", { cause: error });
  }
  // JSON.parse keeps the last duplicate, so inspect the validated raw text.
  rejectDuplicateKeys(text);

  return {
    schemaVersion: 1,
    kind: "history-export",
    battles: searchHistory(parseHistoryBattles(parsed)),
  };
}

export function remapHistoryIds(
  input: HistoryExport,
  nextId: () => string = () => crypto.randomUUID(),
): HistoryExport {
  const battles = parseHistoryBattles(input);
  if (battles.length === 0)
    return { schemaVersion: 1, kind: "history-export", battles: [] };

  const oldIds = new Set<string>();
  for (const battle of battles) {
    oldIds.add(battle.id.toLowerCase());
    oldIds.add(battle.partyId.toLowerCase());
    for (const member of [...battle.own, ...battle.opponent]) {
      if (!member) continue;
      oldIds.add(member.id.toLowerCase());
      oldIds.add(member.revealed.pokemonId.toLowerCase());
      if (member.startBuild) oldIds.add(member.startBuild.id.toLowerCase());
    }
  }

  const usedIds = new Set(oldIds);
  const battleIds = new Map<string, UUID>();
  const partyIds = new Map<string, UUID>();
  const memberIds = new Map<string, UUID>();
  const buildIds = new Map<string, UUID>();
  const remap = (mappings: Map<string, UUID>, oldId: string): UUID => {
    const key = oldId.toLowerCase();
    const mapped = mappings.get(key);
    if (mapped !== undefined) return mapped;

    const generated = uuidSchema.parse(nextId());
    const generatedKey = generated.toLowerCase();
    if (usedIds.has(generatedKey)) throw new TypeError("Remapped ID collision");
    mappings.set(key, generated);
    usedIds.add(generatedKey);
    return generated;
  };
  const remapMember = (member: BattleMember | null): BattleMember | null => {
    if (!member) return null;
    const id = remap(memberIds, member.id);
    const pokemonId = memberIds.get(member.revealed.pokemonId.toLowerCase());
    if (!pokemonId || pokemonId.toLowerCase() !== id.toLowerCase())
      throw new TypeError("Unresolved member reference");
    const startBuild = member.startBuild
      ? { ...member.startBuild, id: remap(buildIds, member.startBuild.id) }
      : null;
    return {
      ...member,
      id,
      startBuild,
      revealed: { ...member.revealed, pokemonId },
    };
  };

  const remapped = battles.map((battle) => ({
    ...battle,
    id: remap(battleIds, battle.id),
    partyId: remap(partyIds, battle.partyId),
    own: battle.own.map(remapMember),
    opponent: battle.opponent.map(remapMember),
  }));

  return {
    schemaVersion: 1,
    kind: "history-export",
    battles: searchHistory(remapped),
  };
}

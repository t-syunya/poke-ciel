import { battleSchema } from "../../domain/src/battle.ts";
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

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    throw new TypeError("Invalid history export");
  const root = parsed as Record<string, unknown>;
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
  for (const input of root.battles) {
    const battle = battleSchema.parse(input);
    if (battle.status !== "finished")
      throw new TypeError("Unfinished battle in history export");
    const id = battle.id.toLowerCase();
    if (ids.has(id)) throw new TypeError("Duplicate battle ID");
    ids.add(id);
    battles.push(battle);
  }

  return {
    schemaVersion: 1,
    kind: "history-export",
    battles: searchHistory(battles),
  };
}

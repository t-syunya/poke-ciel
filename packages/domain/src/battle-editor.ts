import {
  type Battle,
  type BattleState,
  battleSchema,
  setLatestState,
} from "./battle.ts";

export const BATTLE_HISTORY_LIMIT = 100;
export type BattleEditor = {
  schemaVersion: 1;
  battle: Battle;
  undo: Battle[];
  redo: Battle[];
  virtual: BattleState | null;
};

// These fields describe what was captured when the battle began. They cannot
// be changed by edits, Undo, virtual comparisons, or a later party revision.
export function battleStartFingerprint(battle: Battle): string {
  const value = battleSchema.parse(battle);
  return JSON.stringify({
    id: value.id,
    startedAt: value.startedAt,
    versions: value.versions,
    partyId: value.partyId,
    partyRevision: value.partyRevision,
    own: value.own.map((slot) =>
      slot
        ? {
            id: slot.id,
            speciesId: slot.speciesId,
            startBuild: slot.startBuild,
          }
        : null,
    ),
  });
}

export function assertBattleTransition(before: Battle, after: Battle): void {
  if (battleStartFingerprint(before) !== battleStartFingerprint(after))
    throw new TypeError("Battle start copy is immutable");
  if (before.status === "finished") throw new TypeError("Battle finished");
}

export function createBattleEditor(input: unknown): BattleEditor {
  return {
    schemaVersion: 1,
    battle: battleSchema.parse(input),
    undo: [],
    redo: [],
    virtual: null,
  };
}

/** Local history is a strict, detached value, never an action/turn log. */
export function parseBattleEditor(input: unknown): BattleEditor {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Invalid battle editor");
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).sort().join(",") !==
      "battle,redo,schemaVersion,undo,virtual" ||
    value.schemaVersion !== 1
  )
    throw new TypeError("Invalid battle editor");
  const battle = battleSchema.parse(value.battle);
  const start = battleStartFingerprint(battle);
  const history = (raw: unknown) => {
    if (!Array.isArray(raw) || raw.length > BATTLE_HISTORY_LIMIT)
      throw new TypeError("Invalid battle history");
    return Array.from(raw, (item) => {
      const entry = battleSchema.parse(item);
      if (
        entry.status === "finished" ||
        battleStartFingerprint(entry) !== start
      )
        throw new TypeError("Invalid battle history");
      return entry;
    });
  };
  const undo = history(value.undo);
  const redo = history(value.redo);
  const virtual =
    value.virtual === null
      ? null
      : setLatestState(battle, value.virtual as BattleState).latest;
  if (battle.status === "finished" && (undo.length || redo.length || virtual))
    throw new TypeError("Finished battle retains local history");
  return { schemaVersion: 1, battle, undo, redo, virtual };
}

export function editBattle(input: unknown, next: unknown): BattleEditor {
  const editor = parseBattleEditor(input);
  const battle = battleSchema.parse(next);
  assertBattleTransition(editor.battle, battle);
  if (battle.revision !== editor.battle.revision)
    throw new TypeError("Local edit cannot acknowledge a revision");
  if (JSON.stringify(battle) === JSON.stringify(editor.battle)) return editor;
  if (battle.status === "finished") return createBattleEditor(battle);
  return {
    ...editor,
    battle,
    undo: [...editor.undo, editor.battle].slice(-BATTLE_HISTORY_LIMIT),
    redo: [],
    virtual: compatibleVirtual(battle, editor.virtual),
  };
}

/** Explicit server adoption is an actual edit. Keep the previous local facts
 * available to Undo; a terminal result still discards all transient state. */
export function adoptBattleEditor(input: unknown, next: unknown): BattleEditor {
  const editor = parseBattleEditor(input);
  const battle = battleSchema.parse(next);
  if (editor.battle.status === "finished" && battle.status === "finished") {
    if (
      battleStartFingerprint(editor.battle) !== battleStartFingerprint(battle)
    )
      throw new TypeError("Battle start copy is immutable");
    return createBattleEditor(battle);
  }
  assertBattleTransition(editor.battle, battle);
  const adopted = editBattle(editor, {
    ...battle,
    revision: editor.battle.revision,
  });
  adopted.battle.revision = battle.revision;
  return adopted;
}

export function moveBattleHistory(
  input: unknown,
  direction: "undo" | "redo",
): BattleEditor {
  const editor = parseBattleEditor(input);
  if (
    !["undo", "redo"].includes(direction) ||
    editor.battle.status === "finished"
  )
    throw new TypeError("History unavailable");
  const from = editor[direction];
  const previous = from.pop();
  if (!previous) return editor;
  const to = direction === "undo" ? "redo" : "undo";
  editor[to] = [...editor[to], editor.battle].slice(-BATTLE_HISTORY_LIMIT);
  // The server acknowledgement is not part of Undo/Redo.
  editor.battle = { ...previous, revision: editor.battle.revision };
  editor.virtual = compatibleVirtual(editor.battle, editor.virtual);
  return editor;
}

function compatibleVirtual(
  battle: Battle,
  state: BattleState | null,
): BattleState | null {
  if (state === null) return null;
  try {
    return setLatestState(battle, state).latest;
  } catch {
    // A replaced opponent no longer belongs to this comparison.
    return null;
  }
}

export function compareBattleState(
  input: unknown,
  state: BattleState | null,
): BattleEditor {
  const editor = parseBattleEditor(input);
  if (editor.battle.status === "finished")
    throw new TypeError("Battle finished");
  editor.virtual =
    state === null ? null : setLatestState(editor.battle, state).latest;
  return editor;
}

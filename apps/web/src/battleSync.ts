import { type Battle, battleSchema } from "../../../packages/domain/src/battle";
import {
  adoptBattleEditor,
  type BattleEditor,
  battleStartFingerprint,
} from "../../../packages/domain/src/battle-editor";
import type {
  ConflictComparison,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import type { BattleLocal } from "./battleLocal";

export function canRecoverBattleConflict(
  editor: BattleEditor,
  comparison: ConflictComparison,
): boolean {
  try {
    if (
      battleStartFingerprint(editor.battle) !==
      battleStartFingerprint(battleSchema.parse(comparison.local))
    )
      return false;
    if (!comparison.server) return [404, 410].includes(comparison.httpStatus);
    const server = battleSchema.parse(comparison.server.payload);
    return (
      server.id === editor.battle.id &&
      comparison.server.resourceId === server.id &&
      comparison.server.revision === server.revision &&
      typeof comparison.deleted === "boolean"
    );
  } catch {
    return false;
  }
}

/** Availability is explanatory only. Session tokens and durable CAS still
 * validate the reviewed operation when the user actually executes it. */
export function battleConflictActions(
  editor: BattleEditor,
  comparison: ConflictComparison,
) {
  const unavailable = (reason: string) => ({
    canAdopt: false,
    canRetry: false,
    reason,
  });
  if (!comparison.server)
    return unavailable(
      "サーバー版が存在しません。端末の編集を保持しています。404・410の比較後は別IDへ復旧できます。",
    );
  try {
    if (typeof comparison.deleted !== "boolean")
      throw new TypeError("Invalid server deletion state");
    const server = battleSchema.parse(comparison.server.payload);
    if (
      comparison.server.resourceId !== server.id ||
      comparison.server.revision !== server.revision
    )
      throw new TypeError("Invalid server identity or revision");
    const start = battleStartFingerprint(editor.battle);
    if (
      start !== battleStartFingerprint(server) ||
      start !== battleStartFingerprint(battleSchema.parse(comparison.local))
    )
      return unavailable(
        "開始時コピーが異なるため採用・再送できません。端末の編集を別IDへ復旧できます。端末とサーバーの内容を保持しています。",
      );
    if (editor.battle.status === "finished" && server.status !== "finished")
      return {
        canAdopt: false,
        canRetry: !comparison.deleted && comparison.operation === undefined,
        reason:
          "端末の対戦は終了済みです。未終了のサーバー版を採用して再開することはできません。編集競合では端末の終了結果を再送できます。",
      };
    adoptBattleEditor(editor, server);
    return {
      canAdopt: true,
      canRetry:
        !comparison.deleted &&
        comparison.operation === undefined &&
        server.status !== "finished",
      reason: comparison.deleted
        ? "サーバー版はゴミ箱にあります。採用すると競合した要求を取り下げ、同期をゴミ箱状態で停止します。サーバーの復元は行いません。対戦が終了していなければ「元に戻す」で端末の状態に戻せます。"
        : server.status === "finished"
          ? "サーバーの対戦は終了済みです。終了結果を採用できます。端末の編集の再送はできません。"
          : "",
    };
  } catch {
    return unavailable(
      "比較した対戦データを確認できません。端末の編集を保持しています。再比較してください。",
    );
  }
}

export type BattleSyncSession = Pick<
  SyncSession,
  | "owner"
  | "generation"
  | "listLocalBattles"
  | "createBattle"
  | "loadLocalBattle"
  | "saveBattleLocally"
  | "finishBattleTemporary"
>;

/** A mounted view or a list result may predate an edit committed by another
 * tab. Always read the durable intent again for each synchronization pass. */
export async function synchronizeSavedBattle(
  session: BattleSyncSession,
  local: Pick<BattleLocal, "load"> &
    Partial<Pick<BattleLocal, "markTemporaryFinished">>,
  id: string,
  active: () => boolean,
) {
  const owner = session.owner;
  const generation = session.generation;
  const current = () =>
    active() &&
    owner !== null &&
    session.owner === owner &&
    session.generation === generation;
  if (!current()) throw new Error("Session changed");
  const row = await local.load(id);
  if (!current()) throw new Error("Session changed");
  if (!row || row.id !== id || row.editor.battle.id !== id)
    throw new Error("Saved battle unavailable");
  if (row.recoveredAs) return "recovered" as const;
  const snapshot = JSON.stringify(row.editor.battle);
  let confirmedTemporaryFinished = false;
  const status = await synchronizeBattle(
    session,
    row.editor.battle,
    async () => {
      if (!current()) throw new Error("Session changed");
      const latest = await local.load(id);
      if (!current()) throw new Error("Session changed");
      if (
        !latest ||
        latest.recoveredAs ||
        latest.id !== id ||
        latest.editor.battle.id !== id ||
        JSON.stringify(latest.editor.battle) !== snapshot
      )
        throw new Error("Saved battle changed during synchronization");
    },
    row.temporaryFinished === true,
    () => {
      confirmedTemporaryFinished = true;
    },
  );
  if (
    status === "synced" &&
    row.editor.battle.status === "finished" &&
    !row.temporaryFinished &&
    confirmedTemporaryFinished
  ) {
    if (!current()) throw new Error("Session changed");
    await local.markTemporaryFinished?.(id);
  }
  return status;
}

/** Called after authentication even when no battle is open. The owner-scoped
 * editor is the durable intent; it survives closing before outbox enqueue or
 * before temporary finish. Never sends another owner's late IDB response. */
export async function recoverSavedBattles(
  session: BattleSyncSession,
  local: Pick<BattleLocal, "list" | "load"> &
    Partial<Pick<BattleLocal, "markTemporaryFinished">>,
  active: () => boolean,
) {
  const owner = session.owner;
  const generation = session.generation;
  const current = () =>
    active() &&
    owner !== null &&
    session.owner === owner &&
    session.generation === generation;
  if (!current()) throw new Error("Session changed");
  const rows = await local.list();
  let unsynced = false;
  for (const row of rows) {
    if (!current()) throw new Error("Session changed");
    if (row.recoveredAs) continue;
    try {
      if (
        (await synchronizeSavedBattle(session, local, row.id, current)) !==
        "synced"
      )
        unsynced = true;
    } catch {
      if (!current()) throw new Error("Session changed");
      unsynced = true;
    }
  }
  if (!current()) throw new Error("Session changed");
  return { unsynced };
}

/** The editor is the durable latest intent. Never replace an in-flight wire
 * request: after its acknowledgement the next pass sends the latest intent.
 * Revisions are server capabilities, independent of local Undo/Redo. */
export async function synchronizeBattle(
  session: BattleSyncSession,
  input: Battle,
  verifySaved?: () => Promise<void>,
  temporaryFinished = false,
  onTemporaryFinished?: () => void,
) {
  const battle = battleSchema.parse(input);
  const owner = session.owner;
  const generation = session.generation;
  const assertActive = () => {
    if (!owner || session.owner !== owner || session.generation !== generation)
      throw new Error("Session changed");
  };
  assertActive();
  const beforeWrite = async () => {
    await verifySaved?.();
    assertActive();
  };
  const rows = await session.listLocalBattles();
  assertActive();
  const row = rows.find((item) => item.resourceId === battle.id);
  if (!row) {
    if (battle.revision !== 0)
      throw new Error("Verified cloud baseline required");
    await beforeWrite();
    await session.createBattle(battle);
    assertActive();
    return "pending" as const;
  }
  if (row.status === "trashed" && battle.status === "finished") {
    const saved = battleSchema.parse(row.payload);
    if (
      JSON.stringify({ ...battle, revision: saved.revision }) ===
      JSON.stringify(saved)
    ) {
      await beforeWrite();
      return "synced" as const;
    }
  }
  if (row.status !== "synced") return row.status;
  const baseline = battleSchema.parse(row.payload);
  if (battleStartFingerprint(baseline) !== battleStartFingerprint(battle))
    throw new Error("Battle start mismatch");
  const next = { ...battle, revision: baseline.revision };
  if (JSON.stringify(next) === JSON.stringify(baseline)) {
    // A baseline lookup can overlap another tab's durable edit even when no
    // wire request is needed. Do not report that newer intent as synchronized.
    await beforeWrite();
    if (battle.status === "finished" && !temporaryFinished) {
      if (await session.finishBattleTemporary(battle.id))
        onTemporaryFinished?.();
    }
    assertActive();
    return "synced" as const;
  }
  // A remote finish is terminal. Never silently overwrite it with local facts.
  if (baseline.status === "finished") return "conflict" as const;
  const draft = await session.loadLocalBattle(battle.id);
  assertActive();
  if (JSON.stringify(draft.payload) !== JSON.stringify(baseline))
    throw new Error("Baseline changed");
  await beforeWrite();
  await session.saveBattleLocally(draft, next);
  assertActive();
  return "pending" as const;
}

import type { TemporaryBattles } from "../../database/src/temporary.mjs";
import type { LocalMetaRepository } from "./local";
import type { BattleMetaReference } from "./retention";

// Recovery is a separate operation: it never repeats an accepted M03 write.
// expected is only a CAS guard; the replacement dates come from live authority.
export function createBattleMetaReconciler(
  battles: TemporaryBattles,
  meta: LocalMetaRepository,
  enabled: boolean,
) {
  return async (
    ownerId: string,
    battleId: string,
    revision: number,
    expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
  ) => {
    if (!enabled) throw new Error("local meta disabled");
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new TypeError("invalid battle revision");
    const row = await battles.read(ownerId, battleId);
    if (row === null || row.revision !== revision) return null;
    const references = await meta.reconcileBattleReferences(
      battleId,
      expected,
      { lastManualEditAt: row.lastAcceptedEditAt, finishedAt: row.finishedAt },
      battles.now(),
    );
    const current = await battles.read(ownerId, battleId);
    if (
      current === null ||
      current.revision !== revision ||
      current.lastAcceptedEditAt !== row.lastAcceptedEditAt ||
      current.finishedAt !== row.finishedAt
    )
      return null;
    return references;
  };
}

// Offline lifecycle composition. A committed battle write is reported even
// when reference propagation cannot be confirmed; callers must not retry that
// write as though it were rolled back. Readers always recheck live authority.
export function createBattleMetaMutator(
  battles: TemporaryBattles,
  meta: LocalMetaRepository,
  enabled: boolean,
) {
  return async (
    ownerId: string,
    battleId: string,
    revision: number,
    event: "edit" | "finish",
    payload: unknown = {},
  ) => {
    if (!enabled) throw new Error("local meta disabled");
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision >= Number.MAX_SAFE_INTEGER
    )
      throw new TypeError("invalid battle revision");
    if (event !== "edit" && event !== "finish")
      throw new TypeError("invalid battle event");
    const before = await battles.read(ownerId, battleId);
    if (before === null || before.revision !== revision) return null;
    const battle =
      event === "edit"
        ? await battles.edit(ownerId, battleId, revision, payload)
        : await battles.finish(ownerId, battleId, revision);
    if (battle === null) return null;
    const unconfirmed = { battle, references: null };
    try {
      const after = await battles.read(ownerId, battleId);
      if (after === null || after.revision !== battle.revision)
        return unconfirmed;
      // Use the persisted server time, never a client date or a later clock.
      const acceptedAt =
        event === "edit" ? after.lastAcceptedEditAt : after.finishedAt;
      if (acceptedAt === null) return unconfirmed;
      const references = await meta.acceptBattleEvent(
        battleId,
        {
          lastManualEditAt: before.lastAcceptedEditAt,
          finishedAt: before.finishedAt,
        },
        event,
        acceptedAt,
      );
      const current = await battles.read(ownerId, battleId);
      if (
        current === null ||
        current.revision !== after.revision ||
        current.lastAcceptedEditAt !== after.lastAcceptedEditAt ||
        current.finishedAt !== after.finishedAt
      )
        return unconfirmed;
      return { battle, references };
    } catch {
      // The stores do not share a transaction. Preserve the accepted revision
      // in the result even if the reference store fails after the battle CAS.
      return unconfirmed;
    }
  };
}

// Only server-owned lifecycle metadata may enter a newly retained reference.
// This is an offline composition, not a transaction across the two stores.
export function createBattleMetaRetainer(
  battles: TemporaryBattles,
  meta: LocalMetaRepository,
  enabled: boolean,
) {
  return async (
    ownerId: string,
    battleId: string,
    revision: number,
    objectId: string,
    species: string,
  ) => {
    if (!enabled) return null;
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new TypeError("invalid battle revision");
    const row = await battles.read(ownerId, battleId);
    if (row === null || row.revision !== revision) return null;
    const reference = await meta.retainSpecies(
      {
        battleId,
        objectId,
        lastManualEditAt: row.lastAcceptedEditAt,
        finishedAt: row.finishedAt,
      },
      species,
      battles.now(),
    );
    // A concurrent edit may leave an obsolete reference for cleanup, but must
    // never return it as usable authority. Reads independently recheck M03.
    const current = await battles.read(ownerId, battleId);
    if (
      current === null ||
      current.revision !== revision ||
      current.lastAcceptedEditAt !== reference.lastManualEditAt ||
      current.finishedAt !== reference.finishedAt
    )
      return null;
    return reference;
  };
}

// Offline composition only. The owner comes from the trusted host session.
// Backup dates and the meta repository alone are never battle authority.
export function createBattleMetaReader(
  battles: TemporaryBattles,
  meta: LocalMetaRepository,
  enabled: boolean,
) {
  return async (
    ownerId: string,
    revision: number,
    ref: BattleMetaReference,
  ) => {
    if (!enabled) return null;
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new TypeError("invalid battle revision");
    const matches = (row: Awaited<ReturnType<TemporaryBattles["read"]>>) =>
      row !== null &&
      row.revision === revision &&
      row.lastAcceptedEditAt === ref.lastManualEditAt &&
      row.finishedAt === ref.finishedAt;
    // Use live reads so TemporaryBattles also checks elapsed async read time.
    if (!matches(await battles.read(ownerId, ref.battleId))) return null;
    const bytes = await meta.restore(ref, battles.now());
    if (bytes === null) return null;
    // An edit, finish, expiry or retirement while the object was being read
    // invalidates the result. No timestamps or payloads are rewritten here.
    if (!matches(await battles.read(ownerId, ref.battleId))) return null;
    return bytes;
  };
}

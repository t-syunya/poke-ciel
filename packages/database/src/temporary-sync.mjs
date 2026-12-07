import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  assertTemporaryEnvelopeLive,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../domain/src/index.ts";
import { TEMPORARY_BYTES } from "../../domain/src/temporary-limits.ts";
import { ABANDONED_MS, TEMPORARY_MS } from "../../storage/src/retention.mjs";
import { canonical, ResourceError } from "./resources.mjs";
import {
  finishTemporarySet,
  finishTemporaryValues,
  TemporaryBattles,
} from "./temporary.mjs";

// Idempotent create/edit/finish/import path. Existing manual endpoints keep their
// contract. No request payload is retained in the idempotency table.
export async function syncTemporary(
  db,
  ownerId,
  battleId,
  input,
  now = Date.now,
  assertCreationAllowed = async () => {},
) {
  uuidSchema.parse(battleId);
  if (
    !input ||
    input.schemaVersion !== 1 ||
    !["create", "edit", "finish", "import"].includes(input.operation) ||
    Object.keys(input).sort().join(",") !==
      (["create", "edit"].includes(input.operation)
        ? "baseRevision,mutationId,operation,payload,schemaVersion"
        : input.operation === "import"
          ? "baseRevision,envelope,mutationId,operation,schemaVersion"
          : "baseRevision,mutationId,operation,schemaVersion") ||
    !Number.isSafeInteger(input.baseRevision) ||
    input.baseRevision < 0 ||
    input.baseRevision >= Number.MAX_SAFE_INTEGER ||
    (input.operation === "create" && input.baseRevision !== 0)
  )
    throw new TypeError("invalid temporary mutation");
  uuidSchema.parse(input.mutationId);
  // Capture caller-owned values before the first await. A changing input must
  // never change the request represented by an already selected mutation ID.
  input = structuredClone(input);
  const imported =
    input.operation === "import"
      ? temporaryEnvelopeSchema.parse(input.envelope)
      : null;
  if (
    imported &&
    (imported.ownerId !== ownerId ||
      imported.battleId !== battleId ||
      imported.revision !== input.baseRevision ||
      imported.deletedAt !== null)
  )
    throw new TypeError("invalid temporary import identity");
  let highWater = 0;
  const clock = () => {
    const sampled = now();
    if (!Number.isSafeInteger(sampled) || sampled < 0)
      throw new TypeError("invalid temporary sync clock");
    highWater = Math.max(highWater, sampled);
    return highWater;
  };
  const store = new TemporaryBattles(db, clock);
  const conflict = () => {
    throw new ResourceError(409, "temporary_conflict");
  };
  const current = await store.readEnvelope(ownerId, battleId);
  if (!current && input.operation !== "create") conflict();
  const request = canonical(input);
  if (Buffer.byteLength(request) > TEMPORARY_BYTES)
    throw new TypeError("invalid temporary mutation size");
  const hash = createHash("sha256").update(request).digest("hex");
  const statement = (sql, ...args) => db.prepare(sql).bind(...args);
  const replay = (record, live) => {
    const completedAt = clock();
    try {
      assertTemporaryEnvelopeLive(live, ownerId, completedAt);
    } catch {
      conflict();
    }
    if (
      !record ||
      record.battle_id !== battleId ||
      record.request_hash !== hash ||
      record.base_revision !== input.baseRevision
    )
      conflict();
    if (
      !Number.isSafeInteger(record.accepted_at) ||
      record.accepted_at < 0 ||
      record.accepted_at > completedAt ||
      (!imported &&
        live.finishedAt === null &&
        record.accepted_at > live.lastAcceptedEditAt)
    )
      throw new Error("invalid temporary mutation record");
    // Retirement can move both authority timestamps before an edit accepted
    // during the cross-database handoff. Its atomic replay record still wins.
    return {
      id: battleId,
      revision: input.operation === "create" ? 0 : input.baseRevision + 1,
    };
  };
  const readRecord = () =>
    statement(
      "SELECT battle_id,request_hash,base_revision,accepted_at FROM temporary_mutations WHERE owner_id=? AND mutation_id=?",
      ownerId,
      input.mutationId,
    ).first();
  const previous = await readRecord();
  if (previous !== null) {
    // The battle may expire or be tombstoned while the record read waits.
    const live = await store.readEnvelope(ownerId, battleId);
    if (
      !live ||
      (input.operation !== "create" && live.revision <= input.baseRevision)
    )
      conflict();
    return replay(previous, live);
  }
  const acceptedAt = store.writeTime();
  if (input.operation === "create") {
    await assertCreationAllowed();
    if (current) conflict();
    const payload = canonical(
      assertTemporaryEnvelopeLive(
        {
          schemaVersion: 1,
          battleId,
          ownerId,
          revision: 0,
          lastAcceptedEditAt: acceptedAt,
          finishedAt: null,
          deletedAt: null,
          payload: input.payload,
        },
        ownerId,
        acceptedAt,
      ).payload,
    );
    // The record follows the row for its foreign key. changes() binds it to
    // this insert, never an existing row or tombstone. Failure rolls back both.
    const results = await db.batch([
      statement(
        `INSERT INTO temporary_battles(id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at,payload)
        SELECT ?,?,0,?,NULL,NULL,?
        WHERE NOT EXISTS(SELECT 1 FROM temporary_mutations WHERE owner_id=? AND mutation_id=?)
        ON CONFLICT(id) DO NOTHING`,
        battleId,
        ownerId,
        acceptedAt,
        payload,
        ownerId,
        input.mutationId,
      ),
      statement(
        `INSERT INTO temporary_mutations(owner_id,mutation_id,battle_id,request_hash,base_revision,accepted_at)
        SELECT ?,?,?,?,0,? WHERE changes()=1`,
        ownerId,
        input.mutationId,
        battleId,
        hash,
        acceptedAt,
      ),
    ]);
    if (
      !Array.isArray(results) ||
      results.length !== 2 ||
      results.some((result) => result?.success !== true)
    )
      throw new Error("temporary mutation batch failed");
    const saved = await readRecord();
    const live = await store.readEnvelope(ownerId, battleId);
    if (!live) conflict();
    return replay(saved, live);
  }
  if (!current) conflict();
  try {
    assertTemporaryEnvelopeLive(current, ownerId, acceptedAt);
  } catch {
    conflict();
  }
  if (
    current.revision !== input.baseRevision ||
    (!imported && current.finishedAt !== null) ||
    (imported &&
      (imported.lastAcceptedEditAt !== current.lastAcceptedEditAt ||
        imported.finishedAt !== current.finishedAt))
  )
    conflict();
  let payload;
  if (imported) {
    payload = canonical(
      assertTemporaryEnvelopeLive(imported, ownerId, acceptedAt).payload,
    );
  } else if (input.operation === "edit") {
    payload = canonical(
      assertTemporaryEnvelopeLive(
        { ...current, lastAcceptedEditAt: acceptedAt, payload: input.payload },
        ownerId,
        acceptedAt,
      ).payload,
    );
  }
  // Insert the replay record only if the authoritative CAS can succeed. D1
  // executes both statements atomically. An UPDATE error rolls back its record;
  // identical concurrent requests share one insert and advance revision once.
  const results = await db.batch([
    statement(
      `INSERT INTO temporary_mutations(owner_id,mutation_id,battle_id,request_hash,base_revision,accepted_at)
      SELECT ?,?,?,?,?,? FROM temporary_battles
      WHERE id=? AND owner_id=? AND revision=? AND deleted_at IS NULL
      AND ${imported ? "last_accepted_edit_at=? AND finished_at IS ? AND COALESCE(finished_at,last_accepted_edit_at+?)+?>?" : "finished_at IS NULL AND last_accepted_edit_at<=? AND last_accepted_edit_at>?"}
      ON CONFLICT(owner_id,mutation_id) DO NOTHING`,
      ownerId,
      input.mutationId,
      battleId,
      hash,
      input.baseRevision,
      acceptedAt,
      battleId,
      ownerId,
      input.baseRevision,
      ...(imported
        ? [
            imported.lastAcceptedEditAt,
            imported.finishedAt,
            ABANDONED_MS,
            TEMPORARY_MS,
            acceptedAt,
          ]
        : [acceptedAt, acceptedAt - ABANDONED_MS]),
    ),
    statement(
      `UPDATE temporary_battles SET ${
        imported
          ? "payload=?"
          : input.operation === "edit"
            ? "payload=?,last_accepted_edit_at=?"
            : finishTemporarySet
      },revision=revision+1
      WHERE id=? AND owner_id=? AND revision=? AND deleted_at IS NULL
      ${imported ? "" : "AND finished_at IS NULL"}
      AND EXISTS(SELECT 1 FROM temporary_mutations WHERE owner_id=? AND mutation_id=?
      AND battle_id=? AND request_hash=? AND base_revision=? AND accepted_at=?)`,
      ...(imported
        ? [payload]
        : input.operation === "edit"
          ? [payload, acceptedAt]
          : finishTemporaryValues(acceptedAt)),
      battleId,
      ownerId,
      input.baseRevision,
      ownerId,
      input.mutationId,
      battleId,
      hash,
      input.baseRevision,
      acceptedAt,
    ),
  ]);
  if (
    !Array.isArray(results) ||
    results.length !== 2 ||
    results.some((result) => result?.success !== true)
  )
    throw new Error("temporary mutation batch failed");
  // Never infer successful persistence from a malformed batch result. Verify
  // both the persisted record and live authority before acknowledging.
  const saved = await readRecord();
  const live = await store.readEnvelope(ownerId, battleId);
  if (!live || live.revision <= input.baseRevision) conflict();
  return replay(saved, live);
}

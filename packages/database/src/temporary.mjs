import { Buffer } from "node:buffer";
import {
  assertTemporaryEnvelopeLive,
  temporaryEnvelopeSchema,
} from "../../domain/src/index.ts";
import { TEMPORARY_BYTES } from "../../domain/src/temporary-limits.ts";
import {
  ABANDONED_MS,
  TEMPORARY_MS,
  temporaryLifetime,
} from "../../storage/src/retention.mjs";

// Clamp nested expiry in the finish CAS, including concurrent manual edits.
export const finishTemporarySet = `finished_at=?,payload=json_remove(CASE
  WHEN julianday(json_extract(payload,'$.expiresAt'))>julianday(?)
  THEN json_set(payload,'$.expiresAt',?) ELSE payload END,'$.savedInference')`;

export function finishTemporaryValues(now) {
  const deadline = new Date(now + TEMPORARY_MS).toISOString();
  return [now, deadline, deadline];
}

function identity(ownerId, id) {
  if (
    typeof ownerId !== "string" ||
    !ownerId.length ||
    typeof id !== "string" ||
    !id.length
  )
    throw new TypeError("invalid temporary identity");
}

function payloadJson(payload) {
  const json = JSON.stringify(payload);
  if (typeof json !== "string" || Buffer.byteLength(json) > TEMPORARY_BYTES)
    throw new TypeError("invalid temporary payload");
  return json;
}

function writeResult(row, id, revision) {
  if (row === null) return null;
  if (
    typeof row !== "object" ||
    Array.isArray(row) ||
    row.id !== id ||
    row.revision !== revision
  )
    throw new Error("invalid temporary write result");
  return { id, revision };
}

function metadata(row) {
  return {
    id: row.id,
    ownerId: row.owner_id,
    revision: row.revision,
    lastAcceptedEditAt: row.last_accepted_edit_at,
    finishedAt: row.finished_at,
    deletedAt: row.deleted_at,
  };
}

// LOCAL prototype only: an independent binding, never the resources/auth DB.
// No backup/export API: all observations, inference and environment references
// stay in this store. Media-history erasure must be resolved before deployment.
export class TemporaryBattles {
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
  }

  writeTime() {
    const now = this.now();
    // Reserve the same safe-integer lifetime range as the empty-store DDL.
    temporaryLifetime({ lastAcceptedEditAt: now, finishedAt: null }, now);
    return now;
  }

  async create(ownerId, id, payload) {
    identity(ownerId, id);
    const json = payloadJson(payload);
    const now = this.writeTime();
    // Conflict includes tombstones and other owners: never replace either.
    const row = await this.db
      .prepare(
        "INSERT INTO temporary_battles(id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at,payload) VALUES (?,?,0,?,NULL,NULL,?) ON CONFLICT(id) DO NOTHING RETURNING id,revision",
      )
      .bind(id, ownerId, now, json)
      .first();
    return writeResult(row, id, 0);
  }

  async edit(ownerId, id, revision, payload) {
    return this.#change(ownerId, id, revision, payloadJson(payload), false);
  }

  async finish(ownerId, id, revision) {
    return this.#change(ownerId, id, revision, null, true);
  }

  // Product writes validate the domain payload against server-owned metadata.
  // Capture/encode it before the final clock sample so getters cannot change
  // either the accepted payload or its deadline while SQL is being prepared.
  async writeEnvelope(ownerId, battleId, payload, revision = null) {
    const json = payloadJson(payload);
    let highWater = 0;
    const clock = () => {
      highWater = Math.max(highWater, this.writeTime());
      assertTemporaryEnvelopeLive(
        {
          schemaVersion: 1,
          battleId,
          ownerId,
          revision: revision === null ? 0 : revision,
          lastAcceptedEditAt: highWater,
          finishedAt: null,
          deletedAt: null,
          payload: JSON.parse(json),
        },
        ownerId,
        highWater,
      );
      return highWater;
    };
    clock();
    const store = new TemporaryBattles(this.db, clock);
    return revision === null
      ? store.create(ownerId, battleId, JSON.parse(json))
      : store.edit(ownerId, battleId, revision, JSON.parse(json));
  }

  // Product import accepts only the versioned contract. Recheck nested expiry
  // at every write-clock sample, including time spent encoding the payload.
  async restoreEnvelope(ownerId, input) {
    const envelope = temporaryEnvelopeSchema.parse(input);
    let highWater = 0;
    const clock = () => {
      const sampled = this.writeTime();
      highWater = Math.max(highWater, sampled);
      assertTemporaryEnvelopeLive(envelope, ownerId, highWater);
      return highWater;
    };
    clock();
    return new TemporaryBattles(this.db, clock).restore(ownerId, {
      ...envelope,
      id: envelope.battleId,
    });
  }

  // Import is not a manual edit: it must never renew lifecycle timestamps.
  // Require live authoritative metadata in the same statement as the write;
  // a preflight read alone would race edits, cleanup or another import.
  async restore(ownerId, snapshot) {
    // Capture metadata before evaluating payload code; toJSON/getters must not
    // change the identity, CAS version or lifecycle we already validated.
    const source = snapshot;
    snapshot = {
      id: source?.id,
      ownerId: source?.ownerId,
      revision: source?.revision,
      lastAcceptedEditAt: source?.lastAcceptedEditAt,
      finishedAt: source?.finishedAt,
      deletedAt: source?.deletedAt,
    };
    identity(ownerId, snapshot.id);
    if (
      snapshot.ownerId !== ownerId ||
      snapshot.deletedAt !== null ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 0 ||
      snapshot.revision >= Number.MAX_SAFE_INTEGER
    )
      throw new TypeError("invalid temporary restore metadata");
    let now = this.writeTime();
    const lifetime = temporaryLifetime(snapshot, now);
    if (
      lifetime.expired ||
      snapshot.lastAcceptedEditAt > now ||
      (snapshot.finishedAt !== null && snapshot.finishedAt > now)
    )
      return null;
    // Refused snapshots must not evaluate payload getters/toJSON. Encoding can
    // also take us across the deadline: sample again before dispatching SQL,
    // without allowing a backwards clock to renew the snapshot's lifetime.
    const json = payloadJson(source.payload);
    now = Math.max(now, this.writeTime());
    if (temporaryLifetime(snapshot, now).expired) return null;
    const row = await this.db
      .prepare(
        "UPDATE temporary_battles SET payload=?,revision=revision+1 WHERE id=? AND owner_id=? AND revision=? AND last_accepted_edit_at=? AND finished_at IS ? AND deleted_at IS NULL AND COALESCE(finished_at,last_accepted_edit_at+?)+?>? AND (json_type(payload,'$.expiresAt') IS NULL OR julianday(json_extract(payload,'$.expiresAt'))>julianday(?)) RETURNING id,revision",
      )
      .bind(
        json,
        snapshot.id,
        ownerId,
        snapshot.revision,
        snapshot.lastAcceptedEditAt,
        snapshot.finishedAt,
        ABANDONED_MS,
        TEMPORARY_MS,
        now,
        new Date(now).toISOString(),
      )
      .first();
    return writeResult(row, snapshot.id, snapshot.revision + 1);
  }

  async #change(ownerId, id, revision, json, finish) {
    identity(ownerId, id);
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision >= Number.MAX_SAFE_INTEGER
    )
      throw new TypeError("invalid temporary revision");
    const now = this.writeTime();
    // One atomic CAS enforces owner, version, lifecycle and monotonic server
    // time. At the abandonment boundary even a delayed manual edit is refused.
    // Retries with the accepted revision cannot extend retention a second time.
    const set = finish
      ? finishTemporarySet
      : "last_accepted_edit_at=?,payload=?";
    const values = finish ? finishTemporaryValues(now) : [now, json];
    const row = await this.db
      .prepare(
        `UPDATE temporary_battles SET ${set},revision=revision+1 WHERE id=? AND owner_id=? AND revision=? AND deleted_at IS NULL AND finished_at IS NULL AND last_accepted_edit_at<=? AND last_accepted_edit_at>? AND (json_type(payload,'$.expiresAt') IS NULL OR julianday(json_extract(payload,'$.expiresAt'))>julianday(?)) RETURNING id,revision`,
      )
      .bind(
        ...values,
        id,
        ownerId,
        revision,
        now,
        now - ABANDONED_MS,
        new Date(now).toISOString(),
      )
      .first();
    return writeResult(row, id, revision + 1);
  }

  async read(ownerId, id, now) {
    const useClock = now === undefined;
    if (useClock) now = this.now();
    identity(ownerId, id);
    if (!Number.isSafeInteger(now) || now < 0)
      throw new TypeError("invalid temporary read time");
    const row = await this.db
      .prepare("SELECT * FROM temporary_battles WHERE id=? AND owner_id=?")
      .bind(id, ownerId)
      .first();
    // Explicit timestamps are deterministic snapshots for local verification.
    // Live reads must not expose a payload which expired while D1 was pending.
    if (useClock) {
      const completedAt = this.now();
      if (!Number.isSafeInteger(completedAt) || completedAt < 0)
        throw new TypeError("invalid temporary read time");
      now = Math.max(now, completedAt);
    }
    if (row === null) return null;
    // Verify the adapter result before exposing any payload. The SQL predicate
    // alone cannot protect callers from a mismatched or malformed response.
    if (
      typeof row !== "object" ||
      Array.isArray(row) ||
      row.id !== id ||
      row.owner_id !== ownerId ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0 ||
      (row.deleted_at !== null &&
        (!Number.isSafeInteger(row.deleted_at) || row.deleted_at < 0))
    )
      throw new Error("invalid temporary read result");
    if (row.deleted_at !== null) return null;
    const record = metadata(row);
    const lifetime = temporaryLifetime(record, now);
    if (
      record.lastAcceptedEditAt > now ||
      (record.finishedAt !== null && record.finishedAt > now)
    )
      throw new Error("invalid temporary read lifecycle");
    if (lifetime.expired) return null;
    // Enforce the write contract on restored/corrupt adapter data too, before
    // parsing or exposing it. The limit is UTF-8 bytes, not JS code units.
    if (
      typeof row.payload !== "string" ||
      Buffer.byteLength(row.payload) > TEMPORARY_BYTES
    )
      throw new Error("invalid temporary read payload");
    return {
      ...lifetime,
      ...record,
      effectiveFinishedAt: lifetime.finishedAt,
      payload: JSON.parse(row.payload),
    };
  }

  // Owner-scoped terminal authority for explicit create-conflict withdrawal.
  async readRetirement(ownerId, battleId) {
    identity(ownerId, battleId);
    const started = this.writeTime();
    // Never select payloads: expired information must not enter a response or
    // a comparison merely to prove that an existing identifier is retired.
    const row = await this.db
      .prepare(
        "SELECT id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at FROM temporary_battles WHERE id=? AND owner_id=?",
      )
      .bind(battleId, ownerId)
      .first();
    const now = Math.max(started, this.writeTime());
    if (row === null) return null;
    if (
      row.id !== battleId ||
      row.owner_id !== ownerId ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0 ||
      (row.deleted_at !== null &&
        (!Number.isSafeInteger(row.deleted_at) ||
          row.deleted_at < 0 ||
          row.deleted_at > now))
    )
      throw new Error("invalid temporary retirement metadata");
    const record = metadata(row);
    const lifetime = temporaryLifetime(record, now);
    if (
      record.lastAcceptedEditAt > now ||
      (record.finishedAt !== null && record.finishedAt > now)
    )
      throw new Error("invalid temporary retirement lifecycle");
    if (row.deleted_at === null && !lifetime.expired) return null;
    return {
      schemaVersion: 1,
      battleId,
      ownerId,
      revision: row.revision,
      reason: row.deleted_at === null ? "expired" : "deleted",
    };
  }

  // Legacy payloads without a supported domain shape remain untouched in
  // storage, but cannot enter the product response.
  async readEnvelope(ownerId, battleId) {
    let highWater = 0;
    const clock = () => {
      const now = this.now();
      if (!Number.isSafeInteger(now) || now < 0)
        throw new Error("invalid temporary envelope clock");
      highWater = Math.max(highWater, now);
      return highWater;
    };
    const row = await new TemporaryBattles(this.db, clock).read(
      ownerId,
      battleId,
    );
    if (row === null) return null;
    let envelope;
    try {
      envelope = temporaryEnvelopeSchema.parse({
        schemaVersion: 1,
        battleId: row.id,
        ownerId: row.ownerId,
        revision: row.revision,
        lastAcceptedEditAt: row.lastAcceptedEditAt,
        finishedAt: row.finishedAt,
        deletedAt: row.deletedAt,
        payload: row.payload,
      });
    } catch {
      throw new Error("invalid stored temporary envelope");
    }
    const now = clock();
    // Include nested observation/result deadlines and time spent parsing. A
    // backwards clock must not expose future metadata or extend a lifetime.
    try {
      return assertTemporaryEnvelopeLive(envelope, ownerId, now);
    } catch {
      return null;
    }
  }

  async *listMetadata({ expiredAt, limit = 100 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new TypeError("invalid temporary metadata limit");
    if (
      expiredAt !== undefined &&
      (!Number.isSafeInteger(expiredAt) || expiredAt < 0)
    )
      throw new TypeError("invalid retention timestamp");
    let cursor = "";
    while (true) {
      const page = await this.db
        .prepare(
          expiredAt === undefined
            ? `SELECT id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at FROM temporary_battles WHERE deleted_at IS NULL AND id>? ORDER BY id LIMIT ${limit}`
            : `SELECT id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at FROM temporary_battles WHERE deleted_at IS NULL AND id>? AND COALESCE(finished_at,last_accepted_edit_at+${ABANDONED_MS})<=? ORDER BY id LIMIT ${limit}`,
        )
        .bind(
          ...(expiredAt === undefined
            ? [cursor]
            : [cursor, expiredAt - TEMPORARY_MS]),
        )
        .all();
      if (
        page?.success !== true ||
        !Array.isArray(page?.results) ||
        page.results.length > limit
      )
        throw new Error("temporary metadata scan failed");
      const { results } = page;
      // Validate the entire page before exposing records to cleanup. A failed
      // or non-advancing adapter response must never mean successful completion
      // or an infinite loop which repeatedly deletes the same page.
      let previous = cursor;
      for (const row of results) {
        if (
          typeof row?.id !== "string" ||
          Buffer.compare(Buffer.from(row.id), Buffer.from(previous)) <= 0
        )
          throw new Error("invalid temporary metadata page");
        previous = row.id;
      }
      for (const row of results) {
        if (
          typeof row.owner_id !== "string" ||
          !row.owner_id.length ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 0 ||
          row.deleted_at !== null
        )
          throw new Error("invalid temporary metadata record");
        try {
          temporaryLifetime(metadata(row), 0);
        } catch {
          throw new Error("invalid temporary metadata lifecycle");
        }
      }
      if (!results.length) return;
      for (const row of results) yield metadata(row);
      // Tombstones durably exclude completed work on the next invocation. The
      // expiry predicate prevents live rows from blocking the remaining work.
      if (expiredAt !== undefined) return;
      cursor = results.at(-1).id;
    }
  }

  async expire(record, _lifetime, now) {
    // Recompute, do not trust the caller's claimed deadline. The SQL guards
    // against edits/finish between metadata scan and removal. No payload can
    // survive in a tombstone, including references to environment snapshots.
    const lifetime = temporaryLifetime(record, now);
    if (!lifetime.expired) return false;
    const result = await this.db
      .prepare(
        "UPDATE temporary_battles SET payload=NULL,deleted_at=?,finished_at=? WHERE id=? AND owner_id=? AND revision=? AND last_accepted_edit_at=? AND finished_at IS ? AND deleted_at IS NULL RETURNING id",
      )
      .bind(
        now,
        lifetime.finishedAt,
        record.id,
        record.ownerId,
        record.revision,
        record.lastAcceptedEditAt,
        record.finishedAt,
      )
      .first();
    if (result === null) return false;
    if (
      typeof result !== "object" ||
      Array.isArray(result) ||
      result.id !== record.id
    )
      throw new Error("invalid temporary expiry result");
    return true;
  }
}

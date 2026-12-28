import { createHash } from "node:crypto";
import {
  compatibleMutationSchema,
  longTermResourceSchema,
  migrateBuild,
  uuidSchema,
} from "../../domain/src/index.ts";

// Operator-only. OAuth credentials, sessions and temporary data are excluded.
const tables = {
  user: [
    "id",
    "name",
    "email",
    "emailVerified",
    "image",
    "createdAt",
    "updatedAt",
  ],
  resource_access: ["user_id", "status", "role"],
  resources: [
    "id",
    "owner_id",
    "revision",
    "payload",
    "deleted_at",
    "last_mutation",
  ],
  resource_mutations: [
    "owner_id",
    "mutation_id",
    "resource_id",
    "request",
    "response",
    "created_at",
  ],
};
const excluded = [
  "session",
  "account",
  "verification",
  "invitations",
  "resource_leases",
];
const maxBytes = 16 * 1024 * 1024;
const hash = (body) => createHash("sha256").update(body).digest("hex");
function key(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))
    throw new Error("invalid_backup_id");
  return `database/${id}.json`;
}
function time(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("invalid_time");
}

// A missing acknowledgement is not a successful D1 transaction. Array.from
// materializes holes so sparse adapter responses cannot bypass validation.
function successfulBatch(results, count) {
  return (
    Array.isArray(results) &&
    results.length === count &&
    Array.from(results).every(
      (result) =>
        result !== null &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        result.success === true &&
        Array.isArray(result.results),
    )
  );
}
function validate(data) {
  if (
    !data ||
    Object.keys(data).sort().join() !== Object.keys(tables).sort().join()
  )
    throw new Error("invalid_tables");
  for (const [table, columns] of Object.entries(tables)) {
    if (!Array.isArray(data[table])) throw new Error("invalid_rows");
    for (const row of data[table]) {
      if (
        !row ||
        Object.keys(row).sort().join() !== [...columns].sort().join() ||
        Object.values(row).some(
          (v) =>
            v !== null &&
            typeof v !== "string" &&
            !(typeof v === "number" && Number.isSafeInteger(v)),
        )
      )
        throw new Error("invalid_row");
    }
  }
}

export async function backupDatabase(db, bucket, id, now, expiresAt) {
  const path = key(id);
  time(now);
  time(expiresAt);
  if (expiresAt <= now) throw new Error("invalid_expiry");
  // D1 batch gives a single transaction snapshot, unlike separate all() calls.
  const results = await db.batch(
    Object.entries(tables).map(([table, columns]) =>
      db.prepare(
        `SELECT ${columns.map((c) => `"${c}"`).join(",")} FROM "${table}" ORDER BY ${columns.map((_, i) => i + 1).join(",")}`,
      ),
    ),
  );
  if (!successfulBatch(results, Object.keys(tables).length))
    throw new Error("backup_read_failed");
  const data = Object.fromEntries(
    Object.keys(tables).map((table, i) => [table, results[i].results]),
  );
  validate(data);
  validateArchiveReferences({ data });
  const body = JSON.stringify({ version: 1, createdAt: now, expiresAt, data });
  const envelope = JSON.stringify({ body, sha256: hash(body) });
  if (Buffer.byteLength(envelope) > maxBytes)
    throw new Error("backup_too_large");
  const saved = await bucket.put(path, envelope, {
    onlyIf: { etagDoesNotMatch: "*" },
  });
  if (!saved) {
    const previous = await bucket.get(path);
    if (!previous || (await previous.text()) !== envelope)
      throw new Error("backup_id_used");
  }
  // A successful write response alone is not recovery evidence. Verify the
  // stored generation before reporting success, without replacing a bad one.
  const verified = await bucket.get(path);
  if (
    !verified ||
    verified.size > maxBytes ||
    (await verified.text()) !== envelope
  )
    throw new Error("backup_verification_failed");
  return { id, sha256: hash(body), expiresAt };
}

export async function restoreDatabase(bucket, id, isolatedDb, now) {
  return restore(bucket, id, isolatedDb, now);
}

// Operator-only quarantine preflight. The authority must be a separately
// supplied current database, never metadata read from the archive itself.
export async function restoreDatabaseAgainstAuthority(
  bucket,
  id,
  isolatedDb,
  now,
  authorityDb,
) {
  if (!authorityDb || authorityDb === isolatedDb)
    throw new Error("independent_restore_authority_required");
  return restore(bucket, id, isolatedDb, now, authorityDb);
}

async function restore(bucket, id, isolatedDb, now, authorityDb) {
  const snapshot = await readArchive(bucket, id, now);
  return restoreSnapshot(snapshot, isolatedDb, id, authorityDb);
}

async function readArchive(bucket, id, now, allowExpired = false) {
  time(now);
  const object = await bucket.get(key(id));
  if (!object || object.size > maxBytes) throw new Error("backup_unavailable");
  const text = await object.text();
  if (Buffer.byteLength(text) > maxBytes) throw new Error("backup_too_large");
  const envelope = JSON.parse(text);
  if (
    typeof envelope.body !== "string" ||
    hash(envelope.body) !== envelope.sha256
  )
    throw new Error("backup_hash_mismatch");
  const snapshot = JSON.parse(envelope.body);
  time(snapshot.createdAt);
  time(snapshot.expiresAt);
  if (
    snapshot.version !== 1 ||
    snapshot.createdAt > now ||
    snapshot.expiresAt <= snapshot.createdAt ||
    (!allowExpired && now >= snapshot.expiresAt)
  )
    throw new Error("backup_version_or_expiry");
  validate(snapshot.data);
  validateArchiveReferences(snapshot);
  return snapshot;
}

// Operator-only, never invoked by the Worker or exposed over HTTP. All archives
// are validated before deletion starts. A verified live generation is required;
// malformed/unknown objects stop cleanup rather than being silently destroyed.
// Call only with an independently reviewed backup bucket and exclusive operator
// access: R2 delete has no conditional etag guard against external replacement.
export async function pruneExpiredDatabaseBackups(bucket, protectedId, now) {
  time(now);
  const protectedKey = key(protectedId);
  validateArchiveReferences(await readArchive(bucket, protectedId, now));
  const candidates = [];
  const seen = new Set();
  const cursors = new Set();
  let cursor;
  do {
    const page = await bucket.list({ prefix: "database/", limit: 100, cursor });
    if (
      !page ||
      !Array.isArray(page.objects) ||
      typeof page.truncated !== "boolean" ||
      (page.truncated &&
        (typeof page.cursor !== "string" ||
          !page.cursor ||
          cursors.has(page.cursor)))
    )
      throw new Error("backup_listing_invalid");
    for (const object of page.objects) {
      const match = /^database\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\.json$/.exec(
        object?.key,
      );
      if (!match || seen.has(object.key))
        throw new Error("backup_listing_invalid");
      seen.add(object.key);
      const snapshot = await readArchive(bucket, match[1], now, true);
      validateArchiveReferences(snapshot);
      if (snapshot.expiresAt <= now && object.key !== protectedKey)
        candidates.push(object.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  if (!seen.has(protectedKey)) throw new Error("backup_listing_incomplete");
  // Recheck the protected generation after the full scan, before any deletion.
  validateArchiveReferences(await readArchive(bucket, protectedId, now));
  for (const path of candidates) await bucket.delete(path);
  return {
    deleted: candidates.length,
    retained: seen.size - candidates.length,
  };
}

// A correct hash does not imply a restorable relational snapshot. Never prune
// other generations while the retained archive has duplicate keys or missing
// owners/resources. This preflight performs no writes to any database.
function validateArchiveReferences({ data }) {
  const keys = (rows, identify) => {
    const seen = new Set();
    for (const row of rows) {
      const identity = identify(row);
      if (identity.some((part) => typeof part !== "string"))
        throw new Error("backup_identity_invalid");
      const key = JSON.stringify(identity);
      if (seen.has(key)) throw new Error("backup_identity_duplicate");
      seen.add(key);
    }
    return seen;
  };
  const users = keys(data.user, (row) => [row.id]);
  const access = keys(data.resource_access, (row) => [row.user_id]);
  const resources = keys(data.resources, (row) => [row.id]);
  const resourceOwners = new Map(
    data.resources.map((row) => [row.id, row.owner_id]),
  );
  keys(data.resource_mutations, (row) => [row.owner_id, row.mutation_id]);
  if (
    data.resource_access.some(
      (row) => !users.has(JSON.stringify([row.user_id])),
    ) ||
    data.resources.some((row) => !access.has(JSON.stringify([row.owner_id]))) ||
    data.resource_mutations.some(
      (row) =>
        !access.has(JSON.stringify([row.owner_id])) ||
        !resources.has(JSON.stringify([row.resource_id])) ||
        resourceOwners.get(row.resource_id) !== row.owner_id,
    )
  )
    throw new Error("backup_reference_invalid");
  validateArchiveConstraints(data);
  validateLongTermPayloads(data);
  validateResourceReferences(data);
}

function validateResourceReferences(data) {
  // Payload identities and collection references live outside database
  // foreign keys. Check them before accepting an archive.
  const resources = new Map();
  for (const row of data.resources) {
    const payload = longTermResourceSchema.parse(JSON.parse(row.payload));
    if (payload.id !== row.id || payload.revision !== row.revision)
      throw new Error("backup_reference_invalid");
    resources.set(row.id, { row, payload });
  }
  for (const { row, payload } of resources.values()) {
    const references =
      payload.kind === "individual" && payload.boxId !== null
        ? [[payload.boxId, "box"]]
        : payload.kind === "party"
          ? payload.slots
              .filter((id) => id !== null)
              .map((id) => [id, "individual"])
          : [];
    for (const [id, kind] of references) {
      const target = resources.get(id);
      if (
        !target ||
        target.row.owner_id !== row.owner_id ||
        target.payload.kind !== kind ||
        (row.deleted_at === null && target.row.deleted_at !== null)
      )
        throw new Error("backup_reference_invalid");
    }
  }
  for (const row of data.resource_mutations) {
    const raw = JSON.parse(row.request);
    if (raw?.requestHash !== undefined || raw?.operation === "create") {
      const target = resources.get(row.resource_id);
      if (
        !target ||
        target.payload.kind !== "battle" ||
        (raw.payload?.status === "finished" &&
          target.payload.status !== "finished")
      )
        throw new Error("backup_reference_invalid");
      continue;
    }
    let request;
    if (["trash", "restore"].includes(raw?.operation)) {
      request = raw;
    } else {
      request = compatibleMutationSchema.parse(raw);
      const payload = longTermResourceSchema.parse(
        request.payload.schemaVersion === 0
          ? migrateBuild(request.payload)
          : request.payload,
      );
      if (payload.id !== row.resource_id)
        throw new Error("backup_reference_invalid");
    }
    if (
      request.resourceId !== row.resource_id ||
      request.mutationId !== row.mutation_id
    )
      throw new Error("backup_reference_invalid");
  }
}

// A table allowlist is insufficient: older resources and replay requests can
// contain temporary information without authoritative lifecycle metadata.
// Refuse the whole generation before R2 writes, quarantine writes or pruning;
// never silently strip data or rewrite an existing archive.
function validateLongTermPayloads(data) {
  try {
    for (const row of data.resources)
      longTermResourceSchema.parse(JSON.parse(row.payload));
    for (const row of data.resource_mutations) {
      const raw = JSON.parse(row.request);
      let request;
      if (raw?.requestHash !== undefined) {
        if (
          Object.keys(raw).sort().join(",") !==
            "baseRevision,payload,requestHash,resourceId" ||
          !/^[a-f0-9]{64}$/.test(raw.requestHash) ||
          Object.keys(raw.payload).sort().join(",") !== "kind,status" ||
          raw.payload.kind !== "battle" ||
          !["preparing", "active", "finished"].includes(raw.payload.status) ||
          !Number.isSafeInteger(raw.baseRevision) ||
          raw.baseRevision < -1 ||
          raw.resourceId !== row.resource_id
        )
          throw new Error("invalid battle replay record");
        uuidSchema.parse(raw.resourceId);
        request = raw;
      } else if (raw?.operation === "create") {
        const payload = longTermResourceSchema.parse(raw.payload);
        if (
          Object.keys(raw).sort().join(",") !== "operation,payload" ||
          payload.kind !== "battle" ||
          payload.status !== "finished" ||
          payload.revision !== 0 ||
          payload.id !== row.resource_id
        )
          throw new Error("invalid finished creation record");
        request = { resourceId: payload.id, baseRevision: -1 };
      } else if (raw && ["trash", "restore"].includes(raw.operation)) {
        if (
          Object.keys(raw).sort().join(",") !==
            "baseRevision,leaseToken,mutationId,operation,resourceId" ||
          !Number.isSafeInteger(raw.baseRevision) ||
          raw.baseRevision < 0 ||
          raw.baseRevision >= Number.MAX_SAFE_INTEGER
        )
          throw new Error("invalid lifecycle request");
        for (const field of ["resourceId", "mutationId", "leaseToken"])
          uuidSchema.parse(raw[field]);
        request = raw;
      } else {
        request = compatibleMutationSchema.parse(raw);
        longTermResourceSchema.parse(
          request.payload.schemaVersion === 0
            ? migrateBuild(request.payload)
            : request.payload,
        );
      }
      const response = JSON.parse(row.response);
      if (
        !response ||
        Object.keys(response).sort().join(",") !== "resourceId,revision" ||
        response.resourceId !== request.resourceId ||
        response.revision !== request.baseRevision + 1
      )
        throw new Error("invalid replay response");
    }
  } catch {
    throw new Error("backup_long_term_payload_required");
  }
}

// Check the reviewed schema's NOT NULL, UNIQUE and CHECK constraints before
// accepting a generation as recovery evidence. Hashes and foreign keys alone
// cannot establish that the retained generation can be inserted successfully.
function validateArchiveConstraints(data) {
  const nullable = {
    user: ["image"],
    resource_access: [],
    resources: ["deleted_at", "last_mutation"],
    resource_mutations: [],
  };
  const validJson = (value) => {
    if (typeof value !== "string") return false;
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  };
  if (
    Object.entries(data).some(([table, rows]) =>
      rows.some((row) =>
        Object.entries(row).some(
          ([column, value]) =>
            value === null && !nullable[table].includes(column),
        ),
      ),
    ) ||
    new Set(data.user.map((row) => String(row.email))).size !==
      data.user.length ||
    data.resource_access.some(
      (row) =>
        !["pending", "approved", "suspended"].includes(row.status) ||
        !["member", "admin"].includes(row.role),
    ) ||
    data.resources.some(
      (row) =>
        !Number.isSafeInteger(row.revision) ||
        row.revision < 0 ||
        !validJson(row.payload),
    ) ||
    data.resource_mutations.some((row) => !validJson(row.response))
  )
    throw new Error("backup_constraint_invalid");
}

// Read-only cutover preflight, not a lock or reusable publication permit. The
// operator must stop writes to BOTH databases through the subsequent switch.
// This function never exposes payloads, changes bindings or performs a switch.
export async function verifyRestoredTombstones(isolatedDb, authorityDb) {
  if (!isolatedDb || !authorityDb || isolatedDb === authorityDb)
    throw new Error("independent_restore_authority_required");
  const results = await isolatedDb.batch([
    isolatedDb.prepare("SELECT id,owner_id,revision,deleted_at FROM resources"),
  ]);
  if (!successfulBatch(results, 1))
    throw new Error("restore_target_read_failed");
  const seen = new Set();
  for (const row of results[0].results) {
    if (
      !row ||
      typeof row.id !== "string" ||
      !row.id.length ||
      seen.has(row.id) ||
      typeof row.owner_id !== "string" ||
      !row.owner_id.length ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0 ||
      (row.deleted_at !== null &&
        (!Number.isSafeInteger(row.deleted_at) || row.deleted_at < 0))
    )
      throw new Error("restore_target_invalid");
    seen.add(row.id);
  }
  // A cutover must retain even deletions whose IDs never appeared in the
  // archive. Otherwise an old device could recreate them after the switch.
  await verifyTombstones(results[0].results, authorityDb, true);
}

async function verifyTombstones(rows, authorityDb, requireAll = false) {
  if (authorityDb) {
    const results = await authorityDb.batch([
      authorityDb.prepare(
        "SELECT id,owner_id,revision,deleted_at FROM resources WHERE deleted_at IS NOT NULL",
      ),
    ]);
    if (!successfulBatch(results, 1))
      throw new Error("restore_authority_read_failed");
    const archived = new Map(rows.map((row) => [row.id, row]));
    const seen = new Set();
    for (const tombstone of results[0].results) {
      if (
        !tombstone ||
        typeof tombstone.id !== "string" ||
        !tombstone.id.length ||
        seen.has(tombstone.id) ||
        typeof tombstone.owner_id !== "string" ||
        !tombstone.owner_id.length ||
        !Number.isSafeInteger(tombstone.revision) ||
        tombstone.revision < 0 ||
        !Number.isSafeInteger(tombstone.deleted_at) ||
        tombstone.deleted_at < 0
      )
        throw new Error("restore_authority_invalid");
      seen.add(tombstone.id);
      const row = archived.get(tombstone.id);
      if (requireAll && !row) throw new Error("restore_tombstone_missing");
      if (
        row &&
        (row.owner_id !== tombstone.owner_id ||
          row.revision !== tombstone.revision ||
          row.deleted_at !== tombstone.deleted_at)
      )
        throw new Error("restore_tombstone_conflict");
    }
  }
}

async function restoreSnapshot(snapshot, isolatedDb, id, authorityDb) {
  if (authorityDb) await verifyTombstones(snapshot.data.resources, authorityDb);
  const allTables = [...Object.keys(tables), ...excluded];
  // NOT NULL failure guards emptiness atomically in the restoration batch.
  const occupied = allTables
    .map((t) => `EXISTS(SELECT 1 FROM "${t}")`)
    .join(" OR ");
  const statements = [
    isolatedDb.prepare(`INSERT INTO "user" (id) SELECT NULL WHERE ${occupied}`),
  ];
  for (const [table, columns] of Object.entries(tables)) {
    for (const row of snapshot.data[table]) {
      statements.push(
        isolatedDb
          .prepare(
            `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
          )
          .bind(...columns.map((c) => row[c])),
      );
    }
  }
  // FK/unique/CHECK errors roll back the complete batch. Only connect an empty
  // operator-provisioned quarantine database with the reviewed migrations.
  const results = await isolatedDb.batch(statements);
  if (!successfulBatch(results, statements.length))
    throw new Error("restore_write_failed");
  return {
    id,
    rows: Object.values(snapshot.data).reduce((n, rows) => n + rows.length, 0),
  };
}

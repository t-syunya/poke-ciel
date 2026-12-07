// All times are server UTC epoch milliseconds. This policy must run before
// reads/writes as well as during cleanup; cron timing never extends a lifetime.
export const DAY_MS = 86400000;
export const TEMPORARY_MS = 7 * DAY_MS;
export const ABANDONED_MS = 30 * DAY_MS;

function timestamp(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid retention timestamp");
  return value;
}

export function temporaryLifetime(record, now) {
  timestamp(now);
  const lastEdit = timestamp(record.lastAcceptedEditAt);
  const abandonedAt = timestamp(lastEdit + ABANDONED_MS);
  const finishedAt =
    record.finishedAt === null ? abandonedAt : timestamp(record.finishedAt);
  if (finishedAt < lastEdit || finishedAt > abandonedAt)
    throw new TypeError("invalid finish order");
  const expiresAt = timestamp(finishedAt + TEMPORARY_MS);
  return {
    finishedAt,
    expiresAt,
    abandoned: record.finishedAt === null && now >= abandonedAt,
    expired: now >= expiresAt,
    editable: record.finishedAt === null && now < abandonedAt,
  };
}

// Restore/import callers must supply the LIVE authoritative record, never
// timestamps supplied by a backup or an old client. No payload is copied here.
export function mayRestoreTemporary(snapshot, authority, now) {
  // Both sides must describe live records. A tombstoned/malformed snapshot is
  // never a source, even when its old revision still matches live metadata.
  if (
    !snapshot ||
    !authority ||
    snapshot.deletedAt !== null ||
    authority.deletedAt !== null ||
    typeof authority.id !== "string" ||
    !authority.id.length ||
    typeof authority.ownerId !== "string" ||
    !authority.ownerId.length
  )
    return false;
  const lifetime = temporaryLifetime(authority, now);
  return (
    !lifetime.expired &&
    authority.lastAcceptedEditAt <= now &&
    (authority.finishedAt === null || authority.finishedAt <= now) &&
    Number.isSafeInteger(authority.revision) &&
    authority.revision >= 0 &&
    authority.revision < Number.MAX_SAFE_INTEGER &&
    snapshot.revision === authority.revision &&
    snapshot.id === authority.id &&
    snapshot.ownerId === authority.ownerId &&
    snapshot.lastAcceptedEditAt === authority.lastAcceptedEditAt &&
    snapshot.finishedAt === authority.finishedAt
  );
}

// Adapter contract: listMetadata returns only authoritative lifecycle metadata;
// expire atomically verifies the supplied timestamps and removes every temporary
// payload/reference for that record, retaining a payload-free tombstone. Failures
// propagate so a scheduler retries; they must not be reported as physical erasure.
export async function sweepTemporary(store, now, metadataOptions) {
  timestamp(now);
  let expired = 0;
  for await (const record of store.listMetadata(metadataOptions)) {
    const lifetime = temporaryLifetime(record, now);
    if (lifetime.expired) {
      const removed = await store.expire(record, lifetime, now);
      // Only an explicit CAS outcome is success. Missing/malformed adapter
      // responses must not turn a failed cleanup into a successful cron run.
      if (typeof removed !== "boolean")
        throw new TypeError("invalid temporary cleanup result");
      expired += Number(removed);
    }
  }
  return { expired };
}

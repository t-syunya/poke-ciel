import { backupDatabase, pruneExpiredDatabaseBackups } from "./backup.mjs";

// No default retention policy or deployment schedule: both require operator
// review. A scheduled retry identifies the same immutable generation.
export async function runDatabaseBackup(env, event, now = Date.now()) {
  const scheduledAt = event?.scheduledTime;
  const retention = env.BACKUP_RETENTION_MS;
  const prune = env.BACKUP_PRUNE_EXPIRED;
  // No implicit deletion: only the reviewed literal enables retention cleanup.
  if (prune !== undefined && prune !== "true" && prune !== "false")
    throw new Error("invalid_backup_prune_policy");
  if (
    !Number.isSafeInteger(scheduledAt) ||
    scheduledAt < 0 ||
    !Number.isSafeInteger(now) ||
    now < scheduledAt ||
    typeof retention !== "string" ||
    !/^[1-9][0-9]*$/.test(retention)
  )
    throw new Error("invalid_backup_schedule");
  const expiresAt = scheduledAt + Number(retention);
  if (!Number.isSafeInteger(expiresAt) || now >= expiresAt)
    throw new Error("expired_backup_schedule");
  if (
    !env.DB ||
    !env.BACKUP ||
    env.DB === env.TEMPORARY_DB ||
    env.BACKUP === env.DATA
  )
    throw new Error("isolated_backup_bindings_required");
  const saved = await backupDatabase(
    env.DB,
    env.BACKUP,
    `scheduled-${scheduledAt}`,
    scheduledAt,
    expiresAt,
  );
  if (prune !== "true") return saved;
  // Never prune after a failed backup or protect a guessed/latest generation.
  // The scan verifies this exact persisted recovery generation before deleting.
  const cleanup = await pruneExpiredDatabaseBackups(env.BACKUP, saved.id, now);
  return { ...saved, cleanup };
}

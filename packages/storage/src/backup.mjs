import {
  SnapshotError,
  Snapshots,
  validateSyntheticMaster,
} from "./snapshots.mjs";

function archive(bucket, id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))
    throw new SnapshotError("invalid_backup_id");
  const prefix = `backups/${id}/`;
  return {
    get: (key) => bucket.get(prefix + key),
    put: (key, value, options) => bucket.put(prefix + key, value, options),
  };
}

// Operator-only local jobs, never mounted as HTTP routes. The caller supplies
// independently provisioned buckets. No list/copy of arbitrary private objects,
// DB exports, temporary observations or environment references is performed.
export async function backupSyntheticMaster(source, backup, id) {
  if (!source || !backup || source === backup)
    throw new SnapshotError("isolated_destination_required");
  const destination = archive(backup, id);
  const snapshots = new Snapshots(source, validateSyntheticMaster);
  const result = await snapshots.restoreInto(destination);
  return { id, status: result.status, manifest: result.manifest };
}

export async function restoreSyntheticBackup(backup, id, destination) {
  if (!backup || !destination || backup === destination)
    throw new SnapshotError("isolated_destination_required");
  // Always validate with the fixed, public-fixture schema. A backup cannot
  // choose its own validator or publish into the live bucket through this job.
  return new Snapshots(
    archive(backup, id),
    validateSyntheticMaster,
  ).restoreInto(destination);
}

import { verifyRestoredTombstones } from "./backup.mjs";

const active = new Set();

// Operator-only orchestration; no default CLI, credentials or HTTP endpoint.
// The protected host must authorize the operation, identify physical databases,
// and hold its distributed fence until release. Local serialization is additional
// protection, never a substitute for the host's lock or writer inventory.
export async function cutoverRestoredDatabase({
  environment,
  currentDb,
  restoredDb,
  acquire,
}) {
  if (
    !["development", "staging", "production"].includes(environment) ||
    !currentDb ||
    !restoredDb ||
    currentDb === restoredDb ||
    typeof acquire !== "function"
  )
    throw new Error("invalid_cutover_request");
  if (active.has(environment)) throw new Error("cutover_in_progress");
  active.add(environment);
  try {
    return await executeCutover(environment, currentDb, restoredDb, acquire);
  } finally {
    active.delete(environment);
  }
}

async function executeCutover(environment, currentDb, restoredDb, acquire) {
  let fence;
  const failures = [];
  try {
    fence = await acquire(
      Object.freeze({ environment, currentDb, restoredDb }),
    );
    if (
      !fence ||
      ["stop", "drain", "assertStopped", "switch", "resume", "release"].some(
        (method) => typeof fence[method] !== "function",
      )
    )
      throw new Error("invalid_cutover_fence");
    // Every acknowledgement must be explicit. Stop and drain cover BOTH DBs,
    // all Worker versions, scheduled jobs and independent/operator writers.
    if ((await fence.stop()) !== true)
      throw new Error("cutover_stop_unconfirmed");
    if ((await fence.drain()) !== true)
      throw new Error("cutover_drain_unconfirmed");
    if ((await fence.assertStopped()) !== true)
      throw new Error("cutover_fence_lost");
    await verifyRestoredTombstones(restoredDb, currentDb);
    await verifyRestoredAccess(currentDb, restoredDb);
    // Recheck after the database awaits. The host must atomically reject switch
    // if its fence has expired; this acknowledgement alone is not a lease.
    if ((await fence.assertStopped()) !== true)
      throw new Error("cutover_fence_lost");
    if ((await fence.switch()) !== true)
      throw new Error("cutover_switch_unconfirmed");
    if ((await fence.resume()) !== true)
      throw new Error("cutover_resume_unconfirmed");
  } catch (error) {
    // No automatic resume or rollback: switch may have succeeded even when its
    // acknowledgement was lost. The host must retain maintenance on failure.
    failures.push(error);
  }
  if (typeof fence?.release === "function") {
    try {
      // Release coordination only; this must NEVER reopen write traffic.
      if ((await fence.release()) !== true)
        throw new Error("cutover_release_unconfirmed");
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, "cutover_failed");
  if (failures.length) throw failures[0];
  return { environment, switched: true };
}

// OAuth tokens and sessions remain outside backups.
async function verifyRestoredAccess(currentDb, restoredDb) {
  const read = async (db) => {
    const results = await db.batch([
      db.prepare(
        "SELECT user_id,status,role FROM resource_access ORDER BY user_id",
      ),
      db.prepare(
        'SELECT u.id,a.providerId,a.accountId FROM "user" u LEFT JOIN account a ON a.userId=u.id ORDER BY u.id,a.providerId,a.accountId',
      ),
    ]);
    if (
      results?.length !== 2 ||
      results.some((r) => r.success !== true || !Array.isArray(r.results))
    )
      throw new Error("cutover_identity_read_failed");
    return results.map((r) => r.results);
  };
  const [currentAccess, currentAccounts] = await read(currentDb);
  const [restoredAccess, restoredAccounts] = await read(restoredDb);
  if (JSON.stringify(currentAccess) !== JSON.stringify(restoredAccess))
    throw new Error("cutover_access_mismatch");
  // Each restored user needs a supported OAuth identity verified against authority.
  if (
    restoredAccounts.some(
      (row) =>
        !["discord", "google"].includes(row.providerId) ||
        typeof row.accountId !== "string" ||
        !row.accountId ||
        !currentAccounts.some(
          (current) =>
            current.id === row.id &&
            current.providerId === row.providerId &&
            current.accountId === row.accountId,
        ),
    )
  )
    throw new Error("cutover_authentication_unverified");
}

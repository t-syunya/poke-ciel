import { ABANDONED_MS, TEMPORARY_MS } from "../../storage/src/retention.mjs";

// The accepted resource mutation is the durable cross-database work record.
// Keep it replayable: a failed temporary write never loses the finish deadline.
export async function reconcileBattleRetirement(db, temporary, owner, id) {
  const record = await db
    .prepare(
      "SELECT MIN(created_at) AS finished_at FROM resource_mutations WHERE owner_id=? AND resource_id=? AND json_extract(request,'$.payload.kind')='battle' AND json_extract(request,'$.payload.status')='finished'",
    )
    .bind(owner, id)
    .first();
  if (record?.finished_at == null) return false;
  const finished = record.finished_at;
  if (!Number.isSafeInteger(finished) || finished < 0)
    throw new Error("invalid battle finish time");
  const deadline = new Date(finished + TEMPORARY_MS).toISOString();
  // Permanent payload-free tombstone: creates check the same primary key.
  const marker = await temporary
    .prepare(
      "INSERT INTO temporary_battles(id,owner_id,revision,last_accepted_edit_at,finished_at,deleted_at,payload) VALUES (?,?,0,?,?,?,NULL) ON CONFLICT(id) DO NOTHING RETURNING id",
    )
    .bind(id, owner, finished, finished, finished)
    .first();
  if (marker !== null && marker?.id !== id)
    throw new Error("battle retirement marker unavailable");
  // Resolve edits that raced the cross-database handoff against the accepted
  // finish time. An earlier finish/abandonment must still win.
  const result = await temporary
    .prepare(
      `UPDATE temporary_battles SET revision=revision+1,
      finished_at=MIN(COALESCE(finished_at,last_accepted_edit_at+?),last_accepted_edit_at+?,?),
      last_accepted_edit_at=MIN(last_accepted_edit_at,?),
      payload=json_remove(CASE WHEN julianday(json_extract(payload,'$.expiresAt'))>julianday(?)
        THEN json_set(payload,'$.expiresAt',?) ELSE payload END,'$.savedInference')
      WHERE owner_id=? AND id=? AND deleted_at IS NULL
      AND (finished_at IS NULL OR finished_at>?) RETURNING id`,
    )
    .bind(
      ABANDONED_MS,
      ABANDONED_MS,
      finished,
      finished,
      deadline,
      deadline,
      owner,
      id,
      finished,
    )
    .first();
  if (result !== null && result?.id !== id)
    throw new Error("battle retirement unavailable");
  return true;
}

export async function reconcileBattleRetirements(db, temporary) {
  // At most 41 queries. The scheduled caller reserves nine for cleanup under
  // the invocation limit of 50. Completed rows are excluded by a partial index.
  const page = await db
    .prepare(
      "SELECT owner_id,resource_id,mutation_id FROM resource_mutations WHERE retirement_applied=0 AND json_extract(request,'$.payload.kind')='battle' AND json_extract(request,'$.payload.status')='finished' ORDER BY created_at,owner_id,mutation_id LIMIT 10",
    )
    .bind()
    .all();
  if (page?.success !== true || !Array.isArray(page.results))
    throw new Error("battle retirement scan unavailable");
  for (const row of page.results) {
    await reconcileBattleRetirement(
      db,
      temporary,
      row.owner_id,
      row.resource_id,
    );
    const result = await db
      .prepare(
        "UPDATE resource_mutations SET retirement_applied=1 WHERE owner_id=? AND mutation_id=?",
      )
      .bind(row.owner_id, row.mutation_id)
      .run();
    if (result?.success !== true)
      throw new Error("battle retirement acknowledgement unavailable");
  }
}

// Operator-only helpers. Never mount these on an HTTP route or call at startup.
// The caller must supply the explicitly approved, empty product environment DB.
export async function inviteInitialAdmin(
  db,
  email,
  expiresAt,
  now = Date.now(),
) {
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now
  )
    throw new TypeError("invalid bootstrap invitation");
  const row = await db
    .prepare(
      "INSERT INTO invitations(email,expires_at) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM resource_access WHERE role='admin') ON CONFLICT(email) DO NOTHING RETURNING expires_at",
    )
    .bind(email.toLowerCase(), expiresAt)
    .first();
  if (!row) throw new Error("bootstrap unavailable");
}

export async function approveInitialAdmin(db, userId) {
  if (typeof userId !== "string" || !userId.length)
    throw new TypeError("invalid bootstrap user");
  // One conditional statement: concurrent operators cannot install two admins.
  // A suspended admin also blocks bootstrap; this is not an account recovery API.
  const row = await db
    .prepare(
      "UPDATE resource_access SET role='admin',status='approved' WHERE user_id=? AND status='pending' AND role='member' AND EXISTS(SELECT 1 FROM user WHERE id=resource_access.user_id AND emailVerified=1) AND NOT EXISTS(SELECT 1 FROM resource_access WHERE role='admin') RETURNING user_id",
    )
    .bind(userId)
    .first();
  if (!row) throw new Error("bootstrap unavailable");
}

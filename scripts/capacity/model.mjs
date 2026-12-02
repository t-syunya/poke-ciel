// Offline design model; never reads or modifies a service or user database.
export const DAY = 86_400_000;

export function expiresAt(finishedAt) {
  if (!Number.isSafeInteger(finishedAt) || finishedAt < 0) {
    throw new RangeError("finishedAt must be a nonnegative epoch millisecond");
  }
  const expiry = finishedAt + 7 * DAY;
  if (!Number.isSafeInteger(expiry)) throw new RangeError("expiry overflow");
  return expiry;
}

// Snapshot is a synthetic, normalized representation, not a product backup format.
export function restoreSnapshot(snapshot, now) {
  if (!Number.isSafeInteger(now) || now < 0 || snapshot.version !== 1) {
    throw new Error("invalid restore version or clock");
  }
  const battles = new Map();
  for (const battle of snapshot.battles) {
    if (battles.has(battle.id)) throw new Error("duplicate battle");
    expiresAt(battle.finishedAt);
    battles.set(battle.id, battle);
  }
  const temporary = snapshot.temporary.filter((record) => {
    const battle = battles.get(record.battleId);
    if (!battle) throw new Error("orphan temporary record");
    const expiry = expiresAt(battle.finishedAt);
    if (record.expiresAt !== expiry) throw new Error("expiry mismatch");
    if (expiry <= now) return false;
    if (!Object.hasOwn(snapshot.objects, record.objectKey)) {
      throw new Error("missing R2 object");
    }
    return true;
  });
  const objects = Object.fromEntries(
    temporary.map((record) => [
      record.objectKey,
      snapshot.objects[record.objectKey],
    ]),
  );
  return structuredClone({ ...snapshot, temporary, objects });
}

export function r2StandardCost(gbMonth, classA, classB) {
  for (const value of [gbMonth, classA, classB]) {
    if (!Number.isFinite(value) || value < 0)
      throw new RangeError("invalid usage");
  }
  return (
    Math.ceil(Math.max(0, gbMonth - 10)) * 0.015 +
    Math.ceil(Math.max(0, classA - 1_000_000) / 1_000_000) * 4.5 +
    Math.ceil(Math.max(0, classB - 10_000_000) / 1_000_000) * 0.36
  );
}

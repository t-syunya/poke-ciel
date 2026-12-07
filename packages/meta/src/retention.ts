// Private, side-effect-free policy. Production cleanup must read a consistent
// inventory and recheck references atomically before deleting any object.
import { temporaryLifetime } from "../../storage/src/retention.mjs";

export type BattleMetaReference = {
  battleId: string;
  objectId: string;
  lastManualEditAt: number;
  finishedAt: number | null;
};

function time(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid timestamp");
  return value;
}

// lastManualEditAt is server-accepted manual activity, never a read, heartbeat,
// retry or restore time. Restoring a reference must retain these original dates.
export function referenceExpiry(ref: BattleMetaReference): number {
  time(ref.lastManualEditAt);
  if (!ref.battleId || !ref.objectId) throw new TypeError("invalid reference");
  return temporaryLifetime(
    {
      lastAcceptedEditAt: ref.lastManualEditAt,
      finishedAt: ref.finishedAt,
    },
    ref.lastManualEditAt,
  ).expiresAt;
}

// This gate applies even when another battle or the latest pointer protects
// the same shared object. Object existence never extends a battle's access.
export function canReadReference(
  ref: BattleMetaReference,
  now: number,
): boolean {
  time(now);
  const expiresAt = referenceExpiry(ref);
  return (
    now >= ref.lastManualEditAt &&
    (ref.finishedAt === null || ref.finishedAt <= now) &&
    now < expiresAt
  );
}

export function planMetaRetention(options: {
  now: number;
  current: string | null;
  previous: string | null;
  objects: readonly string[];
  references: readonly BattleMetaReference[];
}) {
  time(options.now);
  const protectedObjects = new Set<string>();
  for (const pointer of [options.current, options.previous])
    if (pointer !== null) {
      if (!pointer) throw new TypeError("invalid pointer");
      protectedObjects.add(pointer);
    }
  const expiredReferences: BattleMetaReference[] = [];
  const seen = new Set<string>();
  const battles = new Map<string, BattleMetaReference>();
  for (const ref of options.references) {
    const key = JSON.stringify([ref.battleId, ref.objectId]);
    if (seen.has(key)) throw new TypeError("duplicate reference");
    seen.add(key);
    const prior = battles.get(ref.battleId);
    if (
      prior &&
      (prior.lastManualEditAt !== ref.lastManualEditAt ||
        prior.finishedAt !== ref.finishedAt)
    )
      throw new TypeError("conflicting battle reference dates");
    battles.set(ref.battleId, ref);
    if (options.now < ref.lastManualEditAt)
      throw new TypeError("future manual activity");
    if (ref.finishedAt !== null && options.now < ref.finishedAt)
      throw new TypeError("future finish activity");
    if (canReadReference(ref, options.now)) protectedObjects.add(ref.objectId);
    else expiredReferences.push({ ...ref });
  }
  if (options.objects.some((id) => !id))
    throw new TypeError("invalid object ID");
  return {
    expiredReferences,
    // Only candidates: this function deliberately performs no storage mutation.
    unreferencedObjects: [...new Set(options.objects)]
      .filter((id) => !protectedObjects.has(id))
      .sort(),
  };
}

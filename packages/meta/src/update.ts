import {
  AcquisitionError,
  type MetaResult,
  type Statistics,
  unavailable,
} from "./index";
import { parseMetaResponse } from "./response";

const DAY = 86_400_000;
export type Head = {
  generation: number;
  current: string | null;
  previous: string | null;
  attemptedAt: number;
  succeededAt: number | null;
  retryAt?: number | null;
};
// Private storage port. Implementations must provide durable immutable create
// and atomic compare-and-swap (including null for an absent head). No default
// production binding is supplied while storage/rights gates remain unresolved.
export interface MetaStorage {
  head(): Promise<Head | null>;
  read(version: string): Promise<string | null>;
  create(version: string, bytes: string): Promise<void>;
  swap(expected: Head | null, next: Head): Promise<boolean>;
  publish?(
    version: string,
    bytes: string,
    expected: Head,
    next: Head,
  ): Promise<boolean>;
}
function timestamp(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid timestamp");
  return value;
}
async function digest(bytes: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(bytes),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function readVerified(store: MetaStorage, version: string) {
  const bytes = await store.read(version);
  if (bytes === null || (await digest(bytes)) !== version)
    throw new Error("corrupt snapshot");
  return validateSnapshot(JSON.parse(bytes), version);
}
// A content hash proves byte integrity, not the normalized data contract. Apply
// the same source/form/category checks before publication and on stored reads.
function validateSnapshot(value: unknown, version: string): Statistics[] {
  if (!Array.isArray(value) || !value.length)
    throw new TypeError("invalid snapshot");
  const result = value.map((entry) => {
    const parsed = parseMetaResponse(
      { status: "fresh", version, data: entry },
      entry?.speciesId,
    );
    if (!parsed.data) throw new TypeError("invalid snapshot entry");
    return parsed.data;
  });
  if (new Set(result.map((entry) => entry.speciesId)).size !== result.length)
    throw new TypeError("duplicate snapshot species");
  return result;
}
function content(data: Statistics[]) {
  return JSON.stringify(data.map(({ fetchedAt: _, ...entry }) => entry));
}
// A scheduler may call dailyUpdate repeatedly; UTC calendar-day checks and CAS
// make duplicate and competing invocations safe. The gate is evaluated before
// storage or acquisition, and cannot enable the production API.
export async function dailyUpdate(options: {
  enabled: boolean;
  now: number;
  store: MetaStorage;
  acquire: () => Promise<Statistics[]>;
  quality: (data: Statistics[]) => Promise<boolean>;
}) {
  const { enabled, now, store, acquire, quality } = options;
  timestamp(now);
  if (!enabled) return { status: "disabled" as const };
  const head = await store.head();
  if (
    head &&
    (Math.floor(now / DAY) <= Math.floor(head.attemptedAt / DAY) ||
      now < (head.retryAt ?? 0))
  )
    return { status: "not-due" as const };
  const generation = (head?.generation ?? 0) + 1;
  if (!Number.isSafeInteger(generation))
    throw new Error("generation exhausted");
  // Claim this daily attempt atomically before any acquisition. A crash leaves
  // the previous pointer intact and a bounded retry on the next day.
  const claim: Head = {
    generation,
    current: head?.current ?? null,
    previous: head?.previous ?? null,
    attemptedAt: now,
    succeededAt: head?.succeededAt ?? null,
  };
  if ((await store.swap(head, claim)) !== true)
    return { status: "conflict" as const };
  try {
    const acquired = await acquire();
    if ((await quality(acquired)) !== true)
      throw new Error("quality gate rejected snapshot");
    // Own the validated copy: sorting and publication never mutate acquisition
    // results, and a permissive quality callback cannot bypass the contract.
    const data = validateSnapshot(acquired, "0".repeat(64));
    if (data.some((entry) => entry.fetchedAt !== now))
      throw new Error("quality gate rejected snapshot");
    data.sort((a, b) => a.speciesId.localeCompare(b.speciesId));
    const verified = async (version: string | null) => {
      if (!version) return null;
      try {
        return await readVerified(store, version);
      } catch {
        return null;
      }
    };
    const old = await verified(claim.current);
    const previous = old
      ? claim.current
      : (await verified(claim.previous))
        ? claim.previous
        : null;
    let version = claim.current;
    const unchanged = old !== null && content(old) === content(data);
    if (!unchanged) {
      const bytes = JSON.stringify(data);
      version = await digest(bytes);
      if (store.publish) {
        const published = await store.publish(version, bytes, claim, {
          ...claim,
          current: version,
          previous,
          succeededAt: now,
        });
        return {
          status: published ? ("updated" as const) : ("conflict" as const),
        };
      }
      await store.create(version, bytes);
      if ((await store.read(version)) !== bytes)
        throw new Error("snapshot readback mismatch");
    }
    if (
      (await store.swap(claim, {
        ...claim,
        current: version,
        previous: unchanged
          ? (await verified(claim.previous))
            ? claim.previous
            : null
          : previous,
        succeededAt: now,
      })) !== true
    )
      return { status: "conflict" as const };
    return {
      status: unchanged ? ("unchanged" as const) : ("updated" as const),
    };
  } catch (error) {
    if (
      error instanceof AcquisitionError &&
      error.retryAt !== null &&
      Number.isSafeInteger(error.retryAt) &&
      error.retryAt > now
    ) {
      if (!(await store.swap(claim, { ...claim, retryAt: error.retryAt })))
        return { status: "conflict" as const };
    }
    // Claim already records failure without mutating either normal pointer.
    return { status: "failed" as const };
  }
}

export async function readMeta(
  store: MetaStorage,
  id: string,
  now: number,
  enabled: boolean,
): Promise<MetaResult> {
  timestamp(now);
  if (!enabled) return unavailable();
  try {
    const head = await store.head();
    if (!head?.current) return unavailable();
    // A restored head or a clock rollback must not present a future update as
    // fresh. Wait until its recorded attempt is in the reader's timeline.
    if (
      now < head.attemptedAt ||
      (head.succeededAt !== null && now < head.succeededAt)
    )
      return unavailable();
    const data = (await readVerified(store, head.current)).find(
      (entry) => entry.speciesId === id,
    );
    if (!data) return unavailable();
    if (now < data.fetchedAt) return unavailable();
    return {
      status:
        head.succeededAt === null ||
        head.succeededAt < head.attemptedAt ||
        now >= head.succeededAt + DAY
          ? "stale"
          : "fresh",
      version: head.current,
      data,
    };
  } catch {
    return unavailable();
  }
}

// Species objects have a different hash from the current multi-species snapshot.
// Compare verified statistics without changing acquisition or expiry dates.
export function battleMetaStatus(
  data: Statistics,
  current: MetaResult,
  now: number,
): "fresh" | "stale" {
  if (current.data && JSON.stringify(data) === JSON.stringify(current.data))
    return current.status === "fresh" ? "fresh" : "stale";
  return now < data.fetchedAt + DAY ? "fresh" : "stale";
}

import {
  ABANDONMENT_MS,
  assertTemporaryEnvelopeLive,
  RETENTION_MS,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../domain/src/index.ts";
import { TEMPORARY_BYTES } from "../../domain/src/temporary-limits.ts";
import { TemporaryRejections } from "./temporary-rejections.mjs";

function encodeMutation(mutation) {
  const body = JSON.stringify(mutation);
  if (new TextEncoder().encode(body).byteLength > TEMPORARY_BYTES)
    throw new TypeError("invalid temporary mutation size");
  return body;
}

class TemporaryConflict extends Error {
  #entry;
  constructor(entry) {
    super("temporary conflict");
    // Private and transient: error serialization must not expose the payload.
    this.#entry = JSON.stringify(entry);
  }
  matches(entry) {
    return this.#entry === JSON.stringify(entry);
  }
}

async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// A separate cache for server-acknowledged temporary envelopes. It never opens
// the legacy build database and cannot authorize an offline view or an import.
export async function openTemporaryLocal(
  owner,
  {
    indexedDB = globalThis.indexedDB,
    request = globalThis.fetch.bind(globalThis),
    now = Date.now,
    monotonic = () => performance.now(),
  } = {},
) {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new TypeError("owner required");
  const db = await new Promise((resolve, reject) => {
    const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
    let blocked = false;
    opening.onupgradeneeded = (event) => {
      if (event.oldVersion === 0)
        opening.result.createObjectStore("envelopes", { keyPath: "battleId" });
      opening.result.createObjectStore("outbox", { keyPath: "battleId" });
    };
    opening.onblocked = () => {
      blocked = true;
      reject(new Error("temporary database blocked"));
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      if (blocked) opening.result.close();
      else resolve(opening.result);
    };
  });
  return new TemporaryLocal(
    db,
    owner,
    request,
    now,
    monotonic,
    new TemporaryRejections(owner, indexedDB),
  );
}

export class TemporaryLocal {
  constructor(
    db,
    owner,
    request,
    now,
    monotonic = () => performance.now(),
    rejections = new TemporaryRejections(owner),
  ) {
    this.db = db;
    this.owner = owner;
    this.request = request;
    this.now = now;
    this.monotonic = monotonic;
    this.rejections = rejections;
    this.elapsed = null;
    this.highWater = 0;
    this.closed = false;
    this.transactions = new Set();
    this.abort = new AbortController();
    this.comparisons = new Map();
    this.comparisonGeneration = null;
    this.discards = new Map();
    this.discardGeneration = null;
    db.onversionchange = () => this.close();
  }
  clock() {
    const value = this.now();
    const elapsed = this.monotonic();
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      (this.elapsed !== null && elapsed < this.elapsed)
    )
      throw new TypeError("invalid temporary clock");
    // Advance through wall-clock rollback without counting time before open.
    this.highWater = Math.max(
      value,
      this.highWater + (this.elapsed === null ? 0 : elapsed - this.elapsed),
    );
    this.elapsed = elapsed;
    if (!Number.isSafeInteger(Math.ceil(this.highWater)))
      throw new TypeError("invalid temporary clock");
    return Math.floor(this.highWater);
  }
  validate(value, battleId) {
    if (this.closed) throw new Error("temporary database closed");
    const envelope = assertTemporaryEnvelopeLive(
      value,
      this.owner,
      this.clock(),
    );
    if (envelope.battleId !== battleId)
      throw new Error("temporary identity mismatch");
    return envelope;
  }
  validateWritable(value, battleId) {
    const envelope = this.validate(value, battleId);
    if (
      envelope.finishedAt !== null ||
      this.clock() >= envelope.lastAcceptedEditAt + ABANDONMENT_MS
    )
      throw new Error("temporary battle finished");
    return envelope;
  }
  async authority(battleId) {
    uuidSchema.parse(battleId);
    if (this.closed) throw new Error("temporary database closed");
    this.clock();
    const response = await this.request(`/api/temporary/${battleId}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: this.abort.signal,
    });
    // Authentication failures revoke this connection even if callers retain it.
    if ([401, 403].includes(response.status)) this.close();
    if (!response.ok) throw new Error("temporary authority unavailable");
    return this.validate(await response.json(), battleId);
  }
  transaction(mode, operation, stores = ["envelopes"]) {
    if (this.closed)
      return Promise.reject(new Error("temporary database closed"));
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(stores, mode);
      this.transactions.add(tx);
      let result;
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        resolve(result);
      };
      tx.onerror = tx.onabort = () => {
        this.transactions.delete(tx);
        reject(tx.error ?? new Error("temporary transaction aborted"));
      };
      try {
        operation(
          tx.objectStore("envelopes"),
          (value) => {
            result = value;
          },
          tx,
        );
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }
  // Count every persisted request, including expired or incompatible records.
  // Such records still need explicit resolution before replacing the shell.
  async pendingCount() {
    return this.transaction(
      "readonly",
      (_store, result, tx) => {
        const counting = tx.objectStore("outbox").count();
        counting.onsuccess = () => result(counting.result);
      },
      ["envelopes", "outbox"],
    );
  }
  // Local expiry selects candidates; only terminal server authority permits
  // retiring compatible bytes. A local clock or an ordinary 404 is insufficient.
  async retireExpiredBattle(battleId, confirmedRetired = false) {
    uuidSchema.parse(battleId);
    const previous = await this.transaction(
      "readonly",
      (store, result, tx) => {
        const value = {};
        result(value);
        const cached = store.get(battleId);
        const pending = tx.objectStore("outbox").get(battleId);
        cached.onsuccess = () => {
          value.cached = cached.result;
        };
        pending.onsuccess = () => {
          value.pending = pending.result;
        };
      },
      ["envelopes", "outbox"],
    );
    const baselines = [];
    if (previous.cached !== undefined) baselines.push(previous.cached);
    if (previous.pending !== undefined) {
      const entry = previous.pending;
      // Creates have no server-assigned lifecycle. Preserve the explicit
      // rejection/confirmation path for unknown outcomes and ID collisions.
      if (
        entry.battleId !== battleId ||
        !["edit", "finish"].includes(entry.mutation?.operation) ||
        entry.mutation.schemaVersion !== 1 ||
        entry.mutation.baseRevision !== entry.authority?.revision ||
        Object.keys(entry.mutation).sort().join(",") !==
          (entry.mutation.operation === "edit"
            ? "baseRevision,mutationId,operation,payload,schemaVersion"
            : "baseRevision,mutationId,operation,schemaVersion")
      )
        throw new Error("unconfirmed temporary lifecycle");
      uuidSchema.parse(entry.mutation.mutationId);
      encodeMutation(entry.mutation);
      const baseline = temporaryEnvelopeSchema.parse(entry.authority);
      if (entry.mutation.operation === "edit")
        temporaryEnvelopeSchema.parse({
          ...baseline,
          payload: entry.mutation.payload,
        });
      baselines.push(baseline);
    }
    if (baselines.length === 0) return false;
    const now = this.clock();
    for (const input of baselines) {
      const value = temporaryEnvelopeSchema.parse(input);
      const finish =
        value.finishedAt ?? value.lastAcceptedEditAt + ABANDONMENT_MS;
      const expiry = Math.min(
        finish + RETENTION_MS,
        value.payload && "expiresAt" in value.payload
          ? Date.parse(value.payload.expiresAt)
          : Infinity,
      );
      if (
        value.ownerId !== this.owner ||
        value.battleId !== battleId ||
        (!confirmedRetired && value.deletedAt === null && now < expiry)
      )
        return false;
    }
    const terminal = await this.retirement(battleId);
    if (baselines.some((value) => value.revision > terminal.revision))
      throw new Error("temporary retirement changed");
    await this.transaction(
      "readwrite",
      (store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const cached = store.get(battleId);
        cached.onsuccess = () => {
          const pending = outbox.get(battleId);
          pending.onsuccess = () => {
            if (
              JSON.stringify({
                cached: cached.result,
                pending: pending.result,
              }) !== JSON.stringify(previous)
            ) {
              tx.abort();
              return;
            }
            store.delete(battleId);
            outbox.delete(battleId);
          };
        };
      },
      ["envelopes", "outbox"],
    );
    this.cancelComparison();
    this.cancelDiscard();
    return true;
  }
  // Enumerate keys only: do not copy private payloads into the shell or repair
  // durable requests. Each replay performs its own authority/expiry checks.
  async retireCached() {
    const keys = await this.transaction("readonly", (store, result) => {
      const reading = store.getAllKeys();
      reading.onsuccess = () => result(reading.result);
    });
    for (const battleId of keys) {
      if (this.closed) throw new Error("temporary database closed");
      try {
        await this.retireExpiredBattle(battleId);
      } catch (error) {
        if (this.closed) throw error;
      }
    }
  }
  async flushPending() {
    const keys = await this.transaction(
      "readonly",
      (store, result, tx) => {
        const keys = { cached: [], pending: [] };
        result(keys);
        const cached = store.getAllKeys();
        const reading = tx.objectStore("outbox").getAllKeys();
        cached.onsuccess = () => {
          keys.cached = cached.result;
        };
        reading.onsuccess = () => {
          keys.pending = reading.result;
        };
      },
      ["envelopes", "outbox"],
    );
    for (const battleId of new Set([...keys.pending, ...keys.cached])) {
      if (this.closed) throw new Error("temporary database closed");
      try {
        await this.flush(battleId, { automatic: true });
      } catch (error) {
        // A failed replay alone never authorizes removal. Revocation stops
        // the pass immediately; other battles can still synchronize.
        if (this.closed) throw error;
      }
      try {
        await this.retireExpiredBattle(battleId);
      } catch (error) {
        if (this.closed) throw error;
      }
    }
  }
  async refresh(battleId, confirmed = null) {
    const envelope =
      confirmed === null
        ? await this.authority(battleId)
        : temporaryEnvelopeSchema.parse(confirmed);
    if (envelope.ownerId !== this.owner || envelope.battleId !== battleId)
      throw new Error("temporary identity mismatch");
    await this.transaction("readwrite", (store) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => {
        try {
          if (reading.result !== undefined) {
            const previous = temporaryEnvelopeSchema.parse(reading.result);
            if (
              previous.ownerId !== this.owner ||
              previous.battleId !== battleId ||
              previous.deletedAt !== null ||
              previous.revision > envelope.revision ||
              (previous.revision === envelope.revision &&
                JSON.stringify(previous) !== JSON.stringify(envelope))
            )
              throw new Error("temporary cache changed");
          }
          // Persist confirmed lifecycle even after local expiry so retirement
          // can verify server authority against the shortened deadline.
          store.put(
            confirmed !== null &&
              (envelope.finishedAt !== null || envelope.deletedAt !== null)
              ? envelope
              : this.validate(envelope, battleId),
          );
        } catch {
          // Preserve incompatible bytes and a concurrent newer response.
          store.transaction.abort();
        }
      };
    });
    // A different connection may replace the committed cache before this
    // continuation runs. Do not publish the superseded server response.
    const current = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    if (JSON.stringify(current) !== JSON.stringify(envelope))
      throw new Error("temporary cache changed");
    if (confirmed !== null && (await this.retireExpiredBattle(battleId)))
      return null;
    // Expiry/logout during either commit must not publish an invalid snapshot.
    await this.assertNotQuarantined(battleId, envelope);
    return this.validate(envelope, battleId);
  }
  async assertNotQuarantined(battleId, expected) {
    const checkCache = async () => {
      const current = await this.transaction(
        "readonly",
        (store, result, tx) => {
          const snapshot = {};
          result(snapshot);
          const cached = store.get(battleId);
          const pending = tx.objectStore("outbox").get(battleId);
          cached.onsuccess = () => {
            snapshot.cached = cached.result;
          };
          pending.onsuccess = () => {
            snapshot.entry = pending.result;
          };
        },
        ["envelopes", "outbox"],
      );
      if (JSON.stringify(current.cached) !== JSON.stringify(expected))
        throw new Error("temporary cache changed");
      if (JSON.stringify(current.entry) !== JSON.stringify(entry))
        throw new Error("temporary outbox changed");
    };
    const entry = await this.pending(battleId);
    if (entry?.mutation?.operation !== "create") return checkCache();
    const entryHash = await fingerprint(entry);
    const record = await this.rejections.get(entryHash);
    if (this.closed) throw new Error("temporary database closed");
    if (
      entry.ownerId !== this.owner ||
      record?.entryHash !== entryHash ||
      record.battleId !== battleId ||
      !["ready", 400, 404, 409, 410, 422].includes(record.status)
    )
      throw new Error("temporary create quarantined");
    if (JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry))
      throw new Error("temporary outbox changed");
    await checkCache();
  }
  async read(battleId) {
    uuidSchema.parse(battleId);
    const cached = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    if (cached === undefined) return null;
    const envelope = this.validate(cached, battleId);
    const authority = await this.authority(battleId);
    this.validate(envelope, battleId);
    // Parsing canonicalizes field order. A changed revision, finish time or
    // payload invalidates this cached view; it never silently rewrites bytes.
    if (JSON.stringify(envelope) !== JSON.stringify(authority)) return null;
    // Another connection may commit a newer revision or tombstone while GET
    // is in flight. A delayed matching response cannot authorize that older
    // local snapshot. Recheck durable bytes without repairing or replacing them.
    const current = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    this.validate(envelope, battleId);
    if (JSON.stringify(current) !== JSON.stringify(cached)) return null;
    await this.assertNotQuarantined(battleId, cached);
    return this.validate(envelope, battleId);
  }
  // Only server-acknowledged metadata authorizes a new edit. Keep the exact
  // request and original lifetime until both acknowledgement and authority are
  // verified; an unknown network outcome must never rotate the mutation ID.
  validateCreate(entry, battleId) {
    if (this.closed) throw new Error("temporary database closed");
    const now = this.clock();
    if (
      entry.battleId !== battleId ||
      entry.ownerId !== this.owner ||
      !Number.isSafeInteger(entry.queuedAt) ||
      entry.queuedAt < 0 ||
      entry.queuedAt > now ||
      now >= entry.queuedAt + ABANDONMENT_MS
    )
      throw new Error("invalid temporary create");
    // Local timestamps bound retention only; they are never sent as authority.
    return assertTemporaryEnvelopeLive(
      {
        schemaVersion: 1,
        battleId,
        ownerId: this.owner,
        revision: 0,
        lastAcceptedEditAt: entry.queuedAt,
        finishedAt: null,
        deletedAt: null,
        payload: entry.mutation.payload,
      },
      this.owner,
      now,
    );
  }
  async enqueueCreate(battleId, payload) {
    uuidSchema.parse(battleId);
    const entry = {
      battleId,
      ownerId: this.owner,
      queuedAt: this.clock(),
      mutation: {
        schemaVersion: 1,
        operation: "create",
        baseRevision: 0,
        mutationId: crypto.randomUUID(),
        payload: structuredClone(payload),
      },
    };
    entry.mutation.payload = this.validateCreate(entry, battleId).payload;
    encodeMutation(entry.mutation);
    await this.rejections.put({
      battleId,
      entryHash: await fingerprint(entry),
      status: "ready",
    });
    await this.transaction(
      "readwrite",
      (_store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          try {
            this.validateCreate(entry, battleId);
            if (reading.result !== undefined)
              throw new Error("temporary mutation pending");
            outbox.put(entry);
          } catch {
            tx.abort();
          }
        };
      },
      ["envelopes", "outbox"],
    );
  }
  async enqueue(battleId, operation, payload, expected) {
    if (!["edit", "finish"].includes(operation))
      throw new TypeError("invalid temporary operation");
    payload = structuredClone(payload);
    // Pin the authority the user actually edited. A fresh GET must not rebase
    // an old draft onto another device's revision without a comparison.
    expected = this.validate(expected, battleId);
    const authority = await this.authority(battleId);
    if (JSON.stringify(authority) !== JSON.stringify(expected))
      throw new Error("temporary authority changed");
    this.validateWritable(authority, battleId);
    if (authority.revision >= Number.MAX_SAFE_INTEGER)
      throw new Error("temporary revision exhausted");
    const mutation = {
      schemaVersion: 1,
      operation,
      baseRevision: authority.revision,
      mutationId: crypto.randomUUID(),
      ...(operation === "edit"
        ? {
            payload: this.validate({ ...authority, payload }, battleId).payload,
          }
        : {}),
    };
    const entry = { battleId, authority, mutation };
    encodeMutation(mutation);
    await this.transaction(
      "readwrite",
      (_store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          try {
            // IDB may wait behind another tab's transaction. The 30-day
            // write deadline is stricter than the envelope's display expiry.
            this.validateWritable(authority, battleId);
            if (operation === "edit")
              this.validate(
                { ...authority, payload: mutation.payload },
                battleId,
              );
            if (reading.result !== undefined)
              throw new Error("temporary mutation pending");
            outbox.put(entry);
          } catch {
            tx.abort();
          }
        };
      },
      ["envelopes", "outbox"],
    );
  }
  async flush(battleId, { automatic = false } = {}) {
    uuidSchema.parse(battleId);
    const entry = await this.transaction(
      "readonly",
      (_store, result, tx) => {
        const reading = tx.objectStore("outbox").get(battleId);
        reading.onsuccess = () => result(reading.result);
      },
      ["envelopes", "outbox"],
    );
    if (entry === undefined) return;
    const creating = entry.mutation?.operation === "create";
    if (automatic || creating) {
      const entryHash = await fingerprint(entry);
      const rejected = await this.rejections.get(entryHash);
      if (this.closed) throw new Error("temporary database closed");
      // Rejections authorize stopping replay only, never withdrawal, adoption
      // or mutation. Bind the policy to all durable request bytes, not its ID.
      if (rejected !== undefined) {
        if (
          rejected?.battleId !== battleId ||
          !["ready", "unknown", 400, 404, 409, 410, 422].includes(
            rejected.status,
          ) ||
          rejected.entryHash !== entryHash
        )
          throw new Error("invalid temporary replay policy");
        if (rejected.status === "unknown")
          throw new Error("temporary create quarantined");
        if (automatic && rejected.status !== "ready") return;
      }
      if (creating && rejected === undefined)
        throw new Error("temporary create quarantined");
    }
    const baseline = creating
      ? this.validateCreate(entry, battleId)
      : this.validate(entry.authority, battleId);
    const mutation = entry.mutation;
    // Do not supplement or repair incompatible persisted requests.
    if (
      entry.battleId !== battleId ||
      mutation?.schemaVersion !== 1 ||
      !["create", "edit", "finish"].includes(mutation.operation) ||
      baseline.finishedAt !== null ||
      mutation.baseRevision !== baseline.revision ||
      !Number.isSafeInteger(mutation.baseRevision + 1) ||
      Object.keys(mutation).sort().join(",") !==
        (["create", "edit"].includes(mutation.operation)
          ? "baseRevision,mutationId,operation,payload,schemaVersion"
          : "baseRevision,mutationId,operation,schemaVersion")
    )
      throw new Error("invalid temporary outbox");
    uuidSchema.parse(mutation.mutationId);
    if (["create", "edit"].includes(mutation.operation))
      this.validate({ ...baseline, payload: mutation.payload }, battleId);
    // Persisted bytes are untrusted after reopen, just like a new edit. Check
    // the exact wire body before any authority request or mutation is sent.
    const body = encodeMutation(mutation);
    // Recheck authority even on replay. A stale local envelope cannot authorize
    // sending into a deleted/expired battle or while disconnected.
    if (!creating) await this.authority(battleId);
    // Authority and IDB reads can yield to explicit withdrawal or another
    // connection. A previously loaded request no longer authorizes a POST
    // after its durable entry has been removed or replaced.
    if (JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry))
      throw new Error("temporary outbox changed");
    if (creating) this.validateCreate(entry, battleId);
    else this.validate(baseline, battleId);
    // The authority GET can outlive the proposed payload's own expiry even
    // while the original envelope remains live. Never transmit that payload.
    if (mutation.operation === "edit")
      this.validate({ ...baseline, payload: mutation.payload }, battleId);
    // Commit a payload-free barrier before handing a create to the network.
    // A crash, malformed acknowledgement or lost response cannot then permit
    // replay after reopening. Only a definite rejection replaces this marker.
    if (creating) {
      if (
        !(await this.rejections.claimCreate(
          battleId,
          await fingerprint(entry),
          automatic,
        ))
      )
        throw new Error("temporary create quarantined");
      if (
        JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry)
      )
        throw new Error("temporary outbox changed");
      this.validateCreate(entry, battleId);
    }
    const response = await this.request(`/api/temporary/${battleId}/sync`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body,
      signal: this.abort.signal,
    });
    if ([401, 403].includes(response.status)) this.close();
    if ([400, 404, 409, 410, 422].includes(response.status)) {
      await this.rejections.put({
        battleId,
        entryHash: await fingerprint(entry),
        status: response.status,
      });
      if (this.closed) throw new Error("temporary database closed");
    }
    if (response.status === 409) {
      const failure = await response.json();
      if (failure?.code === "temporary_conflict")
        throw new TemporaryConflict(entry);
    }
    if (!response.ok) throw new Error("temporary sync unavailable");
    const ack = await response.json();
    if (
      ack?.id !== battleId ||
      ack.revision !== (creating ? 0 : mutation.baseRevision + 1)
    )
      throw new Error("invalid temporary acknowledgement");
    const authority = await this.authority(battleId);
    if (authority.revision < ack.revision)
      throw new Error("temporary acknowledgement not visible");
    await this.transaction(
      "readwrite",
      (store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          try {
            if (creating) this.validateCreate(entry, battleId);
            else this.validate(baseline, battleId);
            this.validate(authority, battleId);
            if (JSON.stringify(reading.result) !== JSON.stringify(entry))
              throw new Error("temporary outbox changed");
            // A concurrent refresh may already have committed newer authority.
            const cached = store.get(battleId);
            cached.onsuccess = () => {
              try {
                if (creating) this.validateCreate(entry, battleId);
                else this.validate(baseline, battleId);
                this.validate(authority, battleId);
                if (cached.result !== undefined) {
                  const previous = temporaryEnvelopeSchema.parse(cached.result);
                  if (
                    previous.ownerId !== this.owner ||
                    previous.battleId !== battleId ||
                    previous.deletedAt !== null ||
                    previous.revision > authority.revision ||
                    (previous.revision === authority.revision &&
                      JSON.stringify(previous) !== JSON.stringify(authority))
                  )
                    throw new Error("temporary cache changed");
                }
                store.put(authority);
                outbox.delete(battleId);
              } catch {
                tx.abort();
              }
            };
          } catch {
            tx.abort();
          }
        };
      },
      ["envelopes", "outbox"],
    );
    // An acknowledged request is already withdrawn. A different connection
    // may supersede its cache after commit; do not report stale sync success
    // or revive the acknowledged request when that final check fails.
    const saved = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    if (JSON.stringify(saved) !== JSON.stringify(authority))
      throw new Error("temporary cache changed");
    this.validate(authority, battleId);
  }
  async pending(battleId) {
    uuidSchema.parse(battleId);
    return this.transaction(
      "readonly",
      (_store, result, tx) => {
        const reading = tx.objectStore("outbox").get(battleId);
        reading.onsuccess = () => result(reading.result);
      },
      ["envelopes", "outbox"],
    );
  }
  cancelComparison() {
    this.comparisonGeneration = null;
    this.comparisons.clear();
  }
  async compareConflict(battleId) {
    // Replay first: a timeout or a changed GET revision is not proof that the
    // original request was rejected. An accepted replay clears normally.
    this.comparisons.clear();
    const generation = {};
    this.comparisonGeneration = generation;
    const entry = await this.pending(battleId);
    const cached = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    try {
      await this.flush(battleId);
      return null;
    } catch (error) {
      if (!(error instanceof TemporaryConflict)) throw error;
      // The first read and flush's read are separate transactions. Another
      // connection can replace A with B, receive B's rejection, then restore A.
      // A rejection only authorizes comparing the exact request transmitted.
      if (!error.matches(entry))
        throw new Error("temporary rejected request changed");
    }
    // A rejected create may adopt the existing battle, but can never become
    // an edit of that battle. Its local timestamp bounds retention only.
    if (
      !entry ||
      !["create", "edit", "finish"].includes(entry.mutation?.operation)
    )
      throw new Error("temporary conflict cannot be replaced");
    const creating = entry.mutation.operation === "create";
    const baseline = creating
      ? this.validateCreate(entry, battleId)
      : this.validate(entry.authority, battleId);
    const current = await this.authority(battleId);
    if (
      (!creating && current.revision <= baseline.revision) ||
      JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry)
    )
      throw new Error("temporary conflict changed");
    if (creating) this.validateCreate(entry, battleId);
    else this.validate(baseline, battleId);
    this.validate(current, battleId);
    if (entry.mutation.operation === "edit")
      this.validate({ ...baseline, payload: entry.mutation.payload }, battleId);
    const token = crypto.randomUUID();
    // Keep only fingerprints with the token. Closing the display must not
    // leave another raw temporary payload retained in this connection.
    const entryHash = await fingerprint(entry);
    const currentHash = await fingerprint(current);
    // Check both stores in one snapshot after hashing. A delayed GET cannot
    // reopen a view after another connection revokes its local authority.
    const snapshot = await this.transaction(
      "readonly",
      (store, result, tx) => {
        const value = {};
        result(value);
        const pending = tx.objectStore("outbox").get(battleId);
        const reading = store.get(battleId);
        pending.onsuccess = () => {
          value.entry = pending.result;
        };
        reading.onsuccess = () => {
          value.cached = reading.result;
        };
      },
      ["envelopes", "outbox"],
    );
    if (JSON.stringify(snapshot.entry) !== JSON.stringify(entry))
      throw new Error("temporary outbox changed");
    if (JSON.stringify(snapshot.cached) !== JSON.stringify(cached))
      throw new Error("temporary cache changed");
    if (snapshot.cached !== undefined) {
      const previous = temporaryEnvelopeSchema.parse(snapshot.cached);
      if (
        previous.ownerId !== this.owner ||
        previous.battleId !== battleId ||
        previous.deletedAt !== null ||
        previous.revision > current.revision ||
        (previous.revision === current.revision &&
          JSON.stringify(previous) !== JSON.stringify(current))
      )
        throw new Error("temporary cache changed");
    }
    if (creating) this.validateCreate(entry, battleId);
    else this.validate(baseline, battleId);
    this.validate(current, battleId);
    // Hashing yields to other work. The proposed payload can expire while
    // both server envelopes remain live; do not publish it with a new token.
    if (entry.mutation.operation === "edit")
      this.validate({ ...baseline, payload: entry.mutation.payload }, battleId);
    if (this.comparisonGeneration !== generation)
      throw new Error("temporary comparison changed");
    this.comparisons.set(battleId, { token, entryHash, currentHash });
    return structuredClone({
      token,
      baseline,
      current,
      operation: entry.mutation.operation,
      payload: entry.mutation.payload ?? null,
    });
  }
  // Confirm only an identity/hash, including incompatible or expired requests.
  // This never displays their private payload or treats a timeout as rejection.
  cancelDiscard() {
    this.discardGeneration = null;
    this.discards.clear();
  }
  async retirement(battleId) {
    uuidSchema.parse(battleId);
    if (this.closed) throw new Error("temporary database closed");
    const response = await this.request(
      `/api/temporary/${battleId}/retirement`,
      {
        credentials: "same-origin",
        cache: "no-store",
        signal: this.abort.signal,
      },
    );
    if ([401, 403].includes(response.status)) this.close();
    if (!response.ok) throw new Error("temporary retirement unavailable");
    const value = await response.json();
    if (
      this.closed ||
      value?.schemaVersion !== 1 ||
      Object.keys(value).sort().join() !==
        "battleId,ownerId,reason,revision,schemaVersion" ||
      value.battleId !== battleId ||
      value.ownerId !== this.owner ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0 ||
      !["expired", "deleted"].includes(value.reason)
    )
      throw new Error("invalid temporary retirement");
    return value;
  }
  // Only an exact rejected create may adopt a payload-free terminal authority.
  // A 404, an unknown POST outcome or the rejection ledger is insufficient.
  async prepareRetiredCreate(battleId) {
    this.cancelDiscard();
    const generation = {};
    this.discardGeneration = generation;
    const entry = await this.pending(battleId);
    if (entry?.mutation?.operation !== "create")
      throw new Error("temporary create required");
    try {
      await this.flush(battleId);
      return null;
    } catch (error) {
      if (!(error instanceof TemporaryConflict) || !error.matches(entry))
        throw error;
    }
    const retirement = await this.retirement(battleId);
    const cached = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    if (cached !== undefined) {
      const previous = temporaryEnvelopeSchema.parse(cached);
      if (
        previous.ownerId !== this.owner ||
        previous.battleId !== battleId ||
        previous.revision > retirement.revision
      )
        throw new Error("temporary cache changed");
    }
    const entryHash = await fingerprint(entry);
    const cachedHash = await fingerprint(cached);
    if (
      JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry) ||
      this.closed ||
      this.discardGeneration !== generation
    )
      throw new Error("temporary discard changed");
    this.validateCreate(entry, battleId);
    const token = crypto.randomUUID();
    this.discards.set(battleId, { token, entryHash, cachedHash, retirement });
    return { token, reason: retirement.reason };
  }
  async prepareDiscard(battleId) {
    this.discards.clear();
    const generation = {};
    this.discardGeneration = generation;
    const entry = await this.pending(battleId);
    if (entry === undefined) return null;
    if (entry.mutation?.operation === "create" && entry.ownerId !== this.owner)
      throw new Error("temporary owner changed");
    const entryHash = await fingerprint(entry);
    if (this.closed || this.discardGeneration !== generation)
      throw new Error("temporary discard changed");
    // Another connection can withdraw or replace the request while hashing.
    // Only offer confirmation for the request still present on this device.
    if (JSON.stringify(await this.pending(battleId)) !== JSON.stringify(entry))
      throw new Error("temporary outbox changed");
    if (this.closed || this.discardGeneration !== generation)
      throw new Error("temporary discard changed");
    const token = crypto.randomUUID();
    this.discards.set(battleId, { token, entryHash });
    return token;
  }
  // Explicitly stop replay on this device. Server state and acknowledged cache
  // are untouched: a request with an unknown outcome may already be accepted.
  async discardPending(battleId, token) {
    uuidSchema.parse(battleId);
    const confirmation = this.discards.get(battleId);
    if (!confirmation || confirmation.token !== token)
      throw new Error("temporary discard confirmation required");
    const entry = await this.pending(battleId);
    if (
      entry === undefined ||
      (await fingerprint(entry)) !== confirmation.entryHash
    )
      throw new Error("temporary outbox changed");
    let cached;
    if (confirmation.retirement) {
      if (
        JSON.stringify(await this.retirement(battleId)) !==
        JSON.stringify(confirmation.retirement)
      )
        throw new Error("temporary retirement changed");
      cached = await this.transaction("readonly", (store, result) => {
        const reading = store.get(battleId);
        reading.onsuccess = () => result(reading.result);
      });
      if ((await fingerprint(cached)) !== confirmation.cachedHash)
        throw new Error("temporary cache changed");
    }
    await this.transaction(
      "readwrite",
      (store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          if (
            this.discards.get(battleId) !== confirmation ||
            JSON.stringify(reading.result) !== JSON.stringify(entry)
          ) {
            tx.abort();
            return;
          }
          if (confirmation.retirement) {
            const readingCache = store.get(battleId);
            readingCache.onsuccess = () => {
              if (
                this.discards.get(battleId) !== confirmation ||
                JSON.stringify(readingCache.result) !== JSON.stringify(cached)
              ) {
                tx.abort();
                return;
              }
              // Cache and request retire atomically, only after confirmation.
              store.delete(battleId);
              outbox.delete(battleId);
            };
          } else outbox.delete(battleId);
        };
      },
      ["envelopes", "outbox"],
    );
    this.discards.delete(battleId);
    this.comparisons.delete(battleId);
    this.comparisonGeneration = null;
  }
  // Withdrawal requires a proven rejection and the exact compared authority.
  // Cache adoption and withdrawal commit together; no mutation is transmitted.
  async adoptConflict(battleId, token) {
    uuidSchema.parse(battleId);
    const comparison = this.comparisons.get(battleId);
    if (!comparison || comparison.token !== token)
      throw new Error("temporary comparison required");
    const entry = await this.pending(battleId);
    if ((await fingerprint(entry)) !== comparison.entryHash)
      throw new Error("temporary outbox changed");
    const current = await this.authority(battleId);
    if ((await fingerprint(current)) !== comparison.currentHash)
      throw new Error("temporary authority changed");
    const validate = () => {
      if (this.comparisons.get(battleId) !== comparison)
        throw new Error("temporary comparison changed");
      if (entry.mutation.operation === "create")
        this.validateCreate(entry, battleId);
      else this.validate(entry.authority, battleId);
      this.validate(current, battleId);
    };
    validate();
    await this.transaction(
      "readwrite",
      (store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          try {
            validate();
            if (JSON.stringify(reading.result) !== JSON.stringify(entry))
              throw new Error("temporary outbox changed");
            const cached = store.get(battleId);
            cached.onsuccess = () => {
              try {
                validate();
                if (cached.result !== undefined) {
                  const previous = temporaryEnvelopeSchema.parse(cached.result);
                  if (
                    previous.ownerId !== this.owner ||
                    previous.battleId !== battleId ||
                    previous.deletedAt !== null ||
                    previous.revision > current.revision ||
                    (previous.revision === current.revision &&
                      JSON.stringify(previous) !== JSON.stringify(current))
                  )
                    throw new Error("temporary cache changed");
                }
                store.put(current);
                outbox.delete(battleId);
              } catch {
                tx.abort();
              }
            };
          } catch {
            tx.abort();
          }
        };
      },
      ["envelopes", "outbox"],
    );
    this.comparisons.delete(battleId);
    // Withdrawal has committed, but another connection may already have
    // superseded the adopted cache. Do not report that older adoption as live.
    const saved = await this.transaction("readonly", (store, result) => {
      const reading = store.get(battleId);
      reading.onsuccess = () => result(reading.result);
    });
    if (JSON.stringify(saved) !== JSON.stringify(current))
      throw new Error("temporary cache changed");
    this.validate(current, battleId);
  }
  async resolveConflict(battleId, token) {
    uuidSchema.parse(battleId);
    const comparison = this.comparisons.get(battleId);
    if (!comparison || comparison.token !== token)
      throw new Error("temporary comparison required");
    const entry = await this.pending(battleId);
    if ((await fingerprint(entry)) !== comparison.entryHash)
      throw new Error("temporary outbox changed");
    if (entry.mutation.operation === "create")
      throw new Error("temporary create cannot be replaced");
    const current = await this.authority(battleId);
    if ((await fingerprint(current)) !== comparison.currentHash)
      throw new Error("temporary authority changed");
    const validateReplacement = () => {
      // A newer comparison revokes the user's earlier confirmation, including
      // while authority/hash reads or an IDB transaction were pending.
      if (this.comparisons.get(battleId) !== comparison)
        throw new Error("temporary comparison changed");
      this.validate(entry.authority, battleId);
      this.validateWritable(current, battleId);
      if (entry.mutation.operation === "edit")
        this.validate(
          { ...current, payload: entry.mutation.payload },
          battleId,
        );
    };
    validateReplacement();
    if (current.revision >= Number.MAX_SAFE_INTEGER)
      throw new Error("temporary revision exhausted");
    const replacement = {
      battleId,
      authority: current,
      mutation: {
        ...entry.mutation,
        mutationId: crypto.randomUUID(),
        baseRevision: current.revision,
      },
    };
    encodeMutation(replacement.mutation);
    await this.transaction(
      "readwrite",
      (store, _result, tx) => {
        const outbox = tx.objectStore("outbox");
        const reading = outbox.get(battleId);
        reading.onsuccess = () => {
          try {
            validateReplacement();
            if (JSON.stringify(reading.result) !== JSON.stringify(entry))
              throw new Error("temporary outbox changed");
            // Another tab may have revoked or advanced the cache after the
            // comparison. Inspect it in the same transaction as replacement.
            const cached = store.get(battleId);
            cached.onsuccess = () => {
              try {
                validateReplacement();
                if (cached.result !== undefined) {
                  const previous = temporaryEnvelopeSchema.parse(cached.result);
                  if (
                    previous.ownerId !== this.owner ||
                    previous.battleId !== battleId ||
                    previous.deletedAt !== null ||
                    previous.revision > current.revision ||
                    (previous.revision === current.revision &&
                      JSON.stringify(previous) !== JSON.stringify(current))
                  )
                    throw new Error("temporary cache changed");
                }
                outbox.put(replacement);
              } catch {
                tx.abort();
              }
            };
          } catch {
            tx.abort();
          }
        };
      },
      ["envelopes", "outbox"],
    );
    this.comparisons.delete(battleId);
    // Commit the new identity before transmission. Unknown outcomes retain
    // this replacement for ordinary exact-wire replay, never another rebase.
    await this.flush(battleId);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.comparisonGeneration = null;
    this.comparisons.clear();
    this.discardGeneration = null;
    this.discards.clear();
    this.abort.abort();
    this.rejections.close();
    for (const tx of this.transactions) tx.abort();
    this.transactions.clear();
    this.db.close();
  }
}

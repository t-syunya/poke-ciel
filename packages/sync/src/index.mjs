import {
  buildSchema,
  compatibleMutationSchema,
  migrateBuild,
  mutationSchema,
  revealedInfoSchema,
} from "../../domain/src/index.ts";

// This database has no authoritative battle lifetime. Retain old temporary
// bytes in place, but never expose, enqueue, acknowledge or send them through
// the long-term build queue. This also rejects malformed temporary payloads;
// validating only the old schema would let damaged records bypass quarantine.
function assertLongTermPayload(payload) {
  if (
    payload &&
    typeof payload === "object" &&
    ("pokemonId" in payload || "battleId" in payload)
  )
    throw new Error("temporary authority required");
}

function mutationSnapshot(entry) {
  return compatibleMutationSchema.parse(
    Object.fromEntries(
      [
        "schemaVersion",
        "resourceId",
        "baseRevision",
        "mutationId",
        "leaseToken",
        "payload",
      ].map((key) => [key, entry[key]]),
    ),
  );
}

// IDB also accepts values JSON would silently discard or coerce. Such values
// cannot prove that a malformed saved edit is still the caller's exact edit.
function rawJsonFingerprint(value) {
  const ancestors = new Set();
  function check(item) {
    if (item === null || typeof item === "string" || typeof item === "boolean")
      return;
    if (
      typeof item === "number" &&
      Number.isFinite(item) &&
      !Object.is(item, -0)
    )
      return;
    if (
      typeof item !== "object" ||
      ancestors.has(item) ||
      (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype)
    )
      throw new Error("non-JSON local payload");
    ancestors.add(item);
    // JSON ignores symbols and hidden properties and invokes getters. None of
    // these can establish equality with the original stored edit.
    for (const key of Reflect.ownKeys(item)) {
      if (Array.isArray(item) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (
        typeof key !== "string" ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, "value")
      )
        throw new Error("non-JSON local property");
    }
    if (Array.isArray(item)) {
      if (Object.keys(item).length !== item.length)
        throw new Error("non-JSON local array");
      for (let index = 0; index < item.length; index++) {
        if (!Object.hasOwn(item, index)) throw new Error("sparse local array");
        check(item[index]);
      }
    } else {
      for (const child of Object.values(item)) check(child);
    }
    ancestors.delete(item);
  }
  check(value);
  return JSON.stringify(value);
}

function payloadFingerprint(payload) {
  try {
    return JSON.stringify(buildSchema.parse(payload));
  } catch {
    try {
      return JSON.stringify(revealedInfoSchema.parse(payload));
    } catch {
      // Identical malformed edits must still reach the existing blocked path.
      return rawJsonFingerprint(payload);
    }
  }
}

function sameMutation(left, right) {
  if (
    left.mutationId !== right.mutationId ||
    left.baseRevision !== right.baseRevision ||
    left.leaseToken !== right.leaseToken
  )
    return false;
  try {
    // Parsing also canonicalizes object key order and rejects corrupt payloads.
    return (
      JSON.stringify(mutationSnapshot(left)) ===
      JSON.stringify(mutationSnapshot(right))
    );
  } catch {
    // An unchanged malformed JSON payload can still be marked blocked by flush.
    // Non-JSON/cyclic corruption is retained without writing over it.
    try {
      return (
        rawJsonFingerprint(left.payload) === rawJsonFingerprint(right.payload)
      );
    } catch {
      return false;
    }
  }
}

// Compare the queue snapshot reviewed by the caller under the IDB write lock.
export function sameOutboxEntry(stored, expected) {
  return Boolean(
    stored &&
      expected &&
      stored.schemaVersion === expected.schemaVersion &&
      stored.resourceId === expected.resourceId &&
      stored.status === expected.status &&
      stored.attempts === expected.attempts &&
      stored.nextAttemptAt === expected.nextAttemptAt &&
      sameMutation(stored, expected),
  );
}

// Each user has a separate database. The caller must close it on logout.
export function openLocal(owner, indexedDB = globalThis.indexedDB) {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new TypeError("owner required");
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`poke-ciel-v1:${owner}`, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore("state", { keyPath: "resourceId" });
      const outbox = request.result.createObjectStore("outbox", {
        keyPath: "mutationId",
      });
      // One outstanding revision per resource. Never guess a base revision for later edits.
      outbox.createIndex("resource", "resourceId", { unique: true });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("local database blocked"));
    };
    request.onsuccess = () => {
      // IndexedDB cannot cancel a blocked open. Its eventual connection still
      // needs closing after the caller has received the rejection.
      if (blocked) {
        request.result.close();
        return;
      }
      const store = new LocalStore(request.result);
      request.result.onversionchange = () => store.close();
      resolve(store);
    };
  });
}

export class LocalStore {
  constructor(db) {
    this.db = db;
    this.closed = false;
    this.transactions = new Set();
  }
  transact(mode, operation) {
    if (this.closed) return Promise.reject(new Error("local database closed"));
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(["state", "outbox"], mode);
      this.transactions.add(transaction);
      let result;
      transaction.oncomplete = () => {
        this.transactions.delete(transaction);
        resolve(result);
      };
      transaction.onerror = transaction.onabort = () => {
        this.transactions.delete(transaction);
        reject(transaction.error ?? new Error("transaction aborted"));
      };
      // A newer shell may have drained its outbox, leaving only incompatible
      // state. Check under the same lock before reading or changing the queue.
      const state = transaction.objectStore("state").getAll();
      state.onsuccess = () => {
        try {
          if (this.closed) throw new Error("local database closed");
          const states = state.result.map((row) => {
            assertLongTermPayload(row?.payload);
            if (row?.payload?.schemaVersion !== 0) return row;
            if (["pending", "conflict", "blocked"].includes(row.status)) {
              const payload = migrateBuild(row.payload);
              if (payload.id !== row.resourceId)
                throw new Error("incompatible local state identity");
              return row;
            }
            // Legacy payloads contain no remote revision. Only an explicit
            // saved acknowledgement can authorize a current in-memory view.
            // Never change a pending request under its idempotency key.
            if (
              row.status !== "synced" ||
              !Number.isSafeInteger(row.revision) ||
              row.revision < 0
            )
              throw new Error("unsafe legacy local state");
            return {
              ...row,
              payload: buildSchema.parse({
                ...migrateBuild(row.payload),
                revision: row.revision,
              }),
            };
          });
          for (const row of states) {
            if (
              !row ||
              (row.payload?.schemaVersion !== undefined &&
                row.payload.schemaVersion !== 1 &&
                row.payload.schemaVersion !== 0) ||
              !["synced", "pending", "conflict", "blocked"].includes(row.status)
            )
              throw new Error("incompatible local state");
            // A drained queue is not proof that its saved state is understood
            // by this release. Unlike pending corrupt edits, synced payloads
            // have no outbox entry that flush can validate and mark blocked.
            // Validate without migrating or rewriting the original bytes.
            if (row.status === "synced") {
              const payload = buildSchema.parse(row.payload);
              if (payload.id !== row.resourceId)
                throw new Error("incompatible local state identity");
              // Current settlements persist the acknowledgement twice. If a
              // row includes it, both copies must agree before a drained queue
              // can authorize an update. Older rows without the outer field
              // still carry the revision in their validated build payload.
              if (
                Object.hasOwn(row, "revision") &&
                row.revision !== payload.revision
              )
                throw new Error("incompatible local state revision");
            }
          }
          operation(
            transaction,
            (value) => {
              result = value;
            },
            states,
          );
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
    });
  }
  enqueue(input) {
    assertLongTermPayload(input?.payload);
    const mutation = mutationSchema.parse(input);
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.getAll();
      request.onsuccess = () => {
        // Logout may abort while this read is pending. A queued callback must
        // not issue writes against the aborted transaction or retain old edits.
        if (this.closed) return;
        // Check under the write lock: another release may have changed the
        // queue since the last flush. Never mix old edits into its format.
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
        } catch {
          tx.abort();
          return;
        }
        // add, not put: existing mutation IDs must never change their request.
        outbox.add({
          ...mutation,
          status: "pending",
          attempts: 0,
          nextAttemptAt: 0,
        });
        tx.objectStore("state").put({
          resourceId: mutation.resourceId,
          payload: mutation.payload,
          status: "pending",
        });
      };
    });
  }
  entries() {
    return this.transact("readonly", (tx, result, states) => {
      const request = tx.objectStore("outbox").getAll();
      request.onsuccess = () => {
        // Publication reads again after flush. Another shell can change the
        // queue in between; unknown statuses must not appear as zero pending
        // edits and allow a PWA update. Validate every reader under its lock.
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
        } catch {
          tx.abort();
          return;
        }
        result(request.result);
      };
    });
  }
  replaceConflict(mutationId, input, expected) {
    assertLongTermPayload(input?.payload);
    const mutation = mutationSchema.parse(input);
    // The state read and IDB write lock can wait behind another tab. Keep the
    // reviewed comparison independent of caller changes during that wait.
    expected = structuredClone(expected);
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.get(mutationId);
      request.onsuccess = () => {
        if (this.closed) return;
        const old = request.result;
        if (
          !sameOutboxEntry(old, expected) ||
          old?.status !== "conflict" ||
          old.schemaVersion !== mutation.schemaVersion ||
          old.resourceId !== mutation.resourceId ||
          old.mutationId === mutation.mutationId
        ) {
          tx.abort();
          return;
        }
        // Recheck the whole queue under the write lock: a newer shell may
        // have changed its format while the lease request was in flight.
        const queue = outbox.getAll();
        queue.onsuccess = () => {
          if (this.closed) return;
          try {
            assertCompatibleOutbox(queue.result);
            assertLocalCorrespondence(states, queue.result);
            // Lease acquisition can outlive changes to state alone. The
            // reviewed outbox must still represent the saved local edit.
            if (
              !states.some(
                (row) =>
                  row.resourceId === old.resourceId &&
                  row.status === old.status &&
                  payloadFingerprint(row.payload) ===
                    payloadFingerprint(old.payload),
              )
            )
              throw new Error("orphaned conflict state");
          } catch {
            tx.abort();
            return;
          }
          outbox.delete(mutationId);
          outbox.add({
            ...mutation,
            status: "pending",
            attempts: 0,
            nextAttemptAt: 0,
          });
          tx.objectStore("state").put({
            resourceId: mutation.resourceId,
            payload: mutation.payload,
            status: "pending",
          });
        };
      };
    });
  }
  settle(entry, outcome) {
    // Snapshot before opening the transaction, including the acknowledgement.
    // Otherwise caller-owned objects can change which mutation is removed or
    // which revision/status is persisted while the state read is pending.
    entry = structuredClone(entry);
    outcome = structuredClone(outcome);
    // A settlement is an acknowledgement, never a replacement mutation. Keep
    // caller-supplied fields from changing its identity/payload via the spreads
    // below, and never remove an outbox entry for an unrelated revision.
    if (
      !outcome ||
      !["synced", "pending", "conflict", "blocked"].includes(outcome.status) ||
      Object.keys(outcome).some(
        (key) =>
          ![
            "status",
            "revision",
            "httpStatus",
            "attempts",
            "nextAttemptAt",
          ].includes(key),
      ) ||
      ["attempts", "nextAttemptAt"].some(
        (key) =>
          (outcome.status === "pending" || Object.hasOwn(outcome, key)) &&
          (!Number.isSafeInteger(outcome[key]) || outcome[key] < 0),
      ) ||
      (Object.hasOwn(outcome, "httpStatus") &&
        (!Number.isInteger(outcome.httpStatus) ||
          outcome.httpStatus < 100 ||
          outcome.httpStatus > 599)) ||
      (outcome.status === "synced"
        ? !Number.isSafeInteger(entry.baseRevision) ||
          entry.baseRevision < 0 ||
          !Number.isSafeInteger(outcome.revision) ||
          outcome.revision !== entry.baseRevision + 1
        : Object.hasOwn(outcome, "revision"))
    )
      throw new TypeError("invalid local settlement");
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const state = tx.objectStore("state");
      // Compare inside the write transaction: another tab may have already
      // settled or replaced the mutation while this response was in flight.
      const current = outbox.get(entry.mutationId);
      current.onsuccess = () => {
        if (this.closed) return;
        const stored = current.result;
        if (!sameOutboxEntry(stored, entry)) return;
        // Another shell may have upgraded the queue during the network wait.
        // Validate under the write lock before changing either store.
        const request = outbox.getAll();
        request.onsuccess = () => {
          if (this.closed) return;
          try {
            assertCompatibleOutbox(request.result);
            assertLocalCorrespondence(states, request.result);
            // The outbox may still match after another release has replaced
            // or lost only its state. Never acknowledge by recreating that
            // state or overwriting an edit not represented by this response.
            if (
              !states.some(
                (row) =>
                  row.resourceId === entry.resourceId &&
                  row.status === entry.status &&
                  payloadFingerprint(row.payload) ===
                    payloadFingerprint(entry.payload),
              )
            )
              throw new Error("orphaned settlement state");
          } catch {
            tx.abort();
            return;
          }
          if (outcome.status === "synced") outbox.delete(entry.mutationId);
          else outbox.put({ ...entry, ...outcome });
          // Do not overwrite a later local edit with an older acknowledgement.
          const newer = request.result.some(
            (item) =>
              item.resourceId === entry.resourceId &&
              item.mutationId !== entry.mutationId,
          );
          if (!newer)
            state.put({
              resourceId: entry.resourceId,
              payload:
                outcome.status === "synced"
                  ? {
                      ...(entry.payload.schemaVersion === 0
                        ? migrateBuild(entry.payload)
                        : entry.payload),
                      revision: outcome.revision,
                    }
                  : entry.payload,
              ...outcome,
            });
        };
      };
    });
  }
  close() {
    this.closed = true;
    // IDBDatabase.close() alone lets existing transactions commit. Logout and
    // version changes must cancel work which still owns the previous session.
    for (const transaction of this.transactions) {
      try {
        transaction.abort();
      } catch {
        // A transaction may have committed before its completion event. Its
        // bytes are already durable; closing cannot undo that earlier commit.
      }
    }
    this.transactions.clear();
    this.db.close();
  }
}

function assertLocalCorrespondence(states, entries) {
  // An empty queue cannot certify that a pending/conflicting edit was
  // saved remotely. Older or interrupted clients may leave orphaned
  // state. Keep it intact and withhold both sending and update consent.
  for (const row of states) {
    if (
      row.status !== "synced" &&
      !entries.some(
        (entry) =>
          entry.resourceId === row.resourceId &&
          entry.status === row.status &&
          payloadFingerprint(entry.payload) === payloadFingerprint(row.payload),
      )
    )
      throw new Error("orphaned local state");
  }
  // The inverse matters too: an orphaned queue must not recreate or
  // overwrite state which this shell cannot associate with that edit.
  for (const entry of entries) {
    if (
      !states.some(
        (row) =>
          row.resourceId === entry.resourceId &&
          row.status === entry.status &&
          payloadFingerprint(row.payload) === payloadFingerprint(entry.payload),
      )
    )
      throw new Error("orphaned local outbox");
  }
}

const running = new WeakSet();
function retryTime(now) {
  const time = now();
  if (!Number.isSafeInteger(time) || time < 0)
    throw new TypeError("invalid local retry time");
  return time;
}
function assertCompatibleOutbox(entries) {
  for (const entry of entries) {
    assertLongTermPayload(entry?.payload);
    if (entry?.payload?.schemaVersion === 0) {
      try {
        mutationSnapshot(entry);
      } catch {
        throw new Error("incompatible local outbox");
      }
    }
    if (
      !entry ||
      entry.schemaVersion !== 1 ||
      // Payload versions evolve independently of the mutation envelope. An
      // older shell cannot mark a newer (or unmigrated older) payload blocked:
      // that would overwrite its state using a contract it does not understand.
      (entry.payload?.schemaVersion !== undefined &&
        entry.payload.schemaVersion !== 1 &&
        entry.payload.schemaVersion !== 0) ||
      !["pending", "conflict", "blocked"].includes(entry.status) ||
      !Number.isSafeInteger(entry.attempts) ||
      entry.attempts < 0 ||
      !Number.isSafeInteger(entry.nextAttemptAt) ||
      entry.nextAttemptAt < 0
    )
      throw new Error("incompatible local outbox");
  }
}
// One flush per store. A network failure retains the exact mutation and backs off.
export async function flush(store, send, now = Date.now, active = () => true) {
  if (running.has(store)) return;
  running.add(store);
  try {
    // Keep the entire batch independent of adapter-owned objects before the
    // first network wait. Otherwise later edits can change acknowledgement
    // expectations or even the request sent under an existing mutation ID.
    const entries = structuredClone(await store.entries());
    // An older shell must not rewrite a newer shell's queue format. Check the
    // entire snapshot before sending or settling even its first known entry.
    assertCompatibleOutbox(entries);
    for (const entry of entries) {
      if (!active()) break;
      if (entry.status !== "pending" || retryTime(now) < entry.nextAttemptAt)
        continue;
      let response;
      let mutation;
      try {
        mutation = mutationSnapshot(entry);
      } catch {
        await store.settle(entry, { status: "blocked", httpStatus: 400 });
        break;
      }
      try {
        response = await send(mutation);
      } catch {
        response = { status: 0 };
      }
      // A late acknowledgement from a logged-out session must not touch local DB.
      if (!active()) break;
      if (response.status === 200) {
        const result = await response.json().catch(() => null);
        // Reading the body is asynchronous too: logout can happen after the
        // headers arrive but before JSON completes. Never settle a sealed DB.
        if (!active()) break;
        if (
          result &&
          typeof result === "object" &&
          !Array.isArray(result) &&
          Object.keys(result).sort().join(",") === "resourceId,revision" &&
          result.resourceId === entry.resourceId &&
          Number.isSafeInteger(result.revision) &&
          result.revision === entry.baseRevision + 1
        ) {
          await store.settle(entry, {
            status: "synced",
            revision: result.revision,
          });
          continue;
        }
      }
      if ([400, 401, 403, 404, 409, 410].includes(response.status)) {
        await store.settle(entry, {
          status: response.status === 409 ? "conflict" : "blocked",
          httpStatus: response.status,
        });
      } else {
        // Saturate rather than persisting an unsafe integer that our next
        // compatibility check would reject, permanently stranding the queue.
        const attempts = Math.min(Number.MAX_SAFE_INTEGER, entry.attempts + 1);
        await store.settle(entry, {
          status: "pending",
          attempts,
          nextAttemptAt: Math.min(
            Number.MAX_SAFE_INTEGER,
            retryTime(now) +
              Math.min(60000, 1000 * 2 ** Math.min(attempts - 1, 6)),
          ),
        });
      }
      // Keep later changes for this resource local until the current result is resolved.
      break;
    }
  } finally {
    running.delete(store);
  }
}

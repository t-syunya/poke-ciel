import {
  buildSchema,
  managedResourceSchema as collectionResourceSchema,
  compatibleMutationSchema,
  longTermResourceSchema,
  migrateBuild,
  mutationSchema,
  revealedInfoSchema,
  uuidSchema,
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
  if ([2, 3].includes(entry.schemaVersion))
    return collectionOperationSnapshot(entry);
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

// A distinct envelope version makes older shells fail closed rather than
// sending collection lifecycle operations through the build edit endpoint.
function collectionOperationSnapshot(entry) {
  const payload = collectionResourceSchema.parse(entry.payload);
  if (
    ![2, 3].includes(entry.schemaVersion) ||
    (entry.schemaVersion === 3
      ? !["edit", "trash", "restore"].includes(entry.operation)
      : !["create", "trash", "restore"].includes(entry.operation)) ||
    (entry.operation === "create" && payload.revision !== 0) ||
    entry.resourceId !== payload.id ||
    entry.baseRevision !== payload.revision ||
    (entry.operation === "create" && entry.leaseToken !== null)
  )
    throw new TypeError("invalid local collection operation");
  return {
    schemaVersion: entry.schemaVersion,
    operation: entry.operation,
    resourceId: payload.id,
    baseRevision: payload.revision,
    mutationId: uuidSchema.parse(entry.mutationId),
    leaseToken:
      entry.operation === "create" ||
      (entry.schemaVersion === 3 && entry.leaseToken === null)
        ? null
        : uuidSchema.parse(entry.leaseToken),
    payload,
  };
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
    return JSON.stringify(longTermResourceSchema.parse(payload));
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
    left.schemaVersion !== right.schemaVersion ||
    left.operation !== right.operation ||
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
              !["synced", "trashed", "pending", "conflict", "blocked"].includes(
                row.status,
              )
            )
              throw new Error("incompatible local state");
            // A drained queue is not proof that its saved state is understood
            // by this release. Unlike pending corrupt edits, synced payloads
            // have no outbox entry that flush can validate and mark blocked.
            // Validate without migrating or rewriting the original bytes.
            if (["synced", "trashed"].includes(row.status)) {
              const payload = longTermResourceSchema.parse(row.payload);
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
    const mutation = [2, 3].includes(input?.schemaVersion)
      ? collectionOperationSnapshot(input)
      : mutationSchema.parse(input);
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
          if (
            request.result.some((row) => row.resourceId === mutation.resourceId)
          )
            throw new Error("local resource has unsynced request");
          if (
            mutation.schemaVersion === 2 &&
            mutation.operation === "create" &&
            states.some((row) => row.resourceId === mutation.resourceId)
          )
            throw new Error("local identity already exists");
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
          ...([2, 3].includes(mutation.schemaVersion)
            ? { operation: mutation.operation }
            : {}),
        });
      };
    });
  }
  // Store the capability before the first send, keeping retries identical
  // under the same mutation ID even after the browser restarts.
  prepareCollectionEdit(expected, leaseToken) {
    expected = structuredClone(expected);
    uuidSchema.parse(leaseToken);
    if (
      expected.schemaVersion !== 3 ||
      expected.leaseToken !== null ||
      expected.status !== "pending"
    )
      throw new TypeError("unprepared collection edit required");
    collectionOperationSnapshot(expected);
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.getAll();
      request.onsuccess = () => {
        if (this.closed) return;
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
          const current = request.result.find(
            (row) => row.mutationId === expected.mutationId,
          );
          if (!sameOutboxEntry(current, expected))
            throw new Error("local edit changed");
          outbox.put({ ...current, leaseToken });
        } catch {
          tx.abort();
        }
      };
    });
  }
  collectionEntries(kind) {
    if (!["individual", "box", "party", "battle"].includes(kind))
      throw new TypeError("invalid kind");
    return this.transact("readonly", (_tx, result, states) => {
      result(
        states
          .filter((row) => row.payload?.kind === kind)
          .map((row) => {
            const payload = collectionResourceSchema.parse(row.payload);
            if (payload.id !== row.resourceId)
              throw new Error("invalid local collection identity");
            return { resourceId: row.resourceId, status: row.status, payload };
          })
          .sort((left, right) =>
            left.resourceId.localeCompare(right.resourceId),
          ),
      );
    });
  }
  rememberBattle(input) {
    const payload = collectionResourceSchema.parse(input);
    if (payload.kind !== "battle") throw new TypeError("battle required");
    return this.transact("readwrite", (tx, result, states) => {
      const request = tx.objectStore("outbox").getAll();
      request.onsuccess = () => {
        if (this.closed) return;
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
          const existing = states.find((row) => row.resourceId === payload.id);
          if (
            request.result.some((row) => row.resourceId === payload.id) ||
            (existing &&
              (existing.status !== "synced" ||
                existing.payload.kind !== "battle"))
          )
            throw new Error(
              "Local battle must be reviewed before cloud restore",
            );
          // Resume an interrupted editor restore from the committed baseline.
          // Keep later server changes available for explicit comparison.
          if (existing) {
            result(collectionResourceSchema.parse(existing.payload));
            return;
          }
          result(payload);
          tx.objectStore("state").put({
            resourceId: payload.id,
            revision: payload.revision,
            payload,
            status: "synced",
          });
        } catch {
          tx.abort();
        }
      };
    });
  }
  reconcileRestoredCollection(server, expectedEntries, expectedLocal) {
    server = structuredClone(server);
    expectedEntries = structuredClone(expectedEntries);
    expectedLocal = structuredClone(expectedLocal);
    if (!Array.isArray(expectedEntries))
      throw new TypeError("expected outbox required");
    const payload = collectionResourceSchema.parse(server?.payload);
    if (
      server.resourceId !== payload.id ||
      server.revision !== payload.revision ||
      server.deleted !== false ||
      expectedEntries.some((entry) => entry.resourceId === payload.id) ||
      !expectedLocal ||
      typeof expectedLocal !== "object" ||
      expectedLocal.resourceId !== payload.id ||
      !["synced", "trashed"].includes(expectedLocal.status)
    )
      throw new Error("invalid restored collection");
    const localPayload = collectionResourceSchema.parse(expectedLocal.payload);
    if (localPayload.id !== payload.id || localPayload.kind !== payload.kind)
      throw new Error("invalid restored collection");
    return this.transact("readwrite", (tx, result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.getAll();
      request.onsuccess = () => {
        if (this.closed) return;
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
          if (
            request.result.some(
              (entry) =>
                !expectedEntries.some((expected) =>
                  sameOutboxEntry(entry, expected),
                ),
            )
          )
            throw new Error("local queue changed");
          const existing = states.find((row) => row.resourceId === payload.id);
          if (
            !existing ||
            existing.status !== expectedLocal.status ||
            existing.payload?.kind !== payload.kind ||
            payloadFingerprint(existing.payload) !==
              payloadFingerprint(localPayload)
          ) {
            result(false);
            return;
          }
          tx.objectStore("state").put({
            resourceId: payload.id,
            payload,
            status: "synced",
          });
          result(true);
        } catch {
          tx.abort();
        }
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
    const mutation = [2, 3].includes(input?.schemaVersion)
      ? collectionOperationSnapshot(input)
      : mutationSchema.parse(input);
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
          !["conflict", "blocked"].includes(old?.status) ||
          old.schemaVersion !== mutation.schemaVersion ||
          old.operation !== mutation.operation ||
          (old.resourceId !== mutation.resourceId &&
            old.operation !== "create") ||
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
            if (
              old.resourceId !== mutation.resourceId &&
              states.some((row) => row.resourceId === mutation.resourceId)
            )
              throw new Error("replacement identity already exists locally");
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
          if (old.resourceId !== mutation.resourceId)
            tx.objectStore("state").delete(old.resourceId);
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
            ...([2, 3].includes(mutation.schemaVersion)
              ? { operation: mutation.operation }
              : {}),
          });
        };
      };
    });
  }
  adoptConflict(expected, server, deleted, rescue = null) {
    expected = structuredClone(expected);
    server = structuredClone(server);
    if (server) {
      const payload = longTermResourceSchema.parse(server.payload);
      if (
        server.resourceId !== expected.resourceId ||
        payload.id !== expected.resourceId ||
        payload.revision !== server.revision ||
        payload.kind !== expected.payload.kind ||
        typeof deleted !== "boolean"
      )
        throw new Error("invalid server comparison");
    }
    const creation =
      rescue === null
        ? null
        : collectionOperationSnapshot({
            schemaVersion: 2,
            operation: "create",
            resourceId: rescue.id,
            mutationId: crypto.randomUUID(),
            baseRevision: 0,
            leaseToken: null,
            payload: rescue,
          });
    if (
      creation &&
      (creation.resourceId === expected.resourceId ||
        creation.payload.kind !== expected.payload.kind ||
        creation.payload.revision !== 0)
    )
      throw new Error("invalid rescue creation");
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.getAll();
      request.onsuccess = () => {
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
          const row = request.result.find(
            (e) => e.mutationId === expected.mutationId,
          );
          if (
            !sameOutboxEntry(row, expected) ||
            !["conflict", "blocked"].includes(row.status) ||
            (creation &&
              states.some((state) => state.resourceId === creation.resourceId))
          )
            throw new Error("conflict changed");
          outbox.delete(row.mutationId);
          const state = tx.objectStore("state");
          if (server)
            state.put({
              resourceId: row.resourceId,
              payload: server.payload,
              status: deleted ? "trashed" : "synced",
            });
          else state.delete(row.resourceId);
          if (creation) {
            outbox.add({
              ...creation,
              status: "pending",
              attempts: 0,
              nextAttemptAt: 0,
            });
            state.put({
              resourceId: creation.resourceId,
              payload: creation.payload,
              status: "pending",
              operation: "create",
            });
          }
        } catch {
          tx.abort();
        }
      };
    });
  }
  discardCreateConflict(expected) {
    expected = structuredClone(expected);
    return this.transact("readwrite", (tx, _result, states) => {
      const outbox = tx.objectStore("outbox");
      const request = outbox.getAll();
      request.onsuccess = () => {
        try {
          assertCompatibleOutbox(request.result);
          assertLocalCorrespondence(states, request.result);
          const row = request.result.find(
            (e) => e.mutationId === expected.mutationId,
          );
          if (
            !sameOutboxEntry(row, expected) ||
            !["conflict", "blocked"].includes(row.status) ||
            row.operation !== "create"
          )
            throw new Error("conflict changed");
          outbox.delete(row.mutationId);
          tx.objectStore("state").delete(row.resourceId);
        } catch {
          tx.abort();
        }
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
          outcome.revision !==
            (entry.operation === "create" ? 0 : entry.baseRevision + 1)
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
                      ...(entry.payload.kind === "individual"
                        ? {
                            build: {
                              ...entry.payload.build,
                              revision: outcome.revision,
                            },
                          }
                        : {}),
                    }
                  : entry.payload,
              ...outcome,
              ...(outcome.status === "synced" && entry.operation === "trash"
                ? { status: "trashed" }
                : {}),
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
      !["synced", "trashed"].includes(row.status) &&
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
    if ([2, 3].includes(entry?.schemaVersion)) {
      try {
        collectionOperationSnapshot(entry);
      } catch {
        throw new Error("incompatible local outbox");
      }
    }
    if (entry?.payload?.schemaVersion === 0) {
      try {
        mutationSnapshot(entry);
      } catch {
        throw new Error("incompatible local outbox");
      }
    }
    if (
      !entry ||
      ![1, 2, 3].includes(entry.schemaVersion) ||
      (entry.schemaVersion === 1 && Object.hasOwn(entry, "operation")) ||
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
export async function flush(
  store,
  send,
  now = Date.now,
  active = () => true,
  prepare = async (entry) => entry,
) {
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
    // UUID order is unrelated to reference dependencies. Restore/create
    // containers before members and parties; unlink edits precede trash.
    const order = (entry) => {
      const kind = ["box", "individual", "party"].indexOf(entry.payload?.kind);
      if (kind < 0) return 6;
      if (entry.operation === "restore") return kind;
      if (entry.operation === "create") return 3 + kind;
      if (entry.operation === "trash") return 9 - kind;
      return 6;
    };
    entries.sort((left, right) => order(left) - order(right));
    const acknowledged = new Set();
    for (let entry of entries) {
      if (!active()) break;
      if (entry.status !== "pending" || retryTime(now) < entry.nextAttemptAt)
        continue;
      // Validate references before traversing them or acquiring a lease.
      try {
        mutationSnapshot(entry);
      } catch {
        await store.settle(entry, { status: "blocked", httpStatus: 400 });
        break;
      }
      const references =
        entry.payload?.kind === "individual"
          ? [entry.payload.boxId]
          : entry.payload?.kind === "party"
            ? entry.payload.slots
            : entry.payload?.kind === "battle" && entry.operation === "create"
              ? [
                  entry.payload.partyId,
                  ...entry.payload.own.flatMap((member) =>
                    member ? [member.startBuild.id] : [],
                  ),
                ]
              : [];
      if (
        entry.operation !== "trash" &&
        references.some(
          (id) =>
            id &&
            entries.some(
              (dependency) =>
                dependency.resourceId === id &&
                ["create", "restore"].includes(dependency.operation) &&
                !acknowledged.has(dependency.mutationId),
            ),
        )
      )
        continue;
      let response;
      let mutation;
      try {
        const prepared = await prepare(entry);
        if (!active()) break;
        if (!prepared) continue;
        if (prepared.response) response = prepared.response;
        else {
          entry = prepared;
          if (entry.schemaVersion === 3 && entry.leaseToken === null) continue;
          try {
            mutation = mutationSnapshot(entry);
          } catch {
            await store.settle(entry, { status: "blocked", httpStatus: 400 });
            break;
          }
          response = await send(mutation);
        }
      } catch {
        response = { status: 0 };
      }
      // A late acknowledgement from a logged-out session must not touch local DB.
      if (!active()) break;
      if (response.status === (entry.operation === "create" ? 201 : 200)) {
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
          result.revision ===
            (entry.operation === "create" ? 0 : entry.baseRevision + 1)
        ) {
          await store.settle(entry, {
            status: "synced",
            revision: result.revision,
          });
          acknowledged.add(entry.mutationId);
          continue;
        }
      }
      if ([400, 401, 403, 404, 409, 410].includes(response.status)) {
        await store.settle(entry, {
          status:
            response.status === 409 ||
            (([2, 3].includes(entry.schemaVersion) ||
              ["individual", "box", "party", "battle"].includes(
                entry.payload?.kind,
              )) &&
              [404, 410].includes(response.status))
              ? "conflict"
              : "blocked",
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

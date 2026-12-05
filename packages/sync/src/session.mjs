import {
  assertTemporaryEnvelopeLive,
  buildSchema,
  migrateBuild,
  mutationSchema,
  uuidSchema,
} from "../../domain/src/index.ts";
import { flush, openLocal, sameOutboxEntry } from "./index.mjs";
import { openTemporaryLocal } from "./temporary-local.mjs";

// UI receives snapshots, never mutable references to the verified revision or
// persisted edit. Freeze nested payload fields as well as the outer envelope.
function snapshot(value) {
  const copy = structuredClone(value);
  function freeze(item) {
    if (item && typeof item === "object") {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
    return item;
  }
  return freeze(copy);
}

async function countTemporaryPending(owner) {
  const store = await openTemporaryLocal(owner);
  try {
    return await store.pendingCount();
  } finally {
    store.close();
  }
}

// Identity is always obtained from the server, never from a local owner selector.
// A disconnected user can retain local edits, but changing sessions hides them
// immediately. No private data is copied into the public shell cache.
export class SyncSession {
  constructor({
    request = globalThis.fetch.bind(globalThis),
    open = openLocal,
    openTemporary = openTemporaryLocal,
    openTemporaryMaintenance = openTemporary,
    temporaryPending = countTemporaryPending,
    notify = () => {},
    onUnsafe = () => {},
  } = {}) {
    this.request = request;
    this.open = open;
    this.openTemporary = openTemporary;
    this.openTemporaryMaintenance = openTemporaryMaintenance;
    this.temporaryPending = temporaryPending;
    this.temporary = null;
    this.temporaryOpening = null;
    this.notify = notify;
    this.onUnsafe = onUnsafe;
    this.generation = 0;
    this.store = null;
    this.owner = null;
    this.busy = false;
    this.syncing = Promise.resolve();
    this.editing = false;
    this.comparisons = new WeakMap();
    this.drafts = new WeakSet();
    this.draftLeases = new WeakMap();
    this.conflictLeases = new Map();
    this.abort = new AbortController();
  }
  hide() {
    this.generation++;
    this.abort.abort();
    this.abort = new AbortController();
    this.temporary?.close();
    this.temporary = null;
    this.temporaryOpening = null;
    this.store?.close();
    this.store = null;
    this.owner = null;
    this.comparisons = new WeakMap();
    this.drafts = new WeakSet();
    this.draftLeases = new WeakMap();
    this.conflictLeases.clear();
    this.notify({ status: "signed_out", pending: 0, conflicts: 0, blocked: 0 });
  }
  async publish() {
    const generation = this.generation;
    const entries = await this.store.entries();
    if (generation !== this.generation) return;
    const temporaryPending = await this.temporaryPending(this.owner);
    if (generation !== this.generation) return;
    if (!Number.isSafeInteger(temporaryPending) || temporaryPending < 0)
      throw new Error("invalid temporary pending count");
    this.notify({
      status: "ready",
      pending:
        entries.filter((e) => e.status === "pending").length + temporaryPending,
      conflicts: entries.filter((e) => e.status === "conflict").length,
      blocked: entries.filter((e) => e.status === "blocked").length,
    });
  }
  async tick() {
    if (this.busy || this.editing) return;
    this.busy = true;
    let finishSync;
    this.syncing = new Promise((resolve) => {
      finishSync = resolve;
    });
    const generation = this.generation;
    const signal = this.abort.signal;
    try {
      // Revoke the previous zero-pending publication before any network or
      // local write can make it stale. Keep the visible snapshot while checking.
      this.onUnsafe();
      const response = await this.request("/api/me", {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (generation !== this.generation) return;
      if ([401, 403].includes(response.status)) {
        this.hide();
        return;
      }
      if (!response.ok) throw new Error("identity unavailable");
      const identity = await response.json();
      if (generation !== this.generation) return;
      if (typeof identity?.id !== "string" || !identity.id)
        throw new Error("invalid identity");
      if (this.owner && this.owner !== identity.id) {
        this.hide();
        return; // New identity opens on the next tick, after private UI is cleared.
      }
      if (!this.store) {
        const store = await this.open(identity.id);
        if (generation !== this.generation) {
          store.close();
          return;
        }
        this.store = store;
        this.owner = identity.id;
      }
      await flush(
        this.store,
        async (mutation) => {
          const result = await this.request("/api/sync", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(mutation),
            signal,
          });
          if (generation !== this.generation) return result;
          if ([401, 403].includes(result.status)) this.hide();
          return result;
        },
        Date.now,
        () => generation === this.generation,
      );
      if (generation !== this.generation) return;
      const pending = await this.temporaryPending(this.owner);
      if (generation !== this.generation) return;
      if (!Number.isSafeInteger(pending) || pending < 0)
        throw new Error("invalid temporary pending count");
      if (pending > 0) {
        const store = await this.#temporaryStore();
        if (generation !== this.generation) return;
        await store.flushPending();
      } else if (this.temporary?.retireCached) {
        // Acknowledged caches still expire after their outbox becomes empty.
        // This pass never replays requests created concurrently in another tab.
        await this.temporary.retireCached();
      } else if (!this.temporary) {
        // Restarted sessions may have acknowledged caches but no outbox. Use
        // a short-lived connection so maintenance never owns the editing store.
        const store = await this.openTemporaryMaintenance(this.owner, {
          request: async (path, options) => {
            if (generation !== this.generation)
              throw new Error("session changed");
            const result = await this.request(path, { ...options, signal });
            if (generation !== this.generation)
              throw new Error("session changed");
            if ([401, 403].includes(result.status)) this.hide();
            return result;
          },
        });
        try {
          if (generation !== this.generation) return;
          await store.retireCached();
        } finally {
          store.close();
        }
      }
      if (generation === this.generation) await this.publish();
    } catch {
      if (generation === this.generation) this.notify({ status: "offline" });
    } finally {
      this.busy = false;
      finishSync();
    }
  }
  async enqueue(mutation) {
    return this.#withEdit(async () => {
      const generation = this.generation;
      if (!this.store) throw new Error("no verified local session");
      await this.store.enqueue(mutation);
      if (generation === this.generation) await this.publish();
    });
  }
  // A temporary cache belongs to one verified session generation. Late opens
  // close without attaching to a replacement identity; failed opens can retry.
  async loadTemporary(battleId) {
    uuidSchema.parse(battleId);
    const generation = this.generation;
    const owner = this.owner;
    const store = await this.#temporaryStore();
    const envelope = await store.refresh(battleId);
    if (generation !== this.generation) throw new Error("session changed");
    const value = assertTemporaryEnvelopeLive(envelope, owner, Date.now());
    if (value.battleId !== battleId)
      throw new Error("temporary identity mismatch");
    return snapshot(value);
  }
  async saveTemporary(
    battleId,
    operation,
    payload,
    expected,
    onPersisted = () => {},
  ) {
    uuidSchema.parse(battleId);
    // Snapshot before the first await, even while the database is opening.
    const input = structuredClone(payload);
    const baseline = structuredClone(expected);
    const generation = this.generation;
    while (this.busy) await this.syncing;
    if (generation !== this.generation) throw new Error("session changed");
    return this.#withEdit(async () => {
      const generation = this.generation;
      const store = await this.#temporaryStore();
      if (operation === "create") await store.enqueueCreate(battleId, input);
      else await store.enqueue(battleId, operation, input, baseline);
      onPersisted();
      if (generation !== this.generation) throw new Error("session changed");
      try {
        await store.flush(battleId);
      } catch (error) {
        // The durable outbox changed even when the network rejected the send.
        if (generation === this.generation) {
          try {
            await this.publish();
          } catch {
            if (generation === this.generation)
              this.notify({ status: "offline" });
          }
        }
        throw error;
      }
      if (generation !== this.generation) throw new Error("session changed");
    });
  }
  async retryTemporary(battleId) {
    uuidSchema.parse(battleId);
    return this.#withEdit(async () => {
      const generation = this.generation;
      const store = await this.#temporaryStore();
      // Retry uses the durable request; it must never enqueue a new key.
      await store.flush(battleId);
      if (generation !== this.generation) throw new Error("session changed");
    });
  }
  cancelTemporaryComparison() {
    this.comparisonCancellation = {};
    this.temporary?.cancelComparison();
  }
  async compareTemporaryConflict(battleId) {
    uuidSchema.parse(battleId);
    const generation = this.generation;
    const cancellation = this.comparisonCancellation;
    let comparison = null;
    await this.#withEdit(async () => {
      const store = await this.#temporaryStore();
      if (cancellation !== this.comparisonCancellation)
        throw new Error("temporary comparison cancelled");
      comparison = await store.compareConflict(battleId);
      if (cancellation !== this.comparisonCancellation)
        throw new Error("temporary comparison cancelled");
      if (generation !== this.generation) throw new Error("session changed");
    });
    if (generation !== this.generation) throw new Error("session changed");
    return snapshot(comparison);
  }
  async resolveTemporaryConflict(battleId, token) {
    uuidSchema.parse(battleId);
    return this.#withEdit(async () => {
      const generation = this.generation;
      const store = await this.#temporaryStore();
      await store.resolveConflict(battleId, token);
      if (generation !== this.generation) throw new Error("session changed");
    });
  }
  async adoptTemporaryConflict(battleId, token) {
    uuidSchema.parse(battleId);
    return this.#withEdit(async () => {
      const generation = this.generation;
      const store = await this.#temporaryStore();
      await store.adoptConflict(battleId, token);
      if (generation !== this.generation) throw new Error("session changed");
    });
  }
  cancelTemporaryDiscard() {
    this.discardCancellation = {};
    this.temporary?.cancelDiscard();
  }
  async prepareTemporaryDiscard(battleId) {
    uuidSchema.parse(battleId);
    const generation = this.generation;
    const cancellation = this.discardCancellation;
    let token = null;
    await this.#withEdit(async () => {
      const store = await this.#temporaryStore();
      if (cancellation !== this.discardCancellation)
        throw new Error("temporary discard cancelled");
      token = await store.prepareDiscard(battleId);
      if (cancellation !== this.discardCancellation)
        throw new Error("temporary discard cancelled");
      if (generation !== this.generation) throw new Error("session changed");
    }, false);
    if (generation !== this.generation) throw new Error("session changed");
    return token;
  }
  async prepareRetiredTemporaryCreate(battleId) {
    uuidSchema.parse(battleId);
    const generation = this.generation;
    const cancellation = this.discardCancellation;
    let confirmation;
    await this.#withEdit(async () => {
      const store = await this.#temporaryStore();
      if (cancellation !== this.discardCancellation)
        throw new Error("temporary discard cancelled");
      confirmation = await store.prepareRetiredCreate(battleId);
      if (
        generation !== this.generation ||
        cancellation !== this.discardCancellation
      )
        throw new Error("temporary discard cancelled");
    }, false);
    if (generation !== this.generation) throw new Error("session changed");
    return snapshot(confirmation);
  }
  async discardTemporaryPending(battleId, token) {
    uuidSchema.parse(battleId);
    return this.#withEdit(async () => {
      const generation = this.generation;
      const store = await this.#temporaryStore();
      await store.discardPending(battleId, token);
      if (generation !== this.generation) throw new Error("session changed");
    }, false);
  }
  async #temporaryStore() {
    if (!this.store || !this.owner) throw new Error("session unavailable");
    const generation = this.generation;
    const owner = this.owner;
    if (!this.temporaryOpening) {
      const signal = this.abort.signal;
      const opening = (async () => {
        const store = await this.openTemporary(owner, {
          request: async (path, options) => {
            if (generation !== this.generation)
              throw new Error("session changed");
            const response = await this.request(path, { ...options, signal });
            if (generation !== this.generation)
              throw new Error("session changed");
            if ([401, 403].includes(response.status)) this.hide();
            return response;
          },
        });
        if (generation !== this.generation) {
          store.close();
          throw new Error("session changed");
        }
        this.temporary = store;
        return store;
      })();
      this.temporaryOpening = opening;
      void opening.catch(() => {
        if (this.temporaryOpening === opening) this.temporaryOpening = null;
      });
    }
    const store = await this.temporaryOpening;
    if (generation !== this.generation) throw new Error("session changed");
    return store;
  }
  async loadBuild(resourceId) {
    uuidSchema.parse(resourceId);
    if (!this.store) throw new Error("session unavailable");
    const generation = this.generation;
    const response = await this.request(`/api/resources/${resourceId}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: this.abort.signal,
    });
    if (generation !== this.generation) throw new Error("session changed");
    if ([401, 403].includes(response.status)) this.hide();
    if (!response.ok) throw new Error("resource unavailable");
    const server = await response.json();
    const payload = buildSchema.parse(server.payload);
    if (
      generation !== this.generation ||
      server.resourceId !== resourceId ||
      payload.id !== resourceId ||
      payload.revision !== server.revision
    )
      throw new Error("stale build");
    const draft = snapshot({
      resourceId,
      revision: server.revision,
      payload,
    });
    this.drafts.add(draft);
    return draft;
  }
  async saveBuild(draft, input) {
    return this.#withEdit(() => this.#saveDraft(draft, input));
  }
  // Lease acquisition and local persistence are one editing operation. A second
  // click or timer must not rotate the token before the first outbox write.
  async #withEdit(operation, refresh = true) {
    if (this.editing || this.busy) throw new Error("edit in progress");
    const generation = this.generation;
    this.editing = true;
    try {
      this.onUnsafe();
      await operation();
    } finally {
      this.editing = false;
    }
    if (refresh && generation === this.generation) await this.tick();
  }
  async #saveDraft(draft, input) {
    if (!this.store || this.busy || !this.drafts.has(draft))
      throw new Error("verified build required");
    const payload = buildSchema.parse(input);
    if (payload.id !== draft.resourceId || payload.revision !== draft.revision)
      throw new Error("build identity changed");
    const generation = this.generation;
    const store = this.store;
    const response = await this.request(
      `/api/resources/${draft.resourceId}/lease`,
      {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousToken: this.draftLeases.get(draft) ?? null,
        }),
        signal: this.abort.signal,
      },
    );
    if (generation !== this.generation) throw new Error("session changed");
    if ([401, 403].includes(response.status)) this.hide();
    if (!response.ok) throw new Error("lease unavailable");
    const lease = await response.json();
    if (generation !== this.generation) throw new Error("session changed");
    // A failed IndexedDB commit leaves the server lease active. Retain its
    // token so an explicit retry can renew our lease instead of colliding with
    // it. Keep this capability private and discard it with the verified draft.
    const leaseToken = uuidSchema.parse(lease.token);
    this.draftLeases.set(draft, leaseToken);
    await store.enqueue({
      schemaVersion: 1,
      resourceId: draft.resourceId,
      baseRevision: draft.revision,
      mutationId: crypto.randomUUID(),
      leaseToken,
      payload,
    });
    this.drafts.delete(draft);
    this.draftLeases.delete(draft);
    if (generation === this.generation) {
      try {
        await this.publish();
      } catch {
        // Persistence succeeded. The next tick retries publication; the editor
        // must close this consumed draft without creating another mutation.
      }
    }
  }
  async conflicts() {
    if (!this.store) throw new Error("no verified local session");
    const generation = this.generation;
    const entries = await this.store.entries();
    if (generation !== this.generation) throw new Error("session changed");
    const comparisons = [];
    // Capture every row before the first network wait. An adapter may return
    // shared objects; another edit must not change either this comparison or
    // later rows while earlier server responses are still being read.
    for (const entry of entries
      .filter((e) => e.status === "conflict")
      .map(snapshot)) {
      if (generation !== this.generation) throw new Error("session changed");
      const response = await this.request(
        `/api/resources/${entry.resourceId}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: this.abort.signal,
        },
      );
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      if (!response.ok) throw new Error("resource unavailable");
      const server = await response.json();
      // Validate both identity and revision before displaying or rebasing.
      mutationSchema.parse({
        schemaVersion: 1,
        resourceId: entry.resourceId,
        mutationId: entry.mutationId,
        leaseToken: entry.leaseToken,
        baseRevision: server.revision,
        payload: server.payload,
      });
      if (
        generation !== this.generation ||
        server.resourceId !== entry.resourceId ||
        (server.payload.id ?? server.payload.pokemonId) !== entry.resourceId ||
        server.payload.revision !== server.revision
      )
        throw new Error("stale comparison");
      const comparison = snapshot({
        mutationId: entry.mutationId,
        local: entry.payload,
        server,
      });
      this.comparisons.set(comparison, snapshot(entry));
      comparisons.push(comparison);
    }
    return comparisons;
  }
  async retryConflict(comparison) {
    return this.#withEdit(() => this.#replaceComparison(comparison));
  }
  async #replaceComparison(comparison) {
    if (!this.store || this.busy) throw new Error("session unavailable");
    if (!this.comparisons.has(comparison))
      throw new Error("comparison required");
    const generation = this.generation;
    const store = this.store;
    const entry = (await store.entries()).find(
      (e) => e.mutationId === comparison.mutationId && e.status === "conflict",
    );
    if (generation !== this.generation) throw new Error("session changed");
    const expected = this.comparisons.get(comparison);
    if (!sameOutboxEntry(entry, expected)) throw new Error("conflict changed");
    // Adapter-owned rows can change during either response await. Only the
    // reviewed snapshot may identify the lease, replacement and retry token.
    const response = await this.request(
      `/api/resources/${expected.resourceId}/lease`,
      {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousToken:
            this.conflictLeases.get(expected.mutationId) ?? expected.leaseToken,
        }),
        signal: this.abort.signal,
      },
    );
    if (generation !== this.generation) throw new Error("session changed");
    if ([401, 403].includes(response.status)) this.hide();
    if (!response.ok) throw new Error("lease unavailable");
    const lease = await response.json();
    if (generation !== this.generation) throw new Error("session changed");
    // Keep the renewed capability if the local transaction fails. A freshly
    // loaded comparison must also be able to retry the same persisted conflict.
    const leaseToken = uuidSchema.parse(lease.token);
    this.conflictLeases.set(expected.mutationId, leaseToken);
    await store.replaceConflict(
      expected.mutationId,
      {
        schemaVersion: 1,
        resourceId: expected.resourceId,
        baseRevision: comparison.server.revision,
        mutationId: crypto.randomUUID(),
        leaseToken,
        payload: {
          ...(expected.payload.schemaVersion === 0
            ? migrateBuild(expected.payload)
            : expected.payload),
          revision: comparison.server.revision,
        },
      },
      expected,
    );
    this.comparisons.delete(comparison);
    this.conflictLeases.delete(expected.mutationId);
    if (generation === this.generation) {
      await this.publish();
    }
  }
}

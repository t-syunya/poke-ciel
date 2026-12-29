import { battleSchema } from "../../domain/src/battle.ts";
import { battleStartFingerprint } from "../../domain/src/battle-editor.ts";
import {
  assertTemporaryEnvelopeLive,
  buildSchema,
  managedResourceSchema as collectionResourceSchema,
  contextSchema,
  longTermResourceSchema,
  migrateBuild,
  mutationSchema,
  showdownIdSchema,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../domain/src/index.ts";
import { parseHistoryJson } from "../../history/src/import-json.ts";
import { searchHistory } from "../../history/src/search.ts";
import { catalogResponse, openCatalog } from "../../master/src/browser.mjs";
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

function unknownHistoryImportResult(message, cause) {
  const error =
    cause === undefined ? new Error(message) : new Error(message, { cause });
  error.name = "HistoryImportOutcomeUnknownError";
  return error;
}

function collectionRevisionConflict() {
  const error = new Error("resource revision changed");
  error.name = "CollectionConflictError";
  return error;
}

function collectionExpired() {
  const error = new Error("collection expired");
  error.name = "CollectionExpiredError";
  return error;
}

// Include the UUID lease that offline edits acquire before transmission.
function checkedMutation(mutation) {
  let wire = mutation;
  if (mutation.schemaVersion === 3) {
    const { operation, ...edit } = mutation;
    wire =
      operation === "edit"
        ? {
            ...edit,
            schemaVersion: 1,
            leaseToken:
              mutation.leaseToken ?? "00000000-0000-0000-0000-000000000000",
          }
        : { ...mutation, schemaVersion: 2 };
  }
  const body =
    wire.schemaVersion === 2
      ? wire.operation === "create"
        ? wire.payload
        : {
            mutationId: wire.mutationId,
            baseRevision: wire.baseRevision,
            leaseToken: wire.leaseToken,
          }
      : wire;
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 64 * 1024)
    throw new RangeError(
      "保存内容が64KiBを超えています。内容を短くしてください。",
    );
  return mutation;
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
    openMaster = openCatalog,
    openTemporary = openTemporaryLocal,
    openTemporaryMaintenance = openTemporary,
    temporaryPending = countTemporaryPending,
    calculationStorage = () => globalThis.localStorage,
    notify = () => {},
    onUnsafe = () => {},
  } = {}) {
    this.calculationStorage = calculationStorage;
    this.request = request;
    this.open = open;
    this.openMaster = openMaster;
    this.catalog = null;
    this.catalogOpening = null;
    this.catalogWrites = Promise.resolve();
    this.catalogLatest = 0;
    this.catalogLatestSaved = 0;
    this.openTemporary = openTemporary;
    this.openTemporaryMaintenance = openTemporaryMaintenance;
    this.temporaryPending = temporaryPending;
    this.temporary = null;
    this.temporaryOpening = null;
    this.notify = notify;
    this.onUnsafe = onUnsafe;
    this.generation = 0;
    this.publicationGeneration = 0;
    this.store = null;
    this.owner = null;
    this.busy = false;
    this.connectionStatus = "offline";
    this.syncing = Promise.resolve();
    this.editing = false;
    this.comparisons = new WeakMap();
    this.drafts = new WeakSet();
    this.draftLeases = new WeakMap();
    this.conflictLeases = new Map();
    this.lifecycleLeases = new Map();
    this.abort = new AbortController();
  }
  hide() {
    this.connectionStatus = "signed_out";
    this.generation++;
    this.abort.abort();
    this.abort = new AbortController();
    this.temporary?.close();
    this.catalog?.close();
    this.catalog = null;
    this.catalogOpening = null;
    this.catalogWrites = Promise.resolve();
    this.catalogLatest = 0;
    this.catalogLatestSaved = 0;
    this.temporary = null;
    this.temporaryOpening = null;
    this.store?.close();
    this.store = null;
    this.owner = null;
    this.comparisons = new WeakMap();
    this.drafts = new WeakSet();
    this.draftLeases = new WeakMap();
    this.conflictLeases.clear();
    this.lifecycleLeases.clear();
    this.notify({ status: "signed_out", pending: 0, conflicts: 0, blocked: 0 });
  }
  // Virtual calculations stay outside the resource outbox. Owner identity
  // comes from the verified session. Synchronous writes cannot outlive logout.
  listCalculationDraftVersions() {
    if (!this.owner || !this.store) throw new Error("session unavailable");
    const storage = this.calculationStorage();
    const versions = new Set();
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      try {
        const parts = JSON.parse(key);
        if (
          Array.isArray(parts) &&
          parts.length === 3 &&
          parts[0] === "poke-ciel-calculation-v1" &&
          parts[1] === this.owner &&
          this.loadCalculationDraft(parts[2])
        )
          versions.add(parts[2]);
      } catch {
        // Unrelated or damaged entries must not hide other saved drafts.
      }
    }
    return [...versions].sort();
  }
  loadCalculationDraft(dataVersion) {
    if (!this.owner || !this.store) throw new Error("session unavailable");
    if (
      typeof dataVersion !== "string" ||
      !dataVersion ||
      dataVersion.length > 256
    )
      throw new Error("invalid data version");
    const key = JSON.stringify([
      "poke-ciel-calculation-v1",
      this.owner,
      dataVersion,
    ]);
    const raw = this.calculationStorage().getItem(key);
    if (raw === null) return null;
    if (raw.length > 32768) throw new Error("invalid calculation draft");
    const value = this.#calculationDraft(JSON.parse(raw));
    if (value.context.versions.dataVersion !== dataVersion)
      throw new Error("calculation version mismatch");
    return snapshot(value);
  }
  saveCalculationDraft(input) {
    if (!this.owner || !this.store) throw new Error("session unavailable");
    const value = this.#calculationDraft(input);
    const key = JSON.stringify([
      "poke-ciel-calculation-v1",
      this.owner,
      value.context.versions.dataVersion,
    ]);
    const raw = JSON.stringify(value);
    if (raw.length > 32768) throw new Error("invalid calculation draft");
    this.calculationStorage().setItem(key, raw);
  }
  #calculationDraft(input) {
    if (
      !input ||
      input.schemaVersion !== 1 ||
      Object.keys(input).sort().join() !==
        "context,defenderMoveId,schemaVersion"
    )
      throw new Error("invalid calculation draft");
    const context = contextSchema.parse(input.context);
    if (context.versions.dataVersion.length > 256)
      throw new Error("invalid data version");
    if (context.critical !== false)
      throw new Error("invalid calculation draft");
    const defenderMoveId =
      input.defenderMoveId === ""
        ? ""
        : showdownIdSchema.parse(input.defenderMoveId);
    return { schemaVersion: 1, context, defenderMoveId };
  }
  async publish() {
    const publicationGeneration = ++this.publicationGeneration;
    const generation = this.generation;
    const entries = await this.store.entries();
    if (generation !== this.generation) return;
    const temporaryPending = await this.temporaryPending(this.owner);
    if (generation !== this.generation) return;
    if (publicationGeneration !== this.publicationGeneration) return;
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
          if (mutation.schemaVersion === 3) {
            if (mutation.operation === "edit") {
              const { operation: _operation, ...edit } = mutation;
              mutation = { ...edit, schemaVersion: 1 };
            } else mutation = { ...mutation, schemaVersion: 2 };
          }
          const result = await this.request(
            mutation.schemaVersion === 2
              ? mutation.operation === "create"
                ? "/api/resources"
                : `/api/resources/${mutation.resourceId}/${mutation.operation}`
              : "/api/sync",
            {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(
                mutation.schemaVersion === 2
                  ? mutation.operation === "create"
                    ? mutation.payload
                    : {
                        mutationId: mutation.mutationId,
                        baseRevision: mutation.baseRevision,
                        leaseToken: mutation.leaseToken,
                      }
                  : mutation,
              ),
              signal,
            },
          );
          if (generation !== this.generation) return result;
          if ([401, 403].includes(result.status)) this.hide();
          // POST has no idempotency key. A lost creation response retries the
          // same ID, then accepts only an exact revision-zero resource read
          // through the current owner's authenticated endpoint. Never replace
          // an existing resource, generate another ID, or infer success from 409.
          if (mutation.operation === "create" && result.status === 409) {
            const existing = await this.request(
              `/api/resources/${mutation.resourceId}`,
              {
                credentials: "same-origin",
                cache: "no-store",
                signal,
              },
            );
            if (generation !== this.generation) return existing;
            if ([401, 403].includes(existing.status)) this.hide();
            if ([401, 403, 410].includes(existing.status)) return existing;
            if (existing.status === 404) return result;
            if (!existing.ok)
              throw new Error("creation reconciliation unavailable");
            const saved = await existing.json();
            if (generation !== this.generation)
              throw new Error("session changed");
            const payload = longTermResourceSchema.parse(saved.payload);
            if (
              saved.resourceId === mutation.resourceId &&
              saved.revision === 0 &&
              JSON.stringify(payload) === JSON.stringify(mutation.payload)
            )
              return Response.json(
                { resourceId: mutation.resourceId, revision: 0 },
                { status: 201 },
              );
          }
          return result;
        },
        Date.now,
        () => generation === this.generation,
        async (entry) => {
          if (entry.schemaVersion !== 3 || entry.leaseToken !== null)
            return entry;
          // Flush has checked dependencies and retry time. Prepare only this
          // request, reusing any token another tab persisted under the lock.
          return globalThis.navigator.locks.request(
            JSON.stringify([
              "poke-ciel-outbox-lease",
              this.owner,
              entry.resourceId,
            ]),
            { signal },
            async () => {
              if (generation !== this.generation) return;
              const current = (await this.store.entries()).find(
                (row) => row.mutationId === entry.mutationId,
              );
              if (generation !== this.generation) return;
              if (!sameOutboxEntry(current, entry)) {
                if (
                  current?.leaseToken != null &&
                  sameOutboxEntry({ ...current, leaseToken: null }, entry)
                )
                  return current;
                return null;
              }
              const lease = await this.request(
                `/api/resources/${entry.resourceId}/lease`,
                {
                  method: "POST",
                  credentials: "same-origin",
                  cache: "no-store",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    previousToken:
                      this.lifecycleLeases.get(entry.resourceId) ?? null,
                  }),
                  signal,
                },
              );
              if (generation !== this.generation) return;
              if ([401, 403].includes(lease.status)) {
                this.hide();
                return;
              }
              if (!lease.ok) {
                if ([404, 409, 410].includes(lease.status)) {
                  return { response: lease };
                }
                throw new Error("lease unavailable");
              }
              const token = uuidSchema.parse((await lease.json()).token);
              if (generation !== this.generation) return;
              this.lifecycleLeases.set(entry.resourceId, token);
              await this.store.prepareCollectionEdit(entry, token);
              return { ...entry, leaseToken: token };
            },
          );
        },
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
      if (generation === this.generation) {
        this.connectionStatus = "ready";
        await this.publish();
      }
    } catch {
      if (generation === this.generation) {
        this.connectionStatus = "offline";
        this.notify({ status: "offline" });
      }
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
  async loadCatalog(version = null) {
    if (
      version !== null &&
      (typeof version !== "string" || !/^[a-z0-9-]{1,64}$/.test(version))
    )
      throw new TypeError("invalid data version");
    if (!this.owner || !this.store) throw new Error("session unavailable");
    const generation = this.generation;
    const latest = version === null ? ++this.catalogLatest : null;
    if (!this.catalogOpening) {
      const opening = this.openMaster(this.owner).then((store) => {
        if (generation !== this.generation) {
          store.close();
          throw new Error("session changed");
        }
        this.catalog = store;
        return store;
      });
      this.catalogOpening = opening;
      void opening.catch(() => {
        if (this.catalogOpening === opening) this.catalogOpening = null;
      });
    }
    const store = await this.catalogOpening;
    if (generation !== this.generation) throw new Error("session changed");
    let response;
    try {
      response = await this.request(
        version === null ? "/api/catalog" : `/api/catalog/${version}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: this.abort.signal,
        },
      );
    } catch {
      if (generation !== this.generation) throw new Error("session changed");
    }
    if (generation !== this.generation) throw new Error("session changed");
    if (response && [401, 403].includes(response.status)) {
      this.hide();
      throw new Error("session unavailable");
    }
    if (!response || response.status === 503) {
      const saved = await store.read(version);
      if (generation !== this.generation) throw new Error("session changed");
      if (!saved) throw new Error("catalog unavailable");
      return snapshot({ status: "stale", ...saved });
    }
    const value = await catalogResponse(response, version);
    if (generation !== this.generation) throw new Error("session changed");
    const write = this.catalogWrites.then(async () => {
      if (generation !== this.generation) throw new Error("session changed");
      const saveLatest = latest !== null && latest > this.catalogLatestSaved;
      await store.save(value, saveLatest);
      if (saveLatest && generation === this.generation)
        this.catalogLatestSaved = latest;
    });
    this.catalogWrites = write.catch(() => {});
    await write;
    if (generation !== this.generation) throw new Error("session changed");
    return snapshot({ status: "fresh", ...value });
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
            if (generation === this.generation) {
              this.connectionStatus = "offline";
              this.notify({ status: "offline" });
            }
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
    return this.#loadDraft(resourceId, buildSchema);
  }
  async loadCollection(resourceId) {
    return this.#loadDraft(resourceId, collectionResourceSchema);
  }
  async loadBattle(resourceId) {
    const draft = await this.loadCollection(resourceId);
    if (draft.payload.kind !== "battle") throw new TypeError("battle required");
    return draft;
  }
  async restoreCloudBattle(resourceId) {
    const generation = this.generation;
    const draft = await this.loadBattle(resourceId);
    if (generation !== this.generation) throw new Error("session changed");
    const payload = await this.store.rememberBattle(draft.payload);
    if (generation !== this.generation) throw new Error("session changed");
    const restored = snapshot({
      resourceId,
      revision: payload.revision,
      payload,
    });
    this.drafts.add(restored);
    return restored;
  }
  async listLocalBattles() {
    return this.listLocalCollection("battle");
  }
  async createBattle(input) {
    if (input?.kind !== "battle") throw new TypeError("battle required");
    return this.createCollection(input);
  }
  async confirmBattleStart(input) {
    const battle = battleSchema.parse(input);
    if (battle.revision !== 0 || battle.status !== "preparing")
      throw new TypeError("new preparing battle required");
    return this.#withEdit(async () => {
      const generation = this.generation;
      let entry = (await this.store.entries()).find(
        (row) => row.resourceId === battle.id,
      );
      if (!entry) {
        const known = (await this.listLocalBattles()).find(
          (row) => row.resourceId === battle.id && row.status === "synced",
        );
        if (known) {
          const draft = await this.loadBattle(battle.id);
          if (JSON.stringify(draft.payload) !== JSON.stringify(battle))
            throw new Error("battle start changed");
          return;
        }
      }
      if (!entry) {
        await this.store.enqueue(
          checkedMutation({
            schemaVersion: 2,
            operation: "create",
            resourceId: battle.id,
            baseRevision: 0,
            mutationId: crypto.randomUUID(),
            leaseToken: null,
            payload: battle,
          }),
        );
        entry = (await this.store.entries()).find(
          (row) => row.resourceId === battle.id,
        );
      }
      if (
        !entry ||
        entry.operation !== "create" ||
        JSON.stringify(entry.payload) !== JSON.stringify(battle)
      )
        throw new Error("battle start changed");
      if (generation !== this.generation) throw new Error("session changed");
      const response = await this.request("/api/resources", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(battle),
        signal: this.abort.signal,
      });
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      if (!response.ok && response.status !== 409)
        throw new Error("battle start unavailable");
      if (response.status === 409) {
        const check = await this.request(`/api/resources/${battle.id}`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: this.abort.signal,
        });
        if (generation !== this.generation) throw new Error("session changed");
        if (check.status === 404) {
          await this.store.settle(entry, {
            status: "conflict",
            httpStatus: 409,
          });
          await this.publish();
          throw new Error("battle start rejected; review or withdraw in sync");
        }
      }
      const draft = await this.loadBattle(battle.id);
      if (generation !== this.generation) throw new Error("session changed");
      if (JSON.stringify(draft.payload) !== JSON.stringify(battle))
        throw new Error("battle start changed");
      await this.store.settle(entry, { status: "synced", revision: 0 });
      await this.store.rememberBattle(draft.payload);
      if (generation !== this.generation) throw new Error("session changed");
    });
  }
  async loadLocalBattle(resourceId) {
    return this.loadLocalCollection(resourceId, "battle");
  }
  async saveBattleLocally(draft, input) {
    if (draft?.payload.kind !== "battle" || input?.kind !== "battle")
      throw new TypeError("battle required");
    return this.saveCollectionLocally(draft, input);
  }
  async finishBattleTemporary(resourceId) {
    uuidSchema.parse(resourceId);
    const generation = this.generation;
    while (this.busy) await this.syncing;
    if (generation !== this.generation) throw new Error("session changed");
    let finished = false;
    await this.#withEdit(async () => {
      const store = await this.#temporaryStore();
      // Drain the original request. Conflicts require review; finishing never
      // discards or rebases an observation under a different mutation ID.
      await store.flush(resourceId, { automatic: true });
      if (await store.pending(resourceId))
        throw new Error("temporary mutation pending");
      const response = await this.request(`/api/temporary/${resourceId}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: this.abort.signal,
      });
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      if (
        response.status === 503 &&
        response.headers.get("X-Temporary-Disabled") === "true"
      ) {
        finished = true;
        return;
      }
      if (response.status === 404) {
        finished = response.headers.get("X-Battle-Retired") === "true";
        if (finished) await store.retireExpiredBattle(resourceId, true);
        if (generation !== this.generation) throw new Error("session changed");
        return;
      }
      if (!response.ok) throw new Error("temporary unavailable");
      const envelope = temporaryEnvelopeSchema.parse(await response.json());
      if (
        generation !== this.generation ||
        envelope.ownerId !== this.owner ||
        envelope.battleId !== resourceId
      )
        throw new Error("temporary identity changed");
      // Only server lifecycle metadata can acknowledge completion.
      if (envelope.deletedAt !== null || envelope.finishedAt !== null) {
        await store.refresh(resourceId, envelope);
        if (generation !== this.generation) throw new Error("session changed");
        finished = true;
        return;
      }
      await store.enqueue(resourceId, "finish", undefined, envelope);
      await store.flush(resourceId, { automatic: true });
      if (await store.pending(resourceId))
        throw new Error("temporary finish pending");
      if (generation !== this.generation) throw new Error("session changed");
      finished = true;
    });
    return finished;
  }
  async listLocalCollection(kind) {
    if (!["individual", "box", "party", "battle"].includes(kind))
      throw new TypeError("invalid kind");
    if (!this.store || !this.owner) throw new Error("session unavailable");
    const generation = this.generation;
    const items = await this.store.collectionEntries(kind);
    if (generation !== this.generation) throw new Error("session changed");
    // Local state can be pending or conflicted. It never grants a server lease
    // or membership of drafts, and cannot be used as a saveCollection baseline.
    return snapshot(items);
  }
  async searchHistory(filter = {}, signal) {
    const criteria = { ...filter };
    return snapshot(
      searchHistory(
        await this.#listBattleHistory("/api/resources", signal),
        criteria,
      ),
    );
  }
  async listTrashHistory(signal) {
    return snapshot(
      searchHistory(
        await this.#listBattleHistory("/api/resources/trash", signal),
      ),
    );
  }
  async #listBattleHistory(endpoint, signal) {
    const generation = this.generation;
    const battles = new Map();
    const cursors = new Set();
    let cursor = null;
    let restarted = false;
    do {
      signal?.throwIfAborted();
      const page = await this.#listCollection(
        "battle",
        cursor,
        signal,
        !restarted,
        undefined,
        endpoint,
      );
      signal?.throwIfAborted();
      if (generation !== this.generation) throw new Error("session changed");
      if (page.restarted) {
        restarted = true;
        battles.clear();
        cursors.clear();
      }
      for (const { resourceId, payload } of page.items) {
        if (battles.has(resourceId))
          throw new TypeError("duplicate history item");
        battles.set(resourceId, payload);
      }
      cursor = page.nextCursor;
      if (cursors.has(cursor)) throw new TypeError("repeated history cursor");
      cursors.add(cursor);
    } while (cursor !== null);
    return [...battles.values()];
  }
  async importHistory(text) {
    const parsed = parseHistoryJson(text);
    if (!this.owner || !this.store) throw new Error("session unavailable");
    const generation = this.generation;
    while (this.busy) await this.syncing;
    if (generation !== this.generation) throw new Error("session changed");
    if (this.connectionStatus !== "ready") throw new Error("session not ready");
    let result;
    await this.#withEdit(async () => {
      if (generation !== this.generation) throw new Error("session changed");
      let response;
      try {
        response = await this.request("/api/history/import", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "X-Expected-Owner": this.owner,
          },
          body: text,
          signal: this.abort.signal,
        });
      } catch (error) {
        if (generation !== this.generation) throw new Error("session changed");
        throw unknownHistoryImportResult(
          "history import outcome unknown",
          error,
        );
      }
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) {
        this.hide();
        throw new Error("session unavailable");
      }
      if (!response.ok) {
        if (response.status >= 500)
          throw unknownHistoryImportResult("history import unavailable");
        throw new Error("history import unavailable");
      }
      let value;
      try {
        value = await response.json();
      } catch (error) {
        if (generation !== this.generation) throw new Error("session changed");
        throw unknownHistoryImportResult(
          "invalid history import response",
          error,
        );
      }
      if (generation !== this.generation) throw new Error("session changed");
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        !Number.isSafeInteger(value.imported) ||
        value.imported !== parsed.battles.length ||
        !Array.isArray(value.resourceIds) ||
        value.resourceIds.length !== parsed.battles.length
      )
        throw unknownHistoryImportResult("invalid history import response");
      const resourceIds = [];
      try {
        for (const resourceId of value.resourceIds)
          resourceIds.push(uuidSchema.parse(resourceId));
      } catch {
        throw unknownHistoryImportResult("invalid history import response");
      }
      if (
        new Set(resourceIds.map((resourceId) => resourceId.toLowerCase()))
          .size !== resourceIds.length
      )
        throw unknownHistoryImportResult("invalid history import response");
      result = snapshot({ imported: parsed.battles.length, resourceIds });
    }, false);
    return result;
  }
  async listCollection(kind, cursor = null, signal, onRestart) {
    return this.#listCollection(kind, cursor, signal, true, onRestart);
  }
  async #listCollection(
    kind,
    cursor,
    signal,
    allowRestart,
    onRestart,
    endpoint = "/api/resources",
  ) {
    if (!["individual", "box", "party", "battle"].includes(kind))
      throw new TypeError("invalid kind");
    if (
      cursor !== null &&
      (typeof cursor !== "string" || !cursor.length || cursor.length > 2048)
    )
      throw new TypeError("invalid cursor");
    if (!this.store || !this.owner) throw new Error("session unavailable");
    const generation = this.generation;
    const fetchPage = (pageCursor) => {
      const query = new URLSearchParams({ kind });
      if (pageCursor !== null) query.set("cursor", pageCursor);
      return this.request(`${endpoint}?${query}`, {
        headers: { "X-Expected-Owner": this.owner },
        credentials: "same-origin",
        cache: "no-store",
        signal: signal
          ? AbortSignal.any([this.abort.signal, signal])
          : this.abort.signal,
      });
    };
    let requestCursor = cursor;
    let restarted = false;
    if (cursor !== null && !cursor.startsWith("v1.")) {
      if (!allowRestart) throw new TypeError("repeated history restart");
      requestCursor = null;
      restarted = true;
      onRestart?.();
    }
    let response = await fetchPage(requestCursor);
    if (generation !== this.generation) throw new Error("session changed");
    if ([401, 403].includes(response.status)) this.hide();
    signal?.throwIfAborted();
    if (response.status === 400 && requestCursor !== null) {
      if (!allowRestart) throw new TypeError("repeated history restart");
      requestCursor = null;
      restarted = true;
      onRestart?.();
      response = await fetchPage(null);
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      signal?.throwIfAborted();
    }
    if (!response.ok) throw new Error("collection unavailable");
    const page = await response.json();
    if (generation !== this.generation) throw new Error("session changed");
    signal?.throwIfAborted();
    if (
      !Array.isArray(page.items) ||
      page.items.length > 50 ||
      !(
        page.nextCursor === null ||
        (typeof page.nextCursor === "string" &&
          page.nextCursor.length > 0 &&
          page.nextCursor.length <= 2048 &&
          page.nextCursor !== cursor)
      )
    )
      throw new TypeError("invalid collection page");
    const ids = new Set();
    const items = page.items.map((item) => {
      const payload = collectionResourceSchema.parse(item.payload);
      if (
        payload.kind !== kind ||
        item.resourceId !== payload.id ||
        item.revision !== payload.revision ||
        ids.has(payload.id)
      )
        throw new TypeError("invalid collection item");
      ids.add(payload.id);
      return { resourceId: payload.id, revision: payload.revision, payload };
    });
    // Discovery grants no editing capability: loadCollection rechecks revision.
    return snapshot(
      restarted
        ? { items, nextCursor: page.nextCursor, restarted: true }
        : { items, nextCursor: page.nextCursor },
    );
  }
  async #loadDraft(resourceId, schema) {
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
    const payload = schema.parse(server.payload);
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
  async saveCollection(draft, input) {
    return this.#withEdit(() =>
      this.#saveDraft(draft, input, collectionResourceSchema),
    );
  }
  async loadLocalCollection(resourceId, kind) {
    uuidSchema.parse(resourceId);
    const generation = this.generation;
    const rows = await this.listLocalCollection(kind);
    if (generation !== this.generation) throw new Error("session changed");
    const row = rows.find(
      (item) => item.resourceId === resourceId && item.status === "synced",
    );
    if (!row) throw new Error("synced local collection required");
    const draft = snapshot({
      resourceId,
      revision: row.payload.revision,
      payload: row.payload,
    });
    this.drafts.add(draft);
    return draft;
  }
  async saveCollectionLocally(draft, input) {
    return this.#queueCollectionLocally(draft, input, "edit");
  }
  async trashCollectionLocally(draft) {
    return this.#queueCollectionLocally(draft, draft.payload, "trash");
  }
  async restoreCollectionLocally(resourceId, kind) {
    uuidSchema.parse(resourceId);
    const generation = this.generation;
    const rows = await this.listLocalCollection(kind);
    if (generation !== this.generation) throw new Error("session changed");
    const row = rows.find(
      (item) => item.resourceId === resourceId && item.status === "trashed",
    );
    if (!row) throw new Error("local trash required");
    const draft = snapshot({
      resourceId,
      revision: row.payload.revision,
      payload: row.payload,
    });
    this.drafts.add(draft);
    return this.#queueCollectionLocally(draft, row.payload, "restore");
  }
  async #queueCollectionLocally(draft, input, operation) {
    const payload = collectionResourceSchema.parse(input);
    return this.#withEdit(
      async () => {
        if (!this.store || !this.owner || !this.drafts.has(draft))
          throw new Error("verified collection required");
        if (
          payload.id !== draft.resourceId ||
          payload.revision !== draft.revision ||
          payload.kind !== draft.payload.kind
        )
          throw new Error("collection identity changed");
        const generation = this.generation;
        await this.store.enqueue(
          checkedMutation({
            schemaVersion: 3,
            operation,
            resourceId: payload.id,
            baseRevision: payload.revision,
            mutationId: crypto.randomUUID(),
            leaseToken: null,
            payload,
          }),
        );
        this.drafts.delete(draft);
        if (generation !== this.generation) throw new Error("session changed");
        try {
          await this.publish();
        } catch {
          /* The durable edit remains queued. */
        }
      },
      true,
      true,
    );
  }
  async createCollection(input) {
    // Validate and detach before waiting for the IDB transaction. Creation is
    // saved locally without a network request or lease acquisition.
    const payload = collectionResourceSchema.parse(input);
    if (payload.revision !== 0)
      throw new Error("new resource requires revision zero");
    return this.#withEdit(
      async () => {
        if (!this.store || !this.owner) throw new Error("session unavailable");
        const generation = this.generation;
        await this.store.enqueue(
          checkedMutation({
            schemaVersion: 2,
            operation: "create",
            resourceId: payload.id,
            baseRevision: 0,
            mutationId: crypto.randomUUID(),
            leaseToken: null,
            payload,
          }),
        );
        if (generation !== this.generation) throw new Error("session changed");
        try {
          await this.publish();
        } catch {
          /* The durable creation remains queued. */
        }
      },
      true,
      true,
    );
  }
  async trashCollection(draft) {
    return this.#withEdit(async () => {
      if (!this.drafts.has(draft))
        throw new Error("verified collection required");
      await this.#collectionLifecycle(draft, "trash");
      this.drafts.delete(draft);
      this.draftLeases.delete(draft);
    });
  }
  async restoreCollection(resourceId, kind, expectedRevision) {
    uuidSchema.parse(resourceId);
    if (!["individual", "box", "party", "battle"].includes(kind))
      throw new TypeError("invalid kind");
    if (
      expectedRevision !== undefined &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    )
      throw new TypeError("invalid revision");
    return this.#withEdit(async () => {
      if (!this.store || !this.owner) throw new Error("session unavailable");
      const generation = this.generation;
      const owner = this.owner;
      const store = this.store;
      const rows = await store.collectionEntries(kind);
      if (generation !== this.generation) throw new Error("session changed");
      let saved = rows.find(
        (row) => row.resourceId === resourceId && row.status === "trashed",
      );
      // A local tombstone may predate the revision shown in the history list.
      // Verify the displayed revision through the state API before writing it.
      if (
        saved &&
        expectedRevision !== undefined &&
        saved.payload.revision !== expectedRevision
      ) {
        const state = await this.#currentCollectionState(
          resourceId,
          kind,
          generation,
          owner,
          store,
        );
        if (!state.deleted) return;
        if (state.revision !== expectedRevision)
          throw collectionRevisionConflict();
        saved = { payload: state.payload };
      }
      if (!saved) {
        const entries = await store.entries();
        if (generation !== this.generation) throw new Error("session changed");
        const pending = entries.find((row) => row.resourceId === resourceId);
        if (pending) {
          if (pending.operation !== "restore" || pending.payload?.kind !== kind)
            throw new Error("local resource has unsynced request");
          if (pending.status === "pending") return;
          if (!["conflict", "blocked"].includes(pending.status))
            throw new Error("local resource has unsynced request");
        }
        const state = await this.#currentCollectionState(
          resourceId,
          kind,
          generation,
          owner,
          store,
        );
        if (pending) {
          if (!state.deleted) {
            await this.#adoptRestoreConflict(
              pending,
              state,
              generation,
              owner,
              store,
            );
            return;
          }
          if (
            expectedRevision !== undefined &&
            state.revision !== expectedRevision
          )
            throw collectionRevisionConflict();
          const previousToken =
            this.conflictLeases.get(pending.mutationId) ?? pending.leaseToken;
          await store.adoptConflict(
            pending,
            {
              resourceId: state.resourceId,
              revision: state.revision,
              payload: state.payload,
            },
            state.deleted,
            null,
          );
          if (generation !== this.generation)
            throw new Error("session changed");
          this.conflictLeases.delete(pending.mutationId);
          if (state.deleted)
            this.lifecycleLeases.set(resourceId, previousToken);
        }
        if (!state.deleted) return;
        if (
          !pending &&
          expectedRevision !== undefined &&
          state.revision !== expectedRevision
        )
          throw collectionRevisionConflict();
        saved = { payload: state.payload };
      }
      const draft = snapshot({
        resourceId,
        revision: saved.payload.revision,
        payload: saved.payload,
      });
      await this.#collectionLifecycle(draft, "restore");
    });
  }
  async reconcileRestoreConflict(resourceId, kind) {
    uuidSchema.parse(resourceId);
    if (!["individual", "box", "party", "battle"].includes(kind))
      throw new TypeError("invalid kind");
    return this.#withEdit(
      async () => {
        if (!this.store || !this.owner) throw new Error("session unavailable");
        const generation = this.generation;
        const owner = this.owner;
        const store = this.store;
        for (let attempt = 0; attempt < 2; attempt++) {
          const entries = await store.entries();
          if (generation !== this.generation)
            throw new Error("session changed");
          const pending = entries.find((row) => row.resourceId === resourceId);
          if (
            pending &&
            (pending.operation !== "restore" ||
              pending.payload?.kind !== kind ||
              !["conflict", "blocked"].includes(pending.status))
          )
            return false;
          const local = pending
            ? null
            : (await store.collectionEntries(kind)).find(
                (row) => row.resourceId === resourceId,
              );
          if (generation !== this.generation)
            throw new Error("session changed");
          if (!pending && !local) {
            const state = await this.#currentCollectionState(
              resourceId,
              kind,
              generation,
              owner,
              store,
            );
            return state.deleted ? false : snapshot(state.payload);
          }
          if (!pending && !["synced", "trashed"].includes(local.status))
            return false;
          const state = await this.#currentCollectionState(
            resourceId,
            kind,
            generation,
            owner,
            store,
          );
          if (!state.deleted) {
            if (pending)
              await this.#adoptRestoreConflict(
                pending,
                state,
                generation,
                owner,
                store,
              );
            else {
              const reconciled = await store.reconcileRestoredCollection(
                state,
                entries,
                local,
              );
              if (reconciled === false) continue;
              if (generation !== this.generation)
                throw new Error("session changed");
            }
            await this.publish();
            return snapshot(state.payload);
          }
          if (pending?.status === "conflict" && pending.httpStatus === 410) {
            await this.#adoptRestoreConflict(
              pending,
              state,
              generation,
              owner,
              store,
            );
            await this.publish();
            throw collectionExpired();
          }
          return false;
        }
        throw new Error("restore reconciliation failed");
      },
      false,
      true,
    );
  }
  async #adoptRestoreConflict(pending, state, generation, owner, store) {
    const previousToken =
      this.conflictLeases.get(pending.mutationId) ?? pending.leaseToken;
    await store.adoptConflict(
      pending,
      {
        resourceId: state.resourceId,
        revision: state.revision,
        payload: state.payload,
      },
      state.deleted,
      null,
    );
    if (
      generation !== this.generation ||
      owner !== this.owner ||
      store !== this.store
    )
      throw new Error("session changed");
    this.conflictLeases.delete(pending.mutationId);
    if (state.deleted)
      this.lifecycleLeases.set(pending.resourceId, previousToken);
  }
  async #currentCollectionState(resourceId, kind, generation, owner, store) {
    const response = await this.request(`/api/resources/${resourceId}/state`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: this.abort.signal,
    });
    if (
      generation !== this.generation ||
      owner !== this.owner ||
      store !== this.store
    )
      throw new Error("session changed");
    if ([401, 403].includes(response.status)) {
      this.hide();
      throw new Error("session unavailable");
    }
    if (!response.ok)
      throw response.status === 410
        ? collectionExpired()
        : new Error("collection unavailable");
    const value = await response.json().catch(() => null);
    if (
      generation !== this.generation ||
      owner !== this.owner ||
      store !== this.store
    )
      throw new Error("session changed");
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      typeof value.deleted !== "boolean" ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 0
    )
      throw new Error("invalid resource state");
    const payload = collectionResourceSchema.parse(value.payload);
    if (
      value.resourceId !== resourceId ||
      payload.id !== resourceId ||
      payload.kind !== kind ||
      payload.revision !== value.revision
    )
      throw new Error("invalid resource state");
    return {
      resourceId,
      revision: value.revision,
      payload,
      deleted: value.deleted,
    };
  }
  async #collectionLifecycle(draft, operation) {
    if (!this.store || !this.owner) throw new Error("session unavailable");
    const payload = collectionResourceSchema.parse(draft.payload);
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
          previousToken:
            this.lifecycleLeases.get(payload.id) ??
            this.draftLeases.get(draft) ??
            null,
        }),
        signal: this.abort.signal,
      },
    );
    if (generation !== this.generation) throw new Error("session changed");
    if ([401, 403].includes(response.status)) this.hide();
    if (!response.ok)
      throw response.status === 410
        ? collectionExpired()
        : operation === "restore" && response.status === 409
          ? collectionRevisionConflict()
          : new Error("lease unavailable");
    const lease = await response.json();
    if (generation !== this.generation) throw new Error("session changed");
    const leaseToken = uuidSchema.parse(lease.token);
    this.draftLeases.set(draft, leaseToken);
    this.lifecycleLeases.set(payload.id, leaseToken);
    await store.enqueue(
      checkedMutation({
        schemaVersion: 2,
        operation,
        resourceId: payload.id,
        baseRevision: payload.revision,
        mutationId: crypto.randomUUID(),
        leaseToken,
        payload,
      }),
    );
    if (generation !== this.generation) throw new Error("session changed");
    try {
      await this.publish();
    } catch {
      /* Persisted operations retry through tick. */
    }
  }
  // Lease acquisition and local persistence are one editing operation. A second
  // click or timer must not rotate the token before the first outbox write.
  async #withEdit(operation, refresh = true, local = false) {
    if (this.editing || (this.busy && !local))
      throw new Error("edit in progress");
    const generation = this.generation;
    this.editing = true;
    this.publicationGeneration++;
    let result;
    try {
      this.onUnsafe();
      result = await operation();
    } finally {
      this.editing = false;
    }
    if (refresh && generation === this.generation) {
      if (local) void this.tick();
      else await this.tick();
    }
    return result;
  }
  async #saveDraft(draft, input, schema = buildSchema) {
    if (!this.store || this.busy || !this.drafts.has(draft))
      throw new Error("verified build required");
    const payload = schema.parse(input);
    if (
      payload.id !== draft.resourceId ||
      payload.revision !== draft.revision ||
      payload.kind !== draft.payload.kind
    )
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
    await store.enqueue(
      checkedMutation({
        schemaVersion: 1,
        resourceId: draft.resourceId,
        baseRevision: draft.revision,
        mutationId: crypto.randomUUID(),
        leaseToken,
        payload,
      }),
    );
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
  async collectionOperationConflicts() {
    if (!this.store || !this.owner) throw new Error("session unavailable");
    const generation = this.generation;
    const entries = structuredClone(await this.store.entries());
    if (generation !== this.generation) throw new Error("session changed");
    const reports = [];
    for (const entry of entries.filter(
      (row) =>
        [2, 3].includes(row.schemaVersion) &&
        ["create", "trash", "restore"].includes(row.operation) &&
        ["conflict", "blocked"].includes(row.status),
    )) {
      let response = await this.request(
        `/api/resources/${entry.resourceId}${entry.operation === "restore" ? "/state" : ""}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: this.abort.signal,
        },
      );
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) {
        this.hide();
        throw new Error("session unavailable");
      }
      if (
        [404, 410].includes(response.status) &&
        entry.operation !== "restore"
      ) {
        response = await this.request(
          `/api/resources/${entry.resourceId}/state`,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: this.abort.signal,
          },
        );
        if (generation !== this.generation) throw new Error("session changed");
        if ([401, 403].includes(response.status)) {
          this.hide();
          throw new Error("session unavailable");
        }
      }
      let server = null;
      let deleted = null;
      if (response.ok) {
        const value = await response.json();
        deleted = value.deleted ?? false;
        if (generation !== this.generation) throw new Error("session changed");
        const payload = (
          entry.operation === "create" && value.payload?.kind === undefined
            ? buildSchema
            : collectionResourceSchema
        ).parse(value.payload);
        if (
          value.resourceId !== entry.resourceId ||
          payload.id !== entry.resourceId ||
          payload.revision !== value.revision ||
          (entry.operation !== "create" && payload.kind !== entry.payload.kind)
        )
          throw new Error("stale comparison");
        server = {
          resourceId: payload.id,
          revision: payload.revision,
          payload,
        };
      } else if (![404, 410].includes(response.status))
        throw new Error("resource unavailable");
      const report = snapshot({
        mutationId: entry.mutationId,
        operation: entry.operation,
        local: collectionResourceSchema.parse(entry.payload),
        server,
        httpStatus: response.status,
        deleted,
      });
      this.comparisons.set(report, snapshot(entry));
      reports.push(report);
    }
    return reports;
  }
  async resolveCreateConflict(report, input = null) {
    if (
      report?.local?.kind === "battle" &&
      (input !== null ||
        report.server ||
        report.httpStatus !== 404 ||
        report.local.revision !== 0 ||
        report.local.status !== "preparing")
    )
      throw new Error("Battle editor reconciliation required");
    const payload =
      input === null ? null : collectionResourceSchema.parse(input);
    return this.#withEdit(async () => {
      const expected = this.comparisons.get(report);
      if (!this.store || !expected || expected.operation !== "create")
        throw new Error("creation comparison required");
      const generation = this.generation;
      if (payload === null) {
        await this.store.discardCreateConflict(expected);
        if (
          generation === this.generation &&
          expected.payload.kind === "battle"
        ) {
          const battle = expected.payload;
          const key = `poke-ciel-battle-start-v1:${JSON.stringify([this.owner, battle.partyId])}`;
          const storage = globalThis.localStorage;
          const raw = storage?.getItem(key);
          if (raw) {
            const remembered = JSON.parse(raw);
            if (
              remembered.partyId === battle.partyId &&
              remembered.id === battle.id
            )
              storage.removeItem(key);
          }
        }
      } else {
        if (payload.revision !== 0 || payload.kind !== expected.payload.kind)
          throw new Error("invalid replacement creation");
        await this.store.replaceConflict(
          expected.mutationId,
          checkedMutation({
            schemaVersion: 2,
            operation: "create",
            resourceId: payload.id,
            baseRevision: 0,
            mutationId: crypto.randomUUID(),
            leaseToken: null,
            payload,
          }),
          expected,
        );
      }
      this.comparisons.delete(report);
      if (generation === this.generation) await this.publish();
    });
  }
  async retryCollectionOperation(report) {
    if (report?.local?.kind === "battle")
      throw new Error("Battle editor reconciliation required");
    return this.#withEdit(async () => {
      const expected = this.comparisons.get(report);
      if (
        !this.store ||
        !expected ||
        ![2, 3].includes(expected.schemaVersion) ||
        !["trash", "restore"].includes(expected.operation)
      )
        throw new Error("operation comparison required");
      if (
        !report.server ||
        (expected.operation === "restore" && !report.deleted)
      )
        throw new Error("resource state comparison required");
      const generation = this.generation;
      const store = this.store;
      const current = (await store.entries()).find(
        (row) => row.mutationId === expected.mutationId,
      );
      if (generation !== this.generation) throw new Error("session changed");
      if (!sameOutboxEntry(current, expected))
        throw new Error("conflict changed");
      const response = await this.request(
        `/api/resources/${expected.resourceId}/lease`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            previousToken:
              this.conflictLeases.get(expected.mutationId) ??
              expected.leaseToken,
          }),
          signal: this.abort.signal,
        },
      );
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      if (!response.ok) throw new Error("lease unavailable");
      const token = uuidSchema.parse((await response.json()).token);
      if (generation !== this.generation) throw new Error("session changed");
      this.conflictLeases.set(expected.mutationId, token);
      this.lifecycleLeases.set(expected.resourceId, token);
      const base = report.server.payload;
      await store.replaceConflict(
        expected.mutationId,
        checkedMutation({
          schemaVersion: expected.schemaVersion,
          operation: expected.operation,
          resourceId: expected.resourceId,
          baseRevision: base.revision,
          mutationId: crypto.randomUUID(),
          leaseToken: token,
          payload: base,
        }),
        expected,
      );
      this.comparisons.delete(report);
      this.conflictLeases.delete(expected.mutationId);
      if (generation === this.generation) await this.publish();
    });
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
      .filter((e) => ["conflict", "blocked"].includes(e.status))
      .map(snapshot)) {
      // Lifecycle conflicts must not prevent unrelated edits from being
      // compared. They have a separate review flow and retain their operation.
      if (
        (entry.schemaVersion === 2 &&
          !(
            ["create", "trash", "restore"].includes(entry.operation) &&
            entry.payload?.kind === "battle"
          )) ||
        (entry.schemaVersion === 3 &&
          entry.operation !== "edit" &&
          entry.payload?.kind !== "battle")
      )
        continue;
      if (generation !== this.generation) throw new Error("session changed");
      let response = await this.request(`/api/resources/${entry.resourceId}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: this.abort.signal,
      });
      if (generation !== this.generation) throw new Error("session changed");
      if ([401, 403].includes(response.status)) this.hide();
      if ([404, 410].includes(response.status)) {
        response = await this.request(
          `/api/resources/${entry.resourceId}/state`,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: this.abort.signal,
          },
        );
        if (generation !== this.generation) throw new Error("session changed");
        if ([401, 403].includes(response.status)) {
          this.hide();
          throw new Error("session unavailable");
        }
      }
      if ([404, 410].includes(response.status)) {
        const comparison = snapshot({
          mutationId: entry.mutationId,
          ...(["create", "trash", "restore"].includes(entry.operation)
            ? { operation: entry.operation }
            : {}),
          local: entry.payload,
          server: null,
          httpStatus: response.status,
          deleted: null,
        });
        this.comparisons.set(comparison, snapshot(entry));
        comparisons.push(comparison);
        continue;
      }
      if (!response.ok) throw new Error("resource unavailable");
      const server = await response.json();
      // Validate both identity and revision before displaying or rebasing.
      mutationSchema.parse({
        schemaVersion: 1,
        resourceId: entry.resourceId,
        mutationId: entry.mutationId,
        leaseToken: entry.leaseToken ?? crypto.randomUUID(),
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
        ...(["create", "trash", "restore"].includes(entry.operation)
          ? { operation: entry.operation }
          : {}),
        local: entry.payload,
        server,
        deleted: server.deleted ?? false,
        httpStatus: response.status,
      });
      this.comparisons.set(comparison, snapshot(entry));
      comparisons.push(comparison);
    }
    return comparisons;
  }
  async adoptConflict(comparison, rescue = null) {
    if (comparison?.local?.kind === "battle")
      throw new Error("Battle editor reconciliation required");
    const payload =
      rescue === null ? null : collectionResourceSchema.parse(rescue);
    return this.#withEdit(
      async () => {
        const expected = this.comparisons.get(comparison);
        if (!this.store || !expected) throw new Error("comparison required");
        if (
          payload &&
          (payload.revision !== 0 ||
            payload.kind !== expected.payload.kind ||
            payload.id === expected.resourceId)
        )
          throw new Error("invalid rescue creation");
        if (payload)
          checkedMutation({ schemaVersion: 2, operation: "create", payload });
        const generation = this.generation;
        await this.store.adoptConflict(
          expected,
          comparison.server,
          comparison.deleted,
          payload,
        );
        this.comparisons.delete(comparison);
        this.conflictLeases.delete(expected.mutationId);
        if (generation === this.generation) await this.publish();
      },
      true,
      true,
    );
  }
  // Persist the reconciled editor before retiring the rejected wire request.
  // A crash between the two leaves an explicit conflict, never an old editor
  // that recovery could silently resend over the adopted server facts.
  async adoptBattleConflict(comparison, input, persist) {
    const local = battleSchema.parse(input);
    const server = battleSchema.parse(comparison?.server?.payload);
    if (
      comparison?.local?.kind !== "battle" ||
      typeof comparison.deleted !== "boolean" ||
      (local.status === "finished" && server.status !== "finished") ||
      battleStartFingerprint(local) !== battleStartFingerprint(server) ||
      battleStartFingerprint(local) !== battleStartFingerprint(comparison.local)
    )
      throw new Error("Incompatible battle comparison");
    return this.#withEdit(
      async () => {
        const expected = this.comparisons.get(comparison);
        const store = this.store;
        const generation = this.generation;
        if (!store || !expected) throw new Error("comparison required");
        const entry = (await store.entries()).find(
          (row) => row.mutationId === expected.mutationId,
        );
        if (
          generation !== this.generation ||
          !sameOutboxEntry(entry, expected) ||
          !(
            [2, 3].includes(expected.schemaVersion) &&
            ["edit", "create", "trash", "restore"].includes(expected.operation)
          )
        )
          throw new Error("conflict changed");
        await persist(structuredClone(server));
        if (generation !== this.generation) throw new Error("session changed");
        await store.adoptConflict(
          expected,
          comparison.server,
          comparison.deleted,
          null,
        );
        this.comparisons.delete(comparison);
        this.conflictLeases.delete(expected.mutationId);
        if (generation === this.generation) await this.publish();
      },
      true,
      true,
    );
  }
  async retryConflict(comparison, input = comparison.local) {
    if (comparison?.local?.kind === "battle")
      throw new Error("Battle editor reconciliation required");
    const payload = structuredClone(input);
    return this.#withEdit(() => this.#replaceComparison(comparison, payload));
  }
  // The editor transaction retains the source read-only and creates a durable
  // copy before the rejected request is retired. Recovery after interruption
  // reuses that identity; it never recreates the missing/colliding source ID.
  async recoverBattleConflict(comparison, input, recoveredAs, persist) {
    const local = battleSchema.parse(input);
    uuidSchema.parse(recoveredAs);
    if (
      comparison?.local?.kind !== "battle" ||
      recoveredAs === local.id ||
      battleStartFingerprint(local) !== battleStartFingerprint(comparison.local)
    )
      throw new Error("Incompatible battle comparison");
    if (comparison.server) {
      const server = battleSchema.parse(comparison.server.payload);
      if (
        server.id !== local.id ||
        comparison.server.resourceId !== local.id ||
        comparison.server.revision !== server.revision ||
        typeof comparison.deleted !== "boolean"
      )
        throw new Error("Invalid server comparison");
    } else if (![404, 410].includes(comparison.httpStatus)) {
      throw new Error("Verified missing battle required");
    }
    const rescue = battleSchema.parse({
      ...local,
      id: recoveredAs,
      revision: 0,
    });
    checkedMutation({ schemaVersion: 2, operation: "create", payload: rescue });
    return this.#withEdit(
      async () => {
        const expected = this.comparisons.get(comparison);
        const store = this.store;
        const generation = this.generation;
        if (!store || !expected) throw new Error("comparison required");
        const entry = (await store.entries()).find(
          (row) => row.mutationId === expected.mutationId,
        );
        if (
          generation !== this.generation ||
          !sameOutboxEntry(entry, expected) ||
          !["conflict", "blocked"].includes(entry.status)
        )
          throw new Error("conflict changed");
        await persist(structuredClone(rescue));
        if (generation !== this.generation) throw new Error("session changed");
        await store.adoptConflict(
          expected,
          comparison.server,
          comparison.deleted,
          null,
        );
        this.comparisons.delete(comparison);
        this.conflictLeases.delete(expected.mutationId);
        if (generation === this.generation) await this.publish();
      },
      true,
      true,
    );
  }
  // The battle editor remains the durable latest intent. Retry that exact
  // reviewed value, without adopting server facts into local Undo or virtual
  // state. A later local edit is sent after this mutation is acknowledged.
  async retryBattleConflict(comparison, input) {
    const payload = battleSchema.parse(input);
    const server = battleSchema.parse(comparison?.server?.payload);
    if (
      comparison?.local?.kind !== "battle" ||
      server.status === "finished" ||
      battleStartFingerprint(payload) !== battleStartFingerprint(server) ||
      battleStartFingerprint(payload) !==
        battleStartFingerprint(comparison.local)
    )
      throw new Error("Incompatible battle comparison");
    return this.#withEdit(() => this.#replaceComparison(comparison, payload));
  }
  async #replaceComparison(comparison, input) {
    if (!this.store || this.busy) throw new Error("session unavailable");
    if (!this.comparisons.has(comparison))
      throw new Error("comparison required");
    const generation = this.generation;
    const store = this.store;
    const entry = (await store.entries()).find(
      (e) =>
        e.mutationId === comparison.mutationId &&
        ["conflict", "blocked"].includes(e.status),
    );
    if (generation !== this.generation) throw new Error("session changed");
    const expected = this.comparisons.get(comparison);
    if (
      expected.schemaVersion === 2 ||
      (expected.schemaVersion === 3 && expected.operation !== "edit")
    )
      throw new Error("edit comparison required");
    if (!sameOutboxEntry(entry, expected)) throw new Error("conflict changed");
    if (!comparison.server || comparison.deleted)
      throw new Error("live resource comparison required");
    const payload = (
      expected.payload.kind ? collectionResourceSchema : buildSchema
    ).parse(input?.schemaVersion === 0 ? migrateBuild(input) : input);
    if (
      payload.id !== expected.resourceId ||
      payload.kind !== expected.payload.kind
    )
      throw new Error("resource identity changed");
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
    this.lifecycleLeases.set(expected.resourceId, leaseToken);
    await store.replaceConflict(
      expected.mutationId,
      checkedMutation({
        schemaVersion: expected.schemaVersion === 3 ? 3 : 1,
        ...(expected.schemaVersion === 3 ? { operation: "edit" } : {}),
        resourceId: expected.resourceId,
        baseRevision: comparison.server.revision,
        mutationId: crypto.randomUUID(),
        leaseToken,
        payload: {
          ...(payload.schemaVersion === 0 ? migrateBuild(payload) : payload),
          revision: comparison.server.revision,
          ...(payload.kind === "individual"
            ? {
                build: {
                  ...payload.build,
                  revision: comparison.server.revision,
                },
              }
            : {}),
        },
      }),
      expected,
    );
    this.comparisons.delete(comparison);
    this.conflictLeases.delete(expected.mutationId);
    if (generation === this.generation) {
      await this.publish();
    }
  }
}

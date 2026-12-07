// Offline-only, single-process repository. No Worker binding or HTTP route
// imports this module. The directory must be dedicated to synthetic M06 data.
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import { resolve } from "node:path";
import { temporaryLifetime } from "../../storage/src/retention.mjs";
import { normalizeNamedSynthetic, type SourceNameResolver } from "./catalog";
import { normalizeChampionsFixture } from "./champions";
import {
  acquireSynthetic,
  acquireWithBackoff,
  type Catalog,
  normalizeSynthetic,
  speciesId,
  unavailable,
} from "./index";
import {
  type BattleMetaReference,
  canReadReference,
  planMetaRetention,
  referenceExpiry,
} from "./retention";
import { dailyUpdate, type Head, type MetaStorage, readMeta } from "./update";

type State = {
  format: "m06-synthetic-v1";
  head: Head | null;
  objects: Record<string, string>;
  references: BattleMetaReference[];
};
const queues = new Map<string, Promise<unknown>>();
const lifecycles = new Map<string, Promise<unknown>>();
export class LocalMetaRepository implements MetaStorage {
  private path: string;
  constructor(directory: string) {
    this.path = resolve(directory, "m06-synthetic.json");
  }
  private transaction<T>(change: (state: State) => T, save = true): Promise<T> {
    const preceding = queues.get(this.path) ?? Promise.resolve();
    const work = preceding
      .catch(() => {})
      .then(async () => {
        // The path queue excludes active writers in this single-process store.
        // Reclaim only regular staging files with our generated UUID format.
        try {
          for (const entry of await readdir(resolve(this.path, ".."), {
            withFileTypes: true,
          })) {
            if (
              entry.isFile() &&
              /^m06-synthetic\.json\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/.test(
                entry.name,
              )
            )
              await unlink(resolve(this.path, "..", entry.name));
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        let state: State;
        try {
          state = JSON.parse(await readFile(this.path, "utf8"));
          if (
            state.format !== "m06-synthetic-v1" ||
            !state.objects ||
            Array.isArray(state.objects) ||
            typeof state.objects !== "object" ||
            Object.entries(state.objects).some(
              ([id, bytes]) =>
                !/^[a-f0-9]{64}$/.test(id) || typeof bytes !== "string",
            ) ||
            !Array.isArray(state.references)
          )
            throw new Error("invalid local repository");
          if (
            state.head !== null &&
            (!state.head ||
              !Number.isSafeInteger(state.head.generation) ||
              state.head.generation < 1 ||
              !Number.isSafeInteger(state.head.attemptedAt) ||
              state.head.attemptedAt < 0 ||
              (state.head.retryAt != null &&
                (!Number.isSafeInteger(state.head.retryAt) ||
                  state.head.retryAt < 0)) ||
              (state.head.succeededAt !== null &&
                (!Number.isSafeInteger(state.head.succeededAt) ||
                  state.head.succeededAt < 0 ||
                  state.head.succeededAt > state.head.attemptedAt)) ||
              [state.head.current, state.head.previous].some(
                (id) =>
                  id !== null &&
                  (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)),
              ))
          )
            throw new Error("invalid local head");
          // A persisted reference is authority for restoration. Reject the
          // entire state before reads or mutations if that authority conflicts.
          const seen = new Set<string>();
          const battles = new Map<string, BattleMetaReference>();
          for (const ref of state.references) {
            referenceExpiry(ref);
            if (
              typeof ref.battleId !== "string" ||
              typeof ref.objectId !== "string" ||
              !/^[a-f0-9]{64}$/.test(ref.objectId) ||
              !Object.hasOwn(state.objects, ref.objectId)
            )
              throw new Error("invalid local reference");
            const key = JSON.stringify([ref.battleId, ref.objectId]);
            const previous = battles.get(ref.battleId);
            if (
              seen.has(key) ||
              (previous &&
                (previous.lastManualEditAt !== ref.lastManualEditAt ||
                  previous.finishedAt !== ref.finishedAt))
            )
              throw new Error("conflicting local references");
            seen.add(key);
            battles.set(ref.battleId, ref);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          state = {
            format: "m06-synthetic-v1",
            head: null,
            objects: {},
            references: [],
          };
        }
        const result = change(state);
        if (save) {
          await mkdir(resolve(this.path, ".."), { recursive: true });
          const temporary = `${this.path}.${randomUUID()}.tmp`;
          // Open outside the cleanup scope: an exclusive-create collision must
          // never remove a file that this transaction did not create.
          const handle = await open(temporary, "wx", 0o600);
          try {
            let writeFailure: unknown;
            let writeFailed = false;
            try {
              await handle.writeFile(JSON.stringify(state));
            } catch (error) {
              writeFailed = true;
              writeFailure = error;
            }
            try {
              await handle.close();
            } catch (error) {
              if (writeFailed)
                throw new AggregateError(
                  [writeFailure, error],
                  "meta write and close failed",
                );
              throw error;
            }
            if (writeFailed) throw writeFailure;
            // Readers observe the old or new complete state, never a partial write.
            await rename(temporary, this.path);
          } catch (error) {
            // Failed writes must not leave extra copies of battle references
            // outside the repository's retention inventory.
            try {
              await unlink(temporary);
            } catch (cleanupError) {
              if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT")
                throw new AggregateError(
                  [error, cleanupError],
                  "meta write and cleanup failed",
                );
            }
            throw error;
          }
        }
        return result;
      });
    queues.set(this.path, work);
    void work
      .finally(() => {
        if (queues.get(this.path) === work) queues.delete(this.path);
      })
      .catch(() => {});
    return work;
  }
  head() {
    return this.transaction((state) => structuredClone(state.head), false);
  }
  // One immutable CAS input per battle. This inventory grants no ownership;
  // scheduled repair must independently resolve and read live M03 authority.
  battleReferences() {
    return this.transaction(
      (state) =>
        structuredClone([
          ...new Map(
            state.references.map((ref) => [ref.battleId, ref]),
          ).values(),
        ]),
      false,
    );
  }
  read(version: string) {
    if (!/^[a-f0-9]{64}$/.test(version)) throw new TypeError("invalid version");
    return this.transaction((state) => state.objects[version] ?? null, false);
  }
  create(version: string, bytes: string) {
    if (!/^[a-f0-9]{64}$/.test(version)) throw new TypeError("invalid version");
    return this.transaction((state) => {
      if (
        Object.hasOwn(state.objects, version) &&
        state.objects[version] !== bytes
      )
        throw new Error("immutable collision");
      state.objects[version] = bytes;
    });
  }
  swap(expected: Head | null, next: Head) {
    return this.transaction((state) => {
      // CAS compares the complete pointer value, not JSON property order.
      const actual = state.head;
      if (
        actual === null
          ? expected !== null
          : expected === null ||
            actual.generation !== expected.generation ||
            actual.current !== expected.current ||
            actual.previous !== expected.previous ||
            actual.attemptedAt !== expected.attemptedAt ||
            actual.succeededAt !== expected.succeededAt ||
            (actual.retryAt ?? null) !== (expected.retryAt ?? null)
      )
        return false;
      state.head = structuredClone(next);
      return true;
    });
  }
  // Reference dates are server-authoritative inputs, not restore/read times.
  retainSpecies(reference: BattleMetaReference, id: string, now: number) {
    speciesId(id);
    return this.transaction((state) => {
      if (
        !canReadReference(reference, now) ||
        (reference.finishedAt !== null && reference.finishedAt > now)
      )
        throw new Error("expired reference");
      const source = state.objects[reference.objectId];
      if (
        !source ||
        createHash("sha256").update(source).digest("hex") !== reference.objectId
      )
        throw new Error("missing snapshot");
      // Retain only the required species, never an entire historical snapshot.
      const selected = JSON.parse(source).filter(
        (entry: { speciesId: string }) => entry.speciesId === id,
      );
      if (selected.length !== 1) throw new Error("missing species");
      if (
        !Number.isSafeInteger(selected[0].fetchedAt) ||
        selected[0].fetchedAt < 0 ||
        selected[0].fetchedAt > now
      )
        throw new Error("invalid acquisition time");
      const bytes = JSON.stringify(selected);
      const objectId = createHash("sha256").update(bytes).digest("hex");
      const individual = { ...reference, objectId };
      if (
        state.references.some(
          (ref) =>
            ref.battleId === individual.battleId &&
            (ref.lastManualEditAt !== individual.lastManualEditAt ||
              ref.finishedAt !== individual.finishedAt),
        )
      )
        throw new Error("reference dates cannot be replaced");
      state.references = state.references.filter((ref) => {
        if (ref.battleId !== individual.battleId) return true;
        const entries = JSON.parse(state.objects[ref.objectId] as string);
        return !entries.some(
          (entry: { speciesId: string }) => entry.speciesId === id,
        );
      });
      state.objects[objectId] = bytes;
      state.references.push(individual);
      return structuredClone(individual);
    });
  }
  findSpeciesReference(battleId: string, id: string) {
    speciesId(id);
    return this.transaction((state) => {
      for (const ref of [...state.references].reverse()) {
        if (ref.battleId !== battleId) continue;
        const bytes = state.objects[ref.objectId];
        if (
          !bytes ||
          createHash("sha256").update(bytes).digest("hex") !== ref.objectId
        )
          continue;
        const entries = JSON.parse(bytes);
        if (entries.length === 1 && entries[0].speciesId === id)
          return structuredClone(ref);
      }
      return null;
    }, false);
  }
  // A backup is not authority: restoration requires an identical live reference.
  // Cleanup removes that authority, so old exports cannot resurrect expired data.
  restore(reference: BattleMetaReference, now: number) {
    return this.transaction((state) => {
      const authoritative = state.references.find(
        (ref) =>
          ref.battleId === reference.battleId &&
          ref.objectId === reference.objectId &&
          ref.lastManualEditAt === reference.lastManualEditAt &&
          ref.finishedAt === reference.finishedAt,
      );
      if (
        !authoritative ||
        !canReadReference(authoritative, now) ||
        (authoritative.finishedAt !== null && authoritative.finishedAt > now)
      )
        return null;
      const bytes = state.objects[authoritative.objectId];
      if (
        !bytes ||
        createHash("sha256").update(bytes).digest("hex") !==
          authoritative.objectId
      )
        return null;
      // Clock rollback must not expose a future acquisition through an older
      // live battle. Keep the reference and its original expiry unchanged.
      const entries = JSON.parse(bytes);
      if (
        !Array.isArray(entries) ||
        entries.length !== 1 ||
        !Number.isSafeInteger(entries[0]?.fetchedAt) ||
        entries[0].fetchedAt < 0 ||
        entries[0].fetchedAt > now
      )
        return null;
      return bytes;
    }, false);
  }
  // Internal server event: CAS all references for the battle together. The
  // caller supplies the accepted server time, never a backup/client timestamp.
  // This does not create authority or revive an abandoned/finished battle.
  async acceptBattleEvent(
    battleId: string,
    expected: { lastManualEditAt: number; finishedAt: number | null },
    event: "edit" | "finish",
    now: number,
  ) {
    if (event !== "edit" && event !== "finish")
      throw new TypeError("invalid battle event");
    referenceExpiry({ ...expected, battleId, objectId: "validation" });
    return this.transaction((state) => {
      const references = state.references.filter(
        (ref) => ref.battleId === battleId,
      );
      if (!references.length) return null;
      const lifetime = temporaryLifetime(
        {
          lastAcceptedEditAt: expected.lastManualEditAt,
          finishedAt: expected.finishedAt,
        },
        now,
      );
      if (
        now < expected.lastManualEditAt ||
        !lifetime.editable ||
        references.some(
          (ref) =>
            ref.lastManualEditAt !== expected.lastManualEditAt ||
            ref.finishedAt !== expected.finishedAt,
        )
      )
        return null;
      const next = references.map((ref) => ({
        ...ref,
        lastManualEditAt: event === "edit" ? now : ref.lastManualEditAt,
        finishedAt: event === "finish" ? now : null,
      }));
      // Also reject overflow before modifying any reference.
      for (const ref of next) referenceExpiry(ref);
      state.references = state.references.map(
        (ref) =>
          next.find(
            (item) =>
              item.objectId === ref.objectId && item.battleId === ref.battleId,
          ) ?? ref,
      );
      return structuredClone(next);
    });
  }
  removeRetiredReference(expected: BattleMetaReference) {
    return this.transaction((state) => {
      state.references = state.references.filter(
        (ref) =>
          !(
            ref.battleId === expected.battleId &&
            ref.lastManualEditAt === expected.lastManualEditAt &&
            ref.finishedAt === expected.finishedAt
          ),
      );
    });
  }
  // Repair a failed propagation without replaying the battle write. Both dates
  // in target must come from a live M03 read. Never recreate pruned references
  // or revive expired authority, even if the snapshot itself still exists.
  reconcileBattleReferences(
    battleId: string,
    expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
    target: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
    now: number,
  ) {
    referenceExpiry({ ...expected, battleId, objectId: "validation" });
    referenceExpiry({ ...target, battleId, objectId: "validation" });
    return this.transaction((state) => {
      const references = state.references.filter(
        (ref) => ref.battleId === battleId,
      );
      const matches = (ref: BattleMetaReference, dates: typeof target) =>
        ref.lastManualEditAt === dates.lastManualEditAt &&
        ref.finishedAt === dates.finishedAt;
      if (
        !references.length ||
        target.lastManualEditAt < expected.lastManualEditAt ||
        (expected.finishedAt !== null &&
          (target.finishedAt !== expected.finishedAt ||
            target.lastManualEditAt !== expected.lastManualEditAt)) ||
        (target.finishedAt !== null && target.finishedAt > now) ||
        !canReadReference(
          { ...target, battleId, objectId: "validation" },
          now,
        ) ||
        references.some(
          (ref) =>
            !canReadReference(ref, now) ||
            (!matches(ref, expected) && !matches(ref, target)),
        )
      )
        return null;
      const next = references.map((ref) => ({ ...ref, ...target }));
      state.references = state.references.map(
        (ref) =>
          next.find(
            (item) =>
              item.battleId === ref.battleId && item.objectId === ref.objectId,
          ) ?? ref,
      );
      return structuredClone(next);
    });
  }
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const preceding = lifecycles.get(this.path) ?? Promise.resolve();
    const work = preceding.catch(() => {}).then(action);
    lifecycles.set(this.path, work);
    void work
      .finally(() => {
        if (lifecycles.get(this.path) === work) lifecycles.delete(this.path);
      })
      .catch(() => {});
    return work;
  }
  runUpdate<T>(action: () => Promise<T>, clock: () => number) {
    return this.exclusive(async () => {
      const result = await action();
      await this.prune(clock);
      return result;
    });
  }
  cleanup(now: number | (() => number)) {
    return this.exclusive(() => this.prune(now));
  }
  private prune(time: number | (() => number)) {
    return this.transaction((state) => {
      const now = typeof time === "function" ? time() : time;
      const plan = planMetaRetention({
        now,
        current: state.head?.current ?? null,
        previous: state.head?.previous ?? null,
        objects: Object.keys(state.objects),
        references: state.references,
      });
      // Plan and mutation share the transaction with retain and pointer changes.
      state.references = state.references.filter((ref) =>
        canReadReference(ref, now),
      );
      for (const id of plan.unreferencedObjects) delete state.objects[id];
      return plan;
    });
  }
}

// Preflight shared by direct updates and scheduled reference repair. It must
// run before either storage or live authority is accessed.
export function validateLocalMetaJob(options: {
  now: number;
  enabled: boolean;
  ids: string[];
  resolveName?: SourceNameResolver;
  responseFormat?: "canonical" | "champions-current";
}) {
  if (!Number.isSafeInteger(options.now) || options.now < 0)
    throw new TypeError("invalid timestamp");
  const ids = [...options.ids];
  if (
    options.responseFormat !== undefined &&
    options.responseFormat !== "canonical" &&
    options.responseFormat !== "champions-current"
  )
    throw new TypeError("invalid meta response format");
  if (options.responseFormat === "champions-current" && !options.resolveName)
    throw new TypeError("Champions response requires a name resolver");
  if (options.enabled) {
    if (!ids.length || new Set(ids).size !== ids.length)
      throw new TypeError("invalid meta target list");
    for (const id of ids) speciesId(id);
  }
  return ids;
}

// Offline scheduler entry. The caller supplies fixture responses and a clock;
// neither a URL nor global fetch nor production credentials are accepted.
export async function updateLocalMeta(options: {
  store: LocalMetaRepository;
  now: number;
  enabled: boolean;
  ids: string[];
  catalog: Catalog;
  resolveName?: SourceNameResolver;
  responseFormat?: "canonical" | "champions-current";
  fixture: (id: string, signal: AbortSignal) => Promise<Response>;
  wait: (milliseconds: number) => Promise<void>;
  clock?: () => number;
}) {
  const {
    store,
    now,
    enabled,
    catalog,
    fixture,
    wait,
    clock = Date.now,
  } = options;
  // Reject an invalid schedule configuration before claiming the daily attempt
  // or pruning storage. Keep a stable target list across awaited acquisition.
  const ids = validateLocalMetaJob(options);
  const update = () =>
    dailyUpdate({
      store,
      now,
      enabled,
      acquire: async () => {
        const data = [];
        for (const id of ids) {
          speciesId(id);
          const raw = await acquireWithBackoff(
            () => acquireSynthetic(fixture, id, enabled, clock),
            wait,
            clock,
          );
          data.push(
            options.resolveName
              ? (options.responseFormat === "champions-current"
                  ? normalizeChampionsFixture
                  : normalizeNamedSynthetic)(
                  raw,
                  id,
                  catalog,
                  now,
                  options.resolveName,
                )
              : normalizeSynthetic(raw, id, catalog, now),
          );
        }
        return data;
      },
      quality: async (data) =>
        data.length === ids.length &&
        data.every((entry) => entry.missing.length < 6),
    });
  return enabled ? store.runUpdate(update, clock) : update();
}

export async function readLocalMeta(
  store: LocalMetaRepository,
  id: string,
  now: number,
  enabled: boolean,
) {
  speciesId(id);
  return enabled ? readMeta(store, id, now, true) : unavailable();
}

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createApi } from "../apps/api/src/app.mjs";
import {
  createDeploymentWorker,
  createWorker,
} from "../apps/api/src/worker.mjs";
import { PAYLOAD_BYTES } from "../packages/database/src/resources.mjs";
import { TemporaryBattles } from "../packages/database/src/temporary.mjs";
import { createBattleMetaReader } from "../packages/meta/src/battle";
import { createMetaCatalog } from "../packages/meta/src/catalog";
import type { Catalog } from "../packages/meta/src/index";
import {
  LocalMetaRepository,
  readLocalMeta,
  updateLocalMeta,
} from "../packages/meta/src/local";
import { readMetaMaster } from "../packages/meta/src/master";
import { parseMetaResponse } from "../packages/meta/src/response";
import { createLocalMetaRuntime } from "../packages/meta/src/runtime";
import { fileStorage } from "../scripts/master/storage.mjs";
import { updateFiles } from "../scripts/master/update.mjs";

const DAY = 86_400_000;
it("bounds meta JSON token scanning with many escaped quotes", async () => {
  const db = {
    prepare: () => ({
      bind: () => ({ first: async () => ({ status: "approved" }) }),
    }),
  };
  const auth = {
    api: { getSession: async () => ({ user: { id: "owner" } }) },
  } as unknown as Parameters<typeof createApi>[2];
  const api = createApi(db, { origin: "https://example.test" }, auth);
  const request = (body: string) =>
    api.request(
      "https://example.test/api/temporary/00000000-0000-4000-8000-000000000001/meta",
      { method: "POST", headers: { origin: "https://example.test" }, body },
      { TEMPORARY_DB: {} },
    );
  const body = JSON.stringify({ speciesId: '"'.repeat(32_000), revision: 0 });
  expect(new TextEncoder().encode(body).length).toBeLessThan(PAYLOAD_BYTES);
  const started = performance.now();
  expect((await request(body)).status).toBe(400);
  // Generous margin for CI; the former quadratic scan takes several seconds.
  expect(performance.now() - started).toBeLessThan(1000);
  for (const invalid of [
    '{"speciesId":"example","species\\u0049d":"example","revision":0}',
    '{"speciesId":"example","revision":0,"revision":0}',
    '{"speciesId":{"nested":"example"},"revision":0}',
    '{"speciesId":"unterminated\\"}',
  ]) {
    expect((await request(invalid)).status).toBe(400);
  }
  // Escaped keys and JSON whitespace still reach the unavailable runtime.
  expect(
    (await request('{"species\\u0049d" \t\r\n: "example", "revision": 0}'))
      .status,
  ).toBe(503);
});
const catalog: Catalog = {
  species: { example: "合成通常", exampleform: "合成フォルム" },
  move: { sample: "合成技" },
  held_item: {},
  ability: {},
  stat_alignment: {},
  teammate: {},
};
async function setup() {
  const root = resolve(".cache/tmp");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(resolve(root, "meta-local-"));
  return { directory, store: new LocalMetaRepository(directory) };
}
it("uses successful unchanged updates for local retained and restored battle freshness", async () => {
  const { store } = await setup();
  await updateLocalMeta(job(store, 0));
  expect(await updateLocalMeta(job(store, DAY))).toEqual({
    status: "unchanged",
  });
  let now = DAY;
  const runtime = createLocalMetaRuntime({
    ...job(store, DAY),
    clock: () => now,
  });
  const battles = {
    now: () => now,
    read: async () => ({
      revision: 0,
      lastAcceptedEditAt: 0,
      finishedAt: null,
    }),
  } as unknown as TemporaryBattles;
  const read = (retain: boolean) =>
    runtime.battleMeta(battles, "owner", "battle", 0, "example", retain);
  expect(await read(true)).toMatchObject({
    status: "fresh",
    data: { fetchedAt: 0 },
  });
  expect(await read(false)).toMatchObject({
    status: "fresh",
    data: { fetchedAt: 0 },
  });
  now = 2 * DAY;
  expect(await read(false)).toMatchObject({
    status: "stale",
    data: { fetchedAt: 0 },
  });
});

describe("approved battle meta HTTP contract", () => {
  it.each([
    "owner",
    "read",
  ])("cleans expired references and continues independent repairs after %s lookup failure", async (failure) => {
    const { store } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    for (const battleId of ["broken", "independent"]) {
      await store.retainSpecies(
        {
          battleId,
          objectId: head.current,
          lastManualEditAt: 0,
          finishedAt: 0,
        },
        "example",
        0,
      );
    }
    let now = 7 * DAY - 1;
    const read = vi.fn(async () => {
      now = 7 * DAY;
      throw new Error("read failed");
    });
    const owner = vi.fn(async (id: string) => {
      if (failure === "owner" && id === "broken")
        throw new Error("owner failed");
      return "owner";
    });
    const battles = { read } as unknown as TemporaryBattles;
    const runtime = createLocalMetaRuntime({
      ...job(store, now),
      clock: () => now,
      battles,
      battleOwner: owner,
    });
    await expect(runtime.scheduled({ cron: "0 0 * * *" })).rejects.toThrow(
      "meta schedule failed",
    );
    expect(owner).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(failure === "owner" ? 1 : 2);
    expect(await store.battleReferences()).toEqual([]);
    expect((await store.head())?.attemptedAt).toBe(0);
    expect(await store.findSpeciesReference("broken", "example")).toBeNull();
  });

  it("reports both repair and cleanup failures", async () => {
    const { store } = await setup();
    const repair = new Error("inventory failed");
    const cleanup = new Error("cleanup failed");
    store.battleReferences = async () => {
      throw repair;
    };
    store.cleanup = async () => {
      throw cleanup;
    };
    const runtime = createLocalMetaRuntime({
      ...job(store, 0),
      clock: () => 0,
      battles: {} as TemporaryBattles,
      battleOwner: async () => "owner",
    });
    await expect(
      runtime.scheduled({ cron: "0 0 * * *" }),
    ).rejects.toMatchObject({
      errors: [repair, cleanup],
    });
  });

  it.each([
    false,
    true,
  ])("repairs failed propagation including recovery after expiry (%s)", async (delayed) => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const sql = new DatabaseSync(":memory:");
    sql.exec(
      await readFile(
        "packages/database/temporary-migrations/0000_temporary.sql",
        "utf8",
      ),
    );
    let now = 1000;
    const battles = new TemporaryBattles(
      {
        prepare(query: string) {
          return {
            bind(...args: (string | number | null)[]) {
              return {
                first: async () => sql.prepare(query).get(...args) ?? null,
              };
            },
          };
        },
      },
      () => now,
    );
    const path = resolve(directory, "m06-synthetic.json");
    try {
      await battles.create("owner", "repair", {});
      const runtime = createLocalMetaRuntime({
        ...job(store, now),
        clock: () => now,
        battles,
      });
      const original = await runtime.retainBattle(
        "owner",
        "repair",
        0,
        head.current,
        "example",
      );
      await runtime.retainBattle(
        "owner",
        "repair",
        0,
        head.current,
        "exampleform",
      );
      if (!original) throw new Error("missing reference");
      store.acceptBattleEvent = async () => {
        throw new Error("disk failure");
      };
      now++;
      expect(await runtime.changeBattle("owner", "repair", 0, "edit")).toEqual({
        battle: { id: "repair", revision: 1 },
        references: null,
      });
      const editedAt = now;
      expect(await runtime.restoreBattle("owner", 1, original)).toBeNull();
      const reopened = new LocalMetaRepository(directory);
      const inventory = await reopened.battleReferences();
      expect(inventory).toHaveLength(1);
      if (!inventory[0]) throw new Error("missing inventory");
      inventory[0].lastManualEditAt++;
      expect((await reopened.battleReferences())[0]?.lastManualEditAt).toBe(
        1000,
      );
      let owner: string | null = "other";
      let lookups = 0;
      const retry = createLocalMetaRuntime({
        ...job(reopened, now),
        clock: () => now,
        battles,
        battleOwner: async () => {
          lookups++;
          return owner;
        },
      });
      const before = await readFile(path, "utf8");
      // Invalid daily configuration must not repair the pending propagation
      // before updateLocalMeta rejects it. Use the real live owner here.
      for (const invalid of [
        { ids: [] },
        { ids: ["example", "example"] },
        { ids: ["bad/id"] },
        { responseFormat: "champions-current" as const },
        { clock: () => NaN },
        { clock: () => -1 },
        { clock: () => 0.5 },
      ]) {
        const invalidRuntime = createLocalMetaRuntime({
          ...job(reopened, now),
          clock: () => now,
          battles,
          battleOwner: async () => {
            lookups++;
            return "owner";
          },
          ...invalid,
        });
        await expect(
          invalidRuntime.scheduled({ cron: "0 0 * * *" }),
        ).rejects.toThrow();
        expect(lookups).toBe(0);
        expect(await readFile(path, "utf8")).toBe(before);
        expect((await battles.read("owner", "repair"))?.revision).toBe(1);
      }
      await expect(retry.scheduled({ cron: "unknown" })).rejects.toThrow(
        "unknown",
      );
      expect(lookups).toBe(0);
      expect(await readFile(path, "utf8")).toBe(before);
      expect(await retry.scheduled({ cron: "0 0 * * *" })).toEqual({
        status: "not-due",
      });
      expect(await readFile(path, "utf8")).toBe(before);
      owner = null;
      await retry.scheduled({ cron: "0 0 * * *" });
      expect(await readFile(path, "utf8")).toBe(before);
      owner = "owner";
      const reconcile = reopened.reconcileBattleReferences.bind(reopened);
      reopened.reconcileBattleReferences = async () => {
        throw new Error("disk failure");
      };
      await expect(retry.scheduled({ cron: "0 0 * * *" })).rejects.toThrow(
        "disk failure",
      );
      expect(await readFile(path, "utf8")).toBe(before);
      expect((await battles.read("owner", "repair"))?.revision).toBe(1);
      reopened.reconcileBattleReferences = reconcile;
      now++;
      expect(await retry.scheduled({ cron: "0 0 * * *" })).toEqual({
        status: "not-due",
      });
      expect((await battles.read("owner", "repair"))?.revision).toBe(1);
      for (const id of ["example", "exampleform"]) {
        const ref = await reopened.findSpeciesReference("repair", id);
        expect(ref?.lastManualEditAt).toBe(editedAt);
        if (!ref) throw new Error("missing repaired reference");
        expect(await retry.restoreBattle("owner", 1, ref)).not.toBeNull();
      }
      // Repeated runs and a restarted host keep the original accepted dates.
      const repairedBytes = await readFile(path, "utf8");
      await retry.scheduled({ cron: "0 0 * * *" });
      expect(await readFile(path, "utf8")).toBe(repairedBytes);
      await battles.finish("owner", "repair", 1);
      const finishedAt = now;
      if (delayed) {
        now = finishedAt + 7 * DAY;
        expect(await battles.read("owner", "repair")).toBeNull();
        await reopened.removeRetiredReference({ ...original, finishedAt });
        expect(await reopened.battleReferences()).not.toEqual([]);
        owner = "intruder";
        await retry.scheduled({ cron: "0 0 * * *" });
        expect(await reopened.battleReferences()).not.toEqual([]);
        owner = "owner";
        await retry.scheduled({ cron: "0 0 * * *" });
        expect(await reopened.battleReferences()).toEqual([]);
        expect(await reopened.read(original.objectId)).toBeNull();
        return;
      }
      now++;
      await retry.scheduled({ cron: "0 0 * * *" });
      expect((await reopened.battleReferences())[0]).toMatchObject({
        lastManualEditAt: editedAt,
        finishedAt,
      });
      expect((await battles.read("owner", "repair"))?.revision).toBe(2);
      const disabled = createLocalMetaRuntime({
        ...job(reopened, now),
        enabled: false,
        clock: () => now,
        battles,
        battleOwner: async () => {
          throw new Error("disabled lookup");
        },
      });
      expect(await disabled.scheduled({ cron: "0 0 * * *" })).toEqual({
        status: "disabled",
      });
      now = finishedAt + 7 * DAY;
      await retry.scheduled({ cron: "0 0 * * *" });
      expect(await reopened.battleReferences()).toEqual([]);
      expect(
        await retry.restoreBattle("owner", 2, {
          ...original,
          lastManualEditAt: editedAt,
          finishedAt,
        }),
      ).toBeNull();
      expect(() =>
        createLocalMetaRuntime({
          ...job(store, now),
          clock: () => now,
          battleOwner: async () => "owner",
        }),
      ).toThrow("requires authority");
    } finally {
      sql.close();
    }
  });
  it("retains only selected species and restores with live ownership, revision and expiry", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0, 0));
    const sql = new DatabaseSync(":memory:");
    sql.exec(
      await readFile(
        "packages/database/temporary-migrations/0000_temporary.sql",
        "utf8",
      ),
    );
    const temporary = {
      prepare(query: string) {
        return {
          bind(...args: (string | number | null)[]) {
            return {
              first: async () => sql.prepare(query).get(...args) ?? null,
            };
          },
        };
      },
    };
    let now = 1000;
    let owner: string | null = "owner";
    let approved = true;
    const db = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({ status: approved ? "approved" : "pending" }),
        }),
      }),
    };
    const auth = {
      api: { getSession: async () => (owner ? { user: { id: owner } } : null) },
    } as unknown as Parameters<typeof createApi>[2];
    const battleId = "00000000-0000-4000-8000-000000000001";
    const battles = new TemporaryBattles(temporary, () => now);
    const runtime = createLocalMetaRuntime({
      ...job(store, now),
      clock: () => now,
    });
    const api = createApi(
      db,
      { origin: "https://example.test" },
      auth,
      () => now,
      runtime.read,
      runtime.propagateBattle,
      runtime.battleMeta,
    );
    const request = (
      method = "GET",
      revision = 0,
      id = "example",
      extra = "",
    ) =>
      api.request(
        `https://example.test/api/temporary/${battleId}/meta${method === "GET" ? `?speciesId=${id}&revision=${revision}${extra}` : extra}`,
        {
          method,
          headers: { origin: "https://example.test" },
          ...(method === "POST"
            ? { body: JSON.stringify({ speciesId: id, revision }) }
            : {}),
        },
        { TEMPORARY_DB: temporary },
      );
    try {
      await battles.create("owner", battleId, {});
      expect((await request()).status).toBe(404);
      owner = null;
      expect((await request("POST")).status).toBe(401);
      owner = "owner";
      approved = false;
      expect((await request("POST")).status).toBe(403);
      approved = true;
      expect((await request("POST", 1)).status).toBe(409);
      expect(
        (
          await api.request(
            `https://example.test/api/temporary/${battleId}/meta`,
            {
              method: "POST",
              headers: { origin: "https://example.test" },
              body: '{"speciesId":"exampleform","speciesId":"example","revision":0}',
            },
            { TEMPORARY_DB: temporary },
          )
        ).status,
      ).toBe(400);
      for (const input of [
        { speciesId: "example", revision: 0, objectId: "a".repeat(64) },
        { speciesId: "example", revision: -1 },
        { speciesId: "example", revision: "0" },
      ]) {
        expect(
          (
            await api.request(
              `https://example.test/api/temporary/${battleId}/meta`,
              {
                method: "POST",
                headers: { origin: "https://example.test" },
                body: JSON.stringify(input),
              },
              { TEMPORARY_DB: temporary },
            )
          ).status,
        ).toBe(400);
      }
      expect(
        (
          await api.request(
            `https://example.test/api/temporary/${battleId}/meta`,
            {
              method: "POST",
              headers: { origin: "https://other.test" },
              body: JSON.stringify({ speciesId: "example", revision: 0 }),
            },
            { TEMPORARY_DB: temporary },
          )
        ).status,
      ).toBe(403);
      expect((await request("GET", 0, "example", "&extra=1")).status).toBe(400);
      expect(
        (await request("GET", 0, "example", "&speciesId=example")).status,
      ).toBe(400);
      expect((await request("POST", 0, "example", "?extra=1")).status).toBe(
        400,
      );
      const selected = await request("POST");
      expect(selected.status).toBe(200);
      expect(selected.headers.get("cache-control")).toBe("no-store");
      const value = parseMetaResponse(await selected.json(), "example");
      expect(value.data?.groups.move[0]?.percentage).toBe(0);
      const ref = await store.findSpeciesReference(battleId, "example");
      if (!ref) throw new Error("missing reference");
      expect(JSON.parse((await store.read(ref.objectId)) ?? "[]")).toHaveLength(
        1,
      );
      expect(
        await store.findSpeciesReference(battleId, "exampleform"),
      ).toBeNull();
      owner = "other";
      expect((await request()).status).toBe(404);
      expect((await request("POST")).status).toBe(409);
      owner = "owner";
      const persisted = await readFile(
        resolve(directory, "m06-synthetic.json"),
        "utf8",
      );
      expect(await (await request()).json()).toEqual(value);
      expect(
        await readFile(resolve(directory, "m06-synthetic.json"), "utf8"),
      ).toBe(persisted);
      const reopened = createLocalMetaRuntime({
        ...job(new LocalMetaRepository(directory), now),
        clock: () => now,
      });
      expect(
        await reopened.battleMeta(
          battles,
          "owner",
          battleId,
          0,
          "example",
          false,
        ),
      ).toEqual(value);
      now = 2000;
      await battles.edit("owner", battleId, 0, {});
      expect((await request()).status).toBe(404);
      expect((await request("GET", 1)).status).toBe(404);
      await runtime.propagateBattle(battles, "owner", battleId, 1, {
        lastManualEditAt: 1000,
        finishedAt: null,
      });
      expect((await request("GET", 1)).status).toBe(200);
      await battles.finish("owner", battleId, 1);
      await runtime.propagateBattle(battles, "owner", battleId, 2, {
        lastManualEditAt: 2000,
        finishedAt: null,
      });
      now = 2000 + 7 * DAY - 1;
      expect((await request("GET", 2)).status).toBe(200);
      now++;
      expect((await request("GET", 2)).status).toBe(404);
      expect((await request("POST", 2)).status).toBe(409);
      const disabled = createApi(
        db,
        { origin: "https://example.test" },
        auth,
        () => now,
      );
      expect(
        (
          await disabled.request(
            `https://example.test/api/temporary/${battleId}/meta?speciesId=example&revision=2`,
            {},
            { TEMPORARY_DB: temporary },
          )
        ).status,
      ).toBe(503);
    } finally {
      sql.close();
    }
  });
});
function job(store: LocalMetaRepository, now: number, percentage = 50) {
  return {
    store,
    now,
    clock: () => now,
    enabled: true,
    ids: ["example", "exampleform"],
    catalog,
    fixture: async (id: string) =>
      Response.json({
        showdownId: id,
        format: "Singles",
        season: "Current",
        date: null,
        rows: [
          {
            category: "move",
            rank: 1,
            name: "sample",
            percentage_value: percentage,
            percentage: `${percentage}%`,
          },
        ],
      }),
    wait: async () => {},
  };
}
describe("M06 offline persisted lifecycle", () => {
  it.each([
    "edit",
    "finish",
  ] as const)("prunes expired references after a battle %s during acquisition", async (event) => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const original = (await store.head())?.current as string;
    await store.retainSpecies(
      {
        battleId: "expired",
        objectId: original,
        lastManualEditAt: 0,
        finishedAt: 0,
      },
      "example",
      0,
    );
    await updateLocalMeta(job(store, DAY, 60));
    const reference = await store.retainSpecies(
      {
        battleId: "active",
        objectId: (await store.head())?.current as string,
        lastManualEditAt: DAY,
        finishedAt: null,
      },
      "example",
      DAY,
    );
    let now = 7 * DAY - 1;
    const startedAt = now;
    const options = job(store, startedAt, 70);
    const other = new LocalMetaRepository(directory);
    let changed = false;
    const result = await updateLocalMeta({
      ...options,
      clock: () => now,
      fixture: async (id) => {
        if (!changed) {
          changed = true;
          now = 7 * DAY;
          expect(
            await other.acceptBattleEvent("active", reference, event, now),
          ).toHaveLength(1);
        }
        return options.fixture(id);
      },
    });
    expect(result).toEqual({ status: "updated" });
    expect(await readLocalMeta(other, "example", now, true)).toMatchObject({
      data: { fetchedAt: startedAt },
    });
    expect(await other.read(original)).toBeNull();
    const state = JSON.parse(
      await readFile(resolve(directory, "m06-synthetic.json"), "utf8"),
    );
    expect(state.references).toEqual([
      {
        ...reference,
        lastManualEditAt: event === "edit" ? now : DAY,
        finishedAt: event === "finish" ? now : null,
      },
    ]);
  });
  it("rejects future acquisitions on retain and restore without changing persisted authority", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 1000));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const input = {
      battleId: "rollback",
      objectId: head.current,
      lastManualEditAt: 0,
      finishedAt: null,
    };
    const path = resolve(directory, "m06-synthetic.json");
    const beforeRetain = await readFile(path, "utf8");
    await expect(store.retainSpecies(input, "example", 999)).rejects.toThrow(
      "invalid acquisition time",
    );
    expect(await readFile(path, "utf8")).toBe(beforeRetain);
    const ref = await store.retainSpecies(input, "example", 1000);
    const beforeRestore = await readFile(path, "utf8");
    const reopened = new LocalMetaRepository(directory);
    expect(await reopened.restore(ref, 999)).toBeNull();
    expect(await readFile(path, "utf8")).toBe(beforeRestore);
    const bytes = await reopened.restore(ref, 1000);
    expect(JSON.parse(bytes as string)[0].fetchedAt).toBe(1000);
    expect(await readFile(path, "utf8")).toBe(beforeRestore);
    expect(await reopened.restore(ref, 37 * DAY)).toBeNull();
  });

  it("propagates HTTP edit and finish into persisted references using M03 authority", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const sql = new DatabaseSync(":memory:");
    sql.exec(
      await readFile(
        "packages/database/temporary-migrations/0000_temporary.sql",
        "utf8",
      ),
    );
    const db = {
      prepare(query: string) {
        return {
          bind(...args: (string | number | null)[]) {
            return {
              first: async () => sql.prepare(query).get(...args) ?? null,
            };
          },
        };
      },
    };
    let now = 1000;
    const battles = new TemporaryBattles(db, () => now);
    const runtime = createLocalMetaRuntime({
      ...job(store, now),
      clock: () => now,
      battles,
    });
    const id = "00000000-0000-4000-8000-000000000001";
    const payload = {
      schemaVersion: 1,
      revision: 0,
      pokemonId: id,
      moves: [],
      abilityId: null,
      itemId: null,
    };
    let owner = "owner";
    const api = createApi(
      {
        prepare: () => ({
          bind: () => ({ first: async () => ({ status: "approved" }) }),
        }),
      },
      { origin: "https://example.test" },
      {
        api: { getSession: async () => ({ user: { id: owner } }) },
      } as unknown as Parameters<typeof createApi>[2],
      () => now,
      undefined,
      runtime.propagateBattle,
    );
    const request = (operation: string, input: unknown) =>
      api.request(
        `https://example.test/api/temporary/${id}/${operation}`,
        {
          method: "POST",
          headers: { origin: "https://example.test" },
          body: JSON.stringify(input),
        },
        { TEMPORARY_DB: db },
      );
    try {
      await battles.writeEnvelope(owner, id, payload);
      const original = await runtime.retainBattle(
        owner,
        id,
        0,
        head.current,
        "example",
      );
      if (!original) throw new Error("missing reference");
      now = 2000;
      owner = "other";
      expect((await request("edit", { revision: 0, payload })).status).toBe(
        409,
      );
      owner = "owner";
      expect(await runtime.restoreBattle(owner, 0, original)).not.toBeNull();
      expect((await request("edit", { revision: 0, payload })).status).toBe(
        200,
      );
      expect(await runtime.restoreBattle(owner, 1, original)).toBeNull();
      const edited = { ...original, lastManualEditAt: now };
      expect(await runtime.restoreBattle(owner, 1, edited)).not.toBeNull();
      now = 3000;
      expect((await request("finish", { revision: 1 })).status).toBe(200);
      const finished = { ...edited, finishedAt: now };
      const reopened = new LocalMetaRepository(directory);
      expect(await reopened.restore(finished, now)).not.toBeNull();
      expect(await runtime.restoreBattle(owner, 2, edited)).toBeNull();
      now += 7 * DAY;
      expect(await runtime.restoreBattle(owner, 2, finished)).toBeNull();
      expect(await reopened.restore(finished, now)).toBeNull();
    } finally {
      sql.close();
    }
  });
  it("persists Champions-shaped invented responses and preserves the good version on schema drift", async () => {
    const { store, directory } = await setup();
    let broken = false;
    const options = {
      ...job(store, 0),
      responseFormat: "champions-current" as const,
      resolveName: (_kind: keyof Catalog, name: string) =>
        name === "Invented Move" ? "sample" : name,
      fixture: async (id: string) =>
        Response.json({
          showdownId: id,
          format: "Singles",
          season: "Current",
          date: null,
          source: "private/source.csv",
          columns: ["opaque upstream metadata"],
          rows: [
            {
              column_position: broken ? 2 : 1,
              category: "move",
              rank: 1,
              name: "Invented Move",
              percentage: "0%",
              percentage_value: 0,
            },
          ],
        }),
    };
    expect(await updateLocalMeta(options)).toEqual({ status: "updated" });
    const first = await readLocalMeta(store, "exampleform", 0, true);
    expect(first.data?.groups.move[0]).toMatchObject({
      id: "sample",
      label: "合成技",
      percentage: 0,
    });
    expect(first.data?.sourceDate).toBeNull();
    expect(
      await readFile(resolve(directory, "m06-synthetic.json"), "utf8"),
    ).not.toContain("private/source.csv");
    broken = true;
    expect(await updateLocalMeta({ ...options, now: DAY })).toMatchObject({
      status: "failed",
    });
    const restored = await readLocalMeta(
      new LocalMetaRepository(directory),
      "exampleform",
      DAY,
      true,
    );
    expect(restored.version).toBe(first.version);
    expect(restored.data).toEqual(first.data);
    const { resolveName: _resolveName, ...withoutResolver } = options;
    await expect(updateLocalMeta(withoutResolver)).rejects.toThrow(
      "name resolver",
    );
  });

  it("rejects invalid daily targets without consuming the attempt or touching storage", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const path = resolve(directory, "m06-synthetic.json");
    const before = await readFile(path, "utf8");
    for (const ids of [
      [],
      ["example", "example"],
      ["Example"],
      ["../example"],
    ]) {
      let acquired = false;
      await expect(
        updateLocalMeta({
          ...job(store, DAY),
          ids,
          fixture: async () => {
            acquired = true;
            throw new Error("unexpected acquisition");
          },
        }),
      ).rejects.toThrow();
      expect(acquired).toBe(false);
      expect(await readFile(path, "utf8")).toBe(before);
    }
    expect(await updateLocalMeta(job(store, DAY))).toEqual({
      status: "unchanged",
    });
  });

  it("keeps the configured species stable while an acquisition is pending", async () => {
    const { store } = await setup();
    const options = job(store, 0);
    const fixture = options.fixture;
    const acquired: string[] = [];
    options.fixture = async (id) => {
      acquired.push(id);
      // A host configuration edit must apply to the next run, not this one.
      options.ids.splice(0, options.ids.length, "example");
      return fixture(id);
    };
    expect(await updateLocalMeta(options)).toEqual({ status: "updated" });
    expect(acquired).toEqual(["example", "exampleform"]);
    expect(await readLocalMeta(store, "exampleform", 0, true)).toMatchObject({
      status: "fresh",
    });
  });

  it("repairs all live references atomically without resurrecting expired or removed authority", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const dates = { lastManualEditAt: 1000, finishedAt: null };
    for (const id of ["example", "exampleform"])
      await store.retainSpecies(
        { ...dates, battleId: "repair", objectId: head.current },
        id,
        1000,
      );
    const target = { lastManualEditAt: 2000, finishedAt: null };
    const path = resolve(directory, "m06-synthetic.json");
    const unchanged = await readFile(path, "utf8");
    expect(
      await store.reconcileBattleReferences(
        "repair",
        { ...dates, lastManualEditAt: 999 },
        target,
        2000,
      ),
    ).toBeNull();
    expect(
      await store.reconcileBattleReferences(
        "repair",
        dates,
        { ...target, lastManualEditAt: 999 },
        2000,
      ),
    ).toBeNull();
    expect(
      await store.reconcileBattleReferences(
        "repair",
        dates,
        { ...target, finishedAt: 2001 },
        2000,
      ),
    ).toBeNull();
    expect(await readFile(path, "utf8")).toBe(unchanged);
    const refs = await store.reconcileBattleReferences(
      "repair",
      dates,
      target,
      2000,
    );
    expect(refs).toHaveLength(2);
    for (const ref of refs ?? []) {
      expect(ref.lastManualEditAt).toBe(2000);
      expect(
        await new LocalMetaRepository(directory).restore(ref, 2000),
      ).not.toBeNull();
    }
    const repairedBytes = await readFile(path, "utf8");
    // A live replacement cannot revive references at their own expiry boundary.
    const expiry = 2000 + 37 * DAY;
    expect(
      await store.reconcileBattleReferences(
        "repair",
        target,
        { lastManualEditAt: expiry, finishedAt: null },
        expiry,
      ),
    ).toBeNull();
    expect(await readFile(path, "utf8")).toBe(repairedBytes);
    await store.cleanup(expiry);
    const cleanedBytes = await readFile(path, "utf8");
    expect(
      await store.reconcileBattleReferences(
        "repair",
        target,
        { lastManualEditAt: expiry, finishedAt: null },
        expiry,
      ),
    ).toBeNull();
    expect(await readFile(path, "utf8")).toBe(cleanedBytes);
  });
  it("propagates accepted M03 edits and finishes, preserving committed revisions on failure", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const sql = new DatabaseSync(":memory:");
    sql.exec(
      await readFile(
        "packages/database/temporary-migrations/0000_temporary.sql",
        "utf8",
      ),
    );
    let now = 1000;
    const battles = new TemporaryBattles(
      {
        prepare(query: string) {
          return {
            bind(...args: (string | number | null)[]) {
              return {
                first: async () => sql.prepare(query).get(...args) ?? null,
              };
            },
          };
        },
      },
      () => now,
    );
    const runtime = createLocalMetaRuntime({
      ...job(store, now),
      battles,
      // A different host clock must never replace M03's accepted timestamp.
      clock: () => now + DAY,
    });
    try {
      await battles.create("owner", "battle", {});
      const ref = await runtime.retainBattle(
        "owner",
        "battle",
        0,
        head.current,
        "example",
      );
      if (!ref) throw new Error("missing reference");
      await runtime.retainBattle(
        "owner",
        "battle",
        0,
        head.current,
        "exampleform",
      );
      const path = resolve(directory, "m06-synthetic.json");
      const unchanged = await readFile(path, "utf8");
      expect(
        await runtime.changeBattle("other", "battle", 0, "edit"),
      ).toBeNull();
      expect(
        await runtime.changeBattle("owner", "battle", 1, "edit"),
      ).toBeNull();
      expect(await readFile(path, "utf8")).toBe(unchanged);
      now = 2000;
      const edited = await runtime.changeBattle("owner", "battle", 0, "edit", {
        manual: true,
      });
      expect(edited?.battle.revision).toBe(1);
      expect(edited?.references).toHaveLength(2);
      for (const reference of edited?.references ?? []) {
        expect(reference.lastManualEditAt).toBe(2000);
        expect(
          await runtime.restoreBattle("owner", 1, reference),
        ).not.toBeNull();
      }
      expect(await runtime.restoreBattle("owner", 1, ref)).toBeNull();
      now = 3000;
      const finished = await runtime.changeBattle(
        "owner",
        "battle",
        1,
        "finish",
      );
      expect(finished?.battle.revision).toBe(2);
      const finishedRef = finished?.references?.[0];
      if (!finishedRef) throw new Error("missing finished reference");
      expect(finishedRef).toMatchObject({
        lastManualEditAt: 2000,
        finishedAt: 3000,
      });
      expect(
        await runtime.changeBattle("owner", "battle", 2, "finish"),
      ).toBeNull();
      const reopened = new LocalMetaRepository(directory);
      expect(
        await reopened.restore(finishedRef, 3000 + 7 * DAY - 1),
      ).not.toBeNull();
      expect(await reopened.restore(finishedRef, 3000 + 7 * DAY)).toBeNull();

      await battles.create("owner", "failure", {});
      const failureRef = await runtime.retainBattle(
        "owner",
        "failure",
        0,
        head.current,
        "example",
      );
      if (!failureRef) throw new Error("missing failure reference");
      const acceptEvent = store.acceptBattleEvent.bind(store);
      store.acceptBattleEvent = async () => {
        throw new Error("disk failure");
      };
      now++;
      expect(await runtime.changeBattle("owner", "failure", 0, "edit")).toEqual(
        {
          battle: { id: "failure", revision: 1 },
          references: null,
        },
      );
      expect((await battles.read("owner", "failure"))?.revision).toBe(1);
      expect(
        await runtime.changeBattle("owner", "failure", 0, "edit"),
      ).toBeNull();
      store.acceptBattleEvent = acceptEvent;
      const beforeRepair = await readFile(path, "utf8");
      expect(
        await runtime.reconcileBattle("other", "failure", 1, failureRef),
      ).toBeNull();
      expect(
        await runtime.reconcileBattle("owner", "failure", 0, failureRef),
      ).toBeNull();
      expect(await readFile(path, "utf8")).toBe(beforeRepair);
      const repaired = await runtime.reconcileBattle(
        "owner",
        "failure",
        1,
        failureRef,
      );
      expect(repaired).toEqual([{ ...failureRef, lastManualEditAt: now }]);
      expect((await battles.read("owner", "failure"))?.revision).toBe(1);
      expect(
        await runtime.reconcileBattle("owner", "failure", 1, failureRef),
      ).toEqual(repaired);
      expect(await runtime.restoreBattle("owner", 1, failureRef)).toBeNull();
      if (!repaired?.[0]) throw new Error("missing repaired reference");
      expect(
        await runtime.restoreBattle("owner", 1, repaired[0]),
      ).not.toBeNull();
      // Repair finish propagation without repeating finish or using retry time.
      now++;
      await battles.finish("owner", "failure", 1);
      const finishedAt = now;
      now += DAY;
      const repairFinished = await runtime.reconcileBattle(
        "owner",
        "failure",
        2,
        repaired[0],
      );
      expect(repairFinished).toEqual([{ ...repaired[0], finishedAt }]);
      expect(
        await runtime.reconcileBattle("owner", "failure", 2, {
          ...repaired[0],
          finishedAt: finishedAt - 1,
        }),
      ).toBeNull();
      const repairBytes = await readFile(path, "utf8");
      now = finishedAt + 7 * DAY;
      expect(
        await runtime.reconcileBattle("owner", "failure", 2, repaired[0]),
      ).toBeNull();
      expect(await readFile(path, "utf8")).toBe(repairBytes);
      now = finishedAt + 1;
      await expect(
        createLocalMetaRuntime({
          ...job(store, now),
          clock: () => now,
          battles,
          enabled: false,
        }).changeBattle("owner", "failure", 1, "edit"),
      ).rejects.toThrow("disabled");
      await expect(
        createLocalMetaRuntime({
          ...job(store, now),
          clock: () => now,
        }).changeBattle("owner", "failure", 1, "edit"),
      ).rejects.toThrow("authority unavailable");

      await battles.create("owner", "racing", {});
      const racingRef = await runtime.retainBattle(
        "owner",
        "racing",
        0,
        head.current,
        "example",
      );
      if (!racingRef) throw new Error("missing racing reference");
      store.acceptBattleEvent = async (...args) => {
        const references = await acceptEvent(...args);
        now++;
        await battles.edit("owner", "racing", 1, {});
        return references;
      };
      now++;
      const acceptedAt = now;
      expect(await runtime.changeBattle("owner", "racing", 0, "edit")).toEqual({
        battle: { id: "racing", revision: 1 },
        references: null,
      });
      expect(
        await runtime.restoreBattle("owner", 2, {
          ...racingRef,
          lastManualEditAt: acceptedAt,
        }),
      ).toBeNull();
      const reconcile = store.reconcileBattleReferences.bind(store);
      store.reconcileBattleReferences = async (...args) => {
        const references = await reconcile(...args);
        now++;
        await battles.edit("owner", "racing", 2, {});
        return references;
      };
      expect(
        await runtime.reconcileBattle("owner", "racing", 2, {
          ...racingRef,
          lastManualEditAt: acceptedAt,
        }),
      ).toBeNull();
    } finally {
      sql.close();
    }
  });
  it("reads an M01 promoted master into daily statistics without losing forms", async () => {
    const { store, directory } = await setup();
    const masterDirectory = resolve(directory, "master");
    expect(
      (
        await updateFiles(
          "tests/fixtures/master/synthetic-v1.json",
          "tests/fixtures/master/manifest-v1.json",
          masterDirectory,
        )
      ).status,
    ).toBe("updated");
    const storage = fileStorage(masterDirectory);
    const pointer = await storage.latest();
    const bridge = await readMetaMaster(storage, pointer, []);
    expect(bridge.dataVersion).toBe("synthetic-1");
    expect(bridge.resolve("species", "試験")).toBe("form");
    expect(bridge.resolve("teammate", "テスト")).toBe("base");
    const input = {
      ...job(store, 0),
      ids: ["form"],
      catalog: bridge.catalog,
      resolveName: bridge.resolve,
      fixture: async () =>
        Response.json({
          showdownId: "試験",
          format: "Singles",
          season: "Current",
          date: null,
          rows: [
            {
              category: "move",
              rank: 1,
              name: "技一",
              percentage: "0%",
              percentage_value: 0,
            },
          ],
        }),
    };
    expect(await updateLocalMeta(input)).toEqual({ status: "updated" });
    const result = await readLocalMeta(
      new LocalMetaRepository(directory),
      "form",
      0,
      true,
    );
    expect(result.data?.groups.move[0]).toMatchObject({
      id: "first",
      label: "技一",
      percentage: 0,
    });
    expect(result.data?.speciesId).toBe("form");
    await expect(readMetaMaster(storage, null, [])).rejects.toThrow(
      "Master unavailable",
    );
    await expect(
      readMetaMaster(storage, { ...pointer, dataVersion: "wrong" }, []),
    ).rejects.toThrow("Read version mismatch");
    await expect(
      readMetaMaster(storage, { ...pointer, sha256: "0".repeat(64) }, []),
    ).rejects.toThrow("Read hash mismatch");
    expect((await store.head())?.current).toBe(result.version);
  });
  it("normalizes source names through daily persistence and preserves the old version on unknown names", async () => {
    const { store, directory } = await setup();
    const bridge = createMetaCatalog({
      species: [
        { id: "example", nameJa: "合成通常", aliases: ["Example"] },
        {
          id: "exampleform",
          nameJa: "合成フォルム",
          aliases: ["Example-Form"],
        },
      ],
      move: [{ id: "sample", nameJa: "合成技", aliases: ["Sample Move"] }],
      held_item: [],
      ability: [],
      stat_alignment: [],
    });
    let name = "Sample Move";
    const options = {
      ...job(store, 0),
      catalog: bridge.catalog,
      resolveName: bridge.resolve,
      fixture: async (id: string) =>
        Response.json({
          showdownId: id === "example" ? "Example" : "Example-Form",
          format: "Singles",
          season: "Current",
          date: null,
          rows: [
            {
              category: "move",
              rank: 1,
              name,
              percentage: "0%",
              percentage_value: 0,
            },
          ],
        }),
    };
    expect(await updateLocalMeta(options)).toEqual({ status: "updated" });
    const reopened = new LocalMetaRepository(directory);
    const current = await readLocalMeta(reopened, "exampleform", 0, true);
    expect(current.data?.speciesId).toBe("exampleform");
    expect(current.data?.groups.move[0]).toMatchObject({
      id: "sample",
      label: "合成技",
      percentage: 0,
    });
    name = "Unknown Move";
    expect(await updateLocalMeta({ ...options, now: DAY })).toEqual({
      status: "failed",
    });
    const stale = await readLocalMeta(reopened, "exampleform", DAY, true);
    expect(stale.status).toBe("stale");
    expect(stale.version).toBe(current.version);
    expect(stale.data).toEqual(current.data);
  });
  it("checks M03 owner, revision and lifecycle before and after restoring a reference", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing head");
    const sql = new DatabaseSync(":memory:");
    sql.exec(
      await readFile(
        "packages/database/temporary-migrations/0000_temporary.sql",
        "utf8",
      ),
    );
    let now = 1000;
    const battles = new TemporaryBattles(
      {
        prepare(query: string) {
          return {
            bind(...args: (string | number | null)[]) {
              return {
                first: async () => sql.prepare(query).get(...args) ?? null,
              };
            },
          };
        },
      },
      () => now,
    );
    try {
      await battles.create("owner", "battle", {});
      const runtime = createLocalMetaRuntime({
        ...job(store, now),
        clock: () => now,
        battles,
      });
      const path = resolve(directory, "m06-synthetic.json");
      const unchanged = await readFile(path, "utf8");
      for (const [owner, battle, revision] of [
        ["other", "battle", 0],
        ["owner", "missing", 0],
        ["owner", "battle", 1],
      ] as const) {
        expect(
          await runtime.retainBattle(
            owner,
            battle,
            revision,
            head.current,
            "example",
          ),
        ).toBeNull();
        expect(await readFile(path, "utf8")).toBe(unchanged);
      }
      await expect(
        runtime.retainBattle("owner", "battle", -1, head.current, "example"),
      ).rejects.toThrow("revision");
      const ref = await runtime.retainBattle(
        "owner",
        "battle",
        0,
        head.current,
        "example",
      );
      if (!ref) throw new Error("missing authoritative reference");
      expect(ref.lastManualEditAt).toBe(now);
      expect(ref.finishedAt).toBeNull();
      const read = createBattleMetaReader(battles, store, true);
      const before = await store.restore(ref, now);
      expect(await runtime.restoreBattle("owner", 0, ref)).toBe(before);
      expect(await runtime.restoreBattle("other", 0, ref)).toBeNull();
      await expect(
        createLocalMetaRuntime({
          ...job(store, now),
          clock: () => now,
        }).restoreBattle("owner", 0, ref),
      ).rejects.toThrow("authority unavailable");
      expect(await read("owner", 0, ref)).toBe(before);
      expect(await read("other", 0, ref)).toBeNull();
      expect(await read("owner", 1, ref)).toBeNull();
      expect(
        await read("owner", 0, { ...ref, lastManualEditAt: 999 }),
      ).toBeNull();
      expect(
        await createBattleMetaReader(battles, store, false)("", -1, ref),
      ).toBeNull();
      await expect(read("owner", -1, ref)).rejects.toThrow("revision");
      now++;
      await battles.finish("owner", "battle", 0);
      expect(await read("owner", 0, ref)).toBeNull();
      await store.acceptBattleEvent("battle", ref, "finish", now);
      const finished = { ...ref, finishedAt: now };
      expect(await read("owner", 1, finished)).toBe(before);
      now += 7 * DAY;
      expect(await read("owner", 1, finished)).toBeNull();
      expect(
        await runtime.retainBattle(
          "owner",
          "battle",
          1,
          head.current,
          "exampleform",
        ),
      ).toBeNull();
      // The local object still exists: it cannot override expired M03 authority.
      now = 2000;
      const original = store.restore.bind(store);
      store.restore = async (...args) => {
        const bytes = await original(...args);
        sql.prepare("UPDATE temporary_battles SET revision=revision+1").run();
        return bytes;
      };
      expect(await read("owner", 1, finished)).toBeNull();
      expect(await original(finished, now)).toBe(before);
      await battles.create("owner", "finished-battle", {});
      now++;
      await battles.finish("owner", "finished-battle", 0);
      const finishedRef = await runtime.retainBattle(
        "owner",
        "finished-battle",
        1,
        head.current,
        "example",
      );
      expect(finishedRef).toMatchObject({
        lastManualEditAt: 2000,
        finishedAt: 2001,
      });
      const retain = store.retainSpecies.bind(store);
      store.retainSpecies = async (...args) => {
        const reference = await retain(...args);
        sql
          .prepare(
            "UPDATE temporary_battles SET revision=revision+1 WHERE id=?",
          )
          .run("finished-battle");
        return reference;
      };
      expect(
        await runtime.retainBattle(
          "owner",
          "finished-battle",
          1,
          head.current,
          "exampleform",
        ),
      ).toBeNull();
      const unconfigured = createLocalMetaRuntime({
        ...job(store, now),
        clock: () => now,
      });
      await expect(
        unconfigured.retainBattle(
          "owner",
          "battle",
          0,
          head.current,
          "example",
        ),
      ).rejects.toThrow("authority unavailable");
      const disabled = createLocalMetaRuntime({
        ...job(store, now),
        enabled: false,
        clock: () => now,
        battles,
      });
      await expect(
        disabled.retainBattle("owner", "battle", 0, head.current, "example"),
      ).rejects.toThrow("disabled");
    } finally {
      sql.close();
    }
  });
  it("compares all head fields atomically regardless of persisted key order", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head) throw new Error("missing head");
    const path = resolve(directory, "m06-synthetic.json");
    const state = JSON.parse(await readFile(path, "utf8"));
    state.head = {
      succeededAt: head.succeededAt,
      attemptedAt: head.attemptedAt,
      previous: head.previous,
      current: head.current,
      generation: head.generation,
    };
    const before = JSON.stringify(state);
    await writeFile(path, before);
    const reopened = new LocalMetaRepository(directory);
    for (const changed of [
      { generation: head.generation + 1 },
      { current: null },
      { previous: head.current },
      { attemptedAt: 1 },
      { succeededAt: null },
    ]) {
      expect(await reopened.swap({ ...head, ...changed }, head)).toBe(false);
      expect(await readFile(path, "utf8")).toBe(before);
    }
    expect(await reopened.swap(null, head)).toBe(false);
    expect(await reopened.swap(head, state.head)).toBe(true);
    expect(await readFile(path, "utf8")).toBe(before);
    // The daily claim uses the reordered saved head, while the publish uses
    // the canonical claim order. Both must succeed after reopening.
    expect(await updateLocalMeta(job(reopened, DAY, 51))).toEqual({
      status: "updated",
    });
    expect((await store.head())?.previous).toBe(head.current);
    expect((await store.head())?.succeededAt).toBe(DAY);
    expect(await store.swap(head, head)).toBe(false);
    expect((await readLocalMeta(store, "example", DAY, true)).status).toBe(
      "fresh",
    );
  });
  it("compares restored authority by fields independently of JSON key order", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const head = await store.head();
    if (!head?.current) throw new Error("missing current version");
    const input = {
      battleId: "ordered-reference",
      objectId: head.current,
      lastManualEditAt: 0,
      finishedAt: 1,
    };
    const reference = await store.retainSpecies(input, "example", 1);
    const reordered = {
      finishedAt: reference.finishedAt,
      lastManualEditAt: reference.lastManualEditAt,
      objectId: reference.objectId,
      battleId: reference.battleId,
    };
    const reopened = new LocalMetaRepository(directory);
    const path = resolve(directory, "m06-synthetic.json");
    const before = await readFile(path, "utf8");
    expect(await reopened.restore(reordered, 2)).toBe(
      await store.restore(reference, 2),
    );
    expect(await reopened.restore(reordered, 2)).not.toBeNull();
    for (const changed of [
      { battleId: "another-battle" },
      { objectId: "0".repeat(64) },
      { lastManualEditAt: 1 },
      { finishedAt: 2 },
    ]) {
      expect(
        await reopened.restore({ ...reordered, ...changed }, 2),
      ).toBeNull();
    }
    expect(await reopened.restore(reordered, 7 * DAY + 1)).toBeNull();
    expect(await readFile(path, "utf8")).toBe(before);
    // Retaining the same authority is also independent of input key order.
    expect(
      await reopened.retainSpecies(
        { ...reordered, objectId: head.current },
        "example",
        2,
      ),
    ).toEqual(reference);
    const state = JSON.parse(await readFile(path, "utf8"));
    expect(state.references).toHaveLength(1);
  });
  it("connects Worker daily scheduling and authenticated reads without opening deployment", async () => {
    const { store, directory } = await setup();
    let now = 0;
    let acquisitions = 0;
    let signedIn = true;
    const options = job(store, now, 0);
    const runtime = createLocalMetaRuntime({
      ...options,
      clock: () => now,
      fixture: async (id) => {
        acquisitions++;
        return options.fixture(id);
      },
    });
    const db = {
      prepare: () => ({
        bind: () => ({ first: async () => ({ status: "approved" }) }),
      }),
    };
    const auth = {
      api: {
        getSession: async () => (signedIn ? { user: { id: "user" } } : null),
      },
    } as unknown as Parameters<typeof createApi>[2];
    const worker = createWorker(
      (database, config, _auth, _clock, read) =>
        createApi(database, config, auth, () => now, read),
      runtime,
    );
    const env = { DB: db, ORIGIN: "https://example.test" };
    const event = { cron: "0 0 * * *", scheduledTime: 0 };
    const read = () =>
      worker.fetch(
        new Request(`${env.ORIGIN}/api/meta?speciesId=example`),
        env,
        {},
      );
    for (const settings of [
      { DATABASE_BACKUP_CRON: event.cron },
      { TEMPORARY_CLEANUP_CRON: event.cron },
    ]) {
      await expect(
        worker.scheduled(event, { ...env, ...settings }),
      ).rejects.toThrow("invalid_scheduled_route");
    }
    await expect(
      worker.scheduled(event, { ...env, DATABASE_MAINTENANCE: "true" }),
    ).rejects.toThrow("database_maintenance");
    await expect(worker.scheduled({ cron: "unknown" }, env)).rejects.toThrow(
      "unknown_scheduled_route",
    );
    expect(acquisitions).toBe(0);
    expect(await store.head()).toBeNull();
    expect(await worker.scheduled(event, env)).toEqual({ status: "updated" });
    expect(await worker.scheduled(event, env)).toEqual({ status: "not-due" });
    const response = await read();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(parseMetaResponse(await response.json(), "example").status).toBe(
      "fresh",
    );
    now = DAY;
    expect(
      parseMetaResponse(await (await read()).json(), "example").status,
    ).toBe("stale");
    expect(await worker.scheduled(event, env)).toEqual({ status: "unchanged" });
    expect(acquisitions).toBe(4);
    expect(
      (
        await readLocalMeta(
          new LocalMetaRepository(directory),
          "example",
          now,
          true,
        )
      ).status,
    ).toBe("fresh");
    signedIn = false;
    expect((await read()).status).toBe(401);
    // A binding/flag cannot install the offline runtime into deployment.
    await expect(
      createDeploymentWorker().scheduled(event, { META_ENABLED: "true" }),
    ).rejects.toThrow("temporary_media_unverified");
    expect(acquisitions).toBe(4);
  });
  it("routes local daily triggers, reads and trusted battle events through one clock", async () => {
    const { store, directory } = await setup();
    let now = 0;
    let acquisitions = 0;
    const options = job(store, now, 0);
    const runtime = createLocalMetaRuntime({
      ...options,
      clock: () => now,
      fixture: async (id) => {
        acquisitions++;
        return options.fixture(id);
      },
    });
    await expect(runtime.scheduled({ cron: "unknown" })).rejects.toThrow(
      "schedule",
    );
    expect(await store.head()).toBeNull();
    expect((await runtime.read("example")).status).toBe("unavailable");
    expect(acquisitions).toBe(0);
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "updated",
    });
    const current = await runtime.read("example");
    expect(parseMetaResponse(current, "example").status).toBe("fresh");
    const reference = await runtime.retain(
      {
        battleId: "runtime-battle",
        objectId: current.version as string,
        lastManualEditAt: 0,
        finishedAt: null,
      },
      "example",
    );
    now = 1;
    const finished = await runtime.battleEvent(
      "runtime-battle",
      reference,
      "finish",
    );
    expect(finished).toHaveLength(1);
    const finishedReference = finished?.[0];
    if (!finishedReference) throw new Error("missing finished reference");
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "not-due",
    });
    expect(acquisitions).toBe(2);
    now = DAY;
    expect((await runtime.read("example")).status).toBe("stale");
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "unchanged",
    });
    expect(acquisitions).toBe(4);
    const reopened = createLocalMetaRuntime({
      ...options,
      store: new LocalMetaRepository(directory),
      clock: () => now,
    });
    expect(await reopened.restore(finishedReference)).not.toBeNull();
    expect(await reopened.restore(reference)).toBeNull();
    now = 7 * DAY + 1;
    expect(await reopened.restore(finishedReference)).toBeNull();
    await reopened.scheduled({ cron: "0 0 * * *" });
    expect(await store.restore(finishedReference, now)).toBeNull();
  });
  it("keeps a disabled local runtime from fetching or mutating storage", async () => {
    const { store } = await setup();
    const runtime = createLocalMetaRuntime({
      ...job(store, 0),
      enabled: false,
      clock: () => 0,
      fixture: async () => {
        throw new Error("must not acquire");
      },
    });
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "disabled",
    });
    expect((await runtime.read("example")).status).toBe("unavailable");
    const reference = {
      battleId: "battle",
      objectId: "unused",
      lastManualEditAt: 0,
      finishedAt: null,
    };
    await expect(runtime.retain(reference, "example")).rejects.toThrow(
      "disabled",
    );
    await expect(
      runtime.battleEvent("battle", reference, "edit"),
    ).rejects.toThrow("disabled");
    await expect(runtime.restore(reference)).rejects.toThrow("disabled");
    expect(await store.head()).toBeNull();
  });
  it("serves persisted daily versions only through the authenticated injected reader", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0, 0));
    let now = 0;
    let signedIn = true;
    let approved = true;
    let reads = 0;
    const db = {
      prepare: () => ({
        bind: () => ({
          first: async () => (approved ? { status: "approved" } : null),
        }),
      }),
    };
    const auth = {
      api: {
        getSession: async () => (signedIn ? { user: { id: "user" } } : null),
      },
    };
    const config = { origin: "https://example.test" };
    const api = createApi(
      db,
      config,
      auth as unknown as Parameters<typeof createApi>[2],
      () => now,
      async (id: string) => {
        reads++;
        return readLocalMeta(new LocalMetaRepository(directory), id, now, true);
      },
    );
    const request = (id = "example") =>
      api.request(`${config.origin}/api/meta?speciesId=${id}`);
    const first = await request();
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    const initial = await first.json();
    expect(initial.status).toBe("fresh");
    expect(initial.data.groups.move[0].percentage).toBe(0);
    expect(initial.data.source).toBe("synthetic");
    expect(parseMetaResponse(initial, "example")).toEqual(initial);
    now = DAY;
    expect((await (await request()).json()).status).toBe("stale");
    await updateLocalMeta(job(store, now, 100));
    const updated = await (await request("exampleform")).json();
    expect(updated.status).toBe("fresh");
    expect(updated.version).not.toBe(initial.version);
    expect(updated.data.speciesId).toBe("exampleform");
    expect(parseMetaResponse(updated, "exampleform")).toEqual(updated);
    expect((await (await request("unknown")).json()).status).toBe(
      "unavailable",
    );
    const before = reads;
    signedIn = false;
    expect((await request()).status).toBe(401);
    signedIn = true;
    approved = false;
    expect((await request()).status).toBe(403);
    approved = true;
    expect((await request("BAD")).status).toBe(400);
    expect(reads).toBe(before);
    const production = createApi(
      db,
      config,
      auth as unknown as Parameters<typeof createApi>[2],
    );
    expect(
      await (
        await production.request(
          `${config.origin}/api/meta?speciesId=example`,
          {},
          { META_ENABLED: true, META_STORE: store },
        )
      ).json(),
    ).toEqual({ status: "unavailable", version: null, data: null });
  });
  it("atomically edits and finishes all battle references without renewing backups", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const reference = {
      battleId: "battle-events",
      objectId: (await store.head())?.current as string,
      lastManualEditAt: 0,
      finishedAt: null,
    };
    const first = await store.retainSpecies(reference, "example", 0);
    await store.retainSpecies(reference, "exampleform", 0);
    const edited = await store.acceptBattleEvent(
      reference.battleId,
      reference,
      "edit",
      DAY,
    );
    expect(edited).toHaveLength(2);
    expect(edited?.every((ref) => ref.lastManualEditAt === DAY)).toBe(true);
    expect(await store.restore(first, DAY)).toBeNull();
    await expect(
      store.retainSpecies(reference, "example", DAY),
    ).rejects.toThrow("dates");
    expect(
      await store.acceptBattleEvent(
        reference.battleId,
        reference,
        "finish",
        DAY,
      ),
    ).toBeNull();
    const reopened = new LocalMetaRepository(directory);
    const authority = { lastManualEditAt: DAY, finishedAt: null };
    const outcomes = await Promise.all([
      reopened.acceptBattleEvent(
        reference.battleId,
        authority,
        "finish",
        2 * DAY,
      ),
      store.acceptBattleEvent(reference.battleId, authority, "edit", 2 * DAY),
    ]);
    expect(outcomes.filter((value) => value !== null)).toHaveLength(1);
    const finished = outcomes[0];
    expect(finished?.every((ref) => ref.finishedAt === 2 * DAY)).toBe(true);
    for (const ref of finished ?? []) {
      expect(await reopened.restore(ref, 9 * DAY - 1)).not.toBeNull();
      expect(await reopened.restore(ref, 9 * DAY)).toBeNull();
    }
    expect(
      await reopened.acceptBattleEvent(
        reference.battleId,
        finished?.[0] as typeof authority,
        "finish",
        3 * DAY,
      ),
    ).toBeNull();
  });
  it("rejects events at abandonment, future edits, missing authority and overflow", async () => {
    const { store } = await setup();
    await updateLocalMeta(job(store, 0));
    const ref = {
      battleId: "abandoned",
      objectId: (await store.head())?.current as string,
      lastManualEditAt: 0,
      finishedAt: null,
    };
    const retained = await store.retainSpecies(ref, "example", 0);
    expect(
      await store.acceptBattleEvent(ref.battleId, ref, "edit", 30 * DAY),
    ).toBeNull();
    expect(
      await store.acceptBattleEvent(ref.battleId, ref, "finish", 30 * DAY),
    ).toBeNull();
    expect(await store.acceptBattleEvent("missing", ref, "edit", 1)).toBeNull();
    expect(
      await store.acceptBattleEvent(
        ref.battleId,
        { ...ref, lastManualEditAt: 2 },
        "edit",
        1,
      ),
    ).toBeNull();
    await expect(
      store.acceptBattleEvent(ref.battleId, ref, "edit", -1),
    ).rejects.toThrow();
    await expect(
      store.acceptBattleEvent(
        ref.battleId,
        { ...ref, lastManualEditAt: Number.MAX_SAFE_INTEGER },
        "edit",
        1,
      ),
    ).rejects.toThrow();
    expect(await store.restore(retained, 37 * DAY - 1)).not.toBeNull();
    expect(await store.restore(retained, 37 * DAY)).toBeNull();
  });
  it("normalizes both forms, reopens, runs daily and preserves old data after bad input", async () => {
    const { store, directory } = await setup();
    expect(await updateLocalMeta(job(store, 0))).toEqual({ status: "updated" });
    const reopened = new LocalMetaRepository(directory);
    expect(await readLocalMeta(reopened, "exampleform", 1, true)).toMatchObject(
      {
        status: "fresh",
        data: {
          speciesId: "exampleform",
          groups: { move: [{ percentage: 50 }] },
        },
      },
    );
    expect(await updateLocalMeta(job(reopened, DAY - 1))).toEqual({
      status: "not-due",
    });
    expect(await updateLocalMeta(job(reopened, DAY))).toEqual({
      status: "unchanged",
    });
    const before = await store.head();
    expect(await updateLocalMeta(job(reopened, 2 * DAY, 101))).toEqual({
      status: "failed",
    });
    expect((await store.head())?.current).toBe(before?.current);
    expect(await readLocalMeta(store, "example", 2 * DAY, true)).toMatchObject({
      status: "stale",
      data: { fetchedAt: 0 },
    });
  });
  it("serializes competing repository instances and never overwrites immutable bytes", async () => {
    const { store, directory } = await setup();
    const other = new LocalMetaRepository(directory);
    const results = await Promise.all([
      updateLocalMeta(job(store, 0)),
      updateLocalMeta(job(other, 0)),
    ]);
    expect(results.filter((r) => r.status === "updated")).toHaveLength(1);
    const version = (await store.head())?.current as string;
    await expect(store.create(version, "different")).rejects.toThrow(
      "immutable",
    );
    expect(await readLocalMeta(other, "example", 0, true)).toMatchObject({
      status: "fresh",
    });
  });
  it("protects latest, previous and shared live references; expiry and restore use original dates", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const original = (await store.head())?.current as string;
    const originalReference = {
      battleId: "battle-a",
      objectId: original,
      lastManualEditAt: 0,
      finishedAt: 0,
    };
    const first = await store.retainSpecies(originalReference, "example", 0);
    await expect(
      store.retainSpecies(
        { ...originalReference, finishedAt: DAY },
        "example",
        0,
      ),
    ).rejects.toThrow("expired");
    await expect(
      store.retainSpecies(
        { ...originalReference, finishedAt: DAY },
        "example",
        DAY,
      ),
    ).rejects.toThrow("dates");
    await expect(
      store.retainSpecies(originalReference, "missing", 0),
    ).rejects.toThrow("species");
    await expect(
      store.retainSpecies(originalReference, "example", 7 * DAY),
    ).rejects.toThrow("expired");
    const second = await store.retainSpecies(
      { ...originalReference, battleId: "battle-b", finishedAt: DAY },
      "example",
      DAY,
    );
    expect(JSON.parse((await store.restore(first, 0)) as string)).toHaveLength(
      1,
    );
    await updateLocalMeta(job(store, DAY, 51));
    await updateLocalMeta(job(store, 2 * DAY, 52));
    expect(await store.read(original)).toBeNull();
    expect(await store.read(first.objectId)).not.toBeNull();
    expect(await store.restore(first, 7 * DAY - 1)).not.toBeNull();
    expect(await store.restore(first, 7 * DAY)).toBeNull();
    await store.cleanup(7 * DAY);
    const reopened = new LocalMetaRepository(directory);
    expect(await reopened.restore(first, 7 * DAY)).toBeNull();
    expect(
      await reopened.restore({ ...first, finishedAt: 7 * DAY }, 7 * DAY),
    ).toBeNull();
    expect(await reopened.restore(second, 8 * DAY - 1)).not.toBeNull();
    expect((await reopened.cleanup(8 * DAY)).unreferencedObjects).toEqual([
      first.objectId,
    ]);
    expect(await reopened.read(first.objectId)).toBeNull();
    expect((await reopened.head())?.previous).not.toBeNull();
    expect(
      await readLocalMeta(reopened, "example", 8 * DAY, true),
    ).toMatchObject({ status: "stale" });
  });
  it("fails closed on corrupt files and does not touch a disabled repository", async () => {
    const { store, directory } = await setup();
    const path = resolve(directory, "m06-synthetic.json");
    await writeFile(path, "corrupt");
    expect(await updateLocalMeta({ ...job(store, 0), enabled: false })).toEqual(
      { status: "disabled" },
    );
    expect(await readLocalMeta(store, "example", 0, false)).toMatchObject({
      status: "unavailable",
    });
    expect(await readFile(path, "utf8")).toBe("corrupt");
    expect(await readLocalMeta(store, "example", 0, true)).toMatchObject({
      status: "unavailable",
    });
    await expect(store.cleanup(0)).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("corrupt");
  });
  it("rejects conflicting persisted authority without rewriting corrupt state", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const version = (await store.head())?.current as string;
    const reference = await store.retainSpecies(
      {
        battleId: "battle",
        objectId: version,
        lastManualEditAt: 0,
        finishedAt: null,
      },
      "example",
      0,
    );
    await store.retainSpecies(
      { ...reference, objectId: version },
      "exampleform",
      0,
    );
    const path = resolve(directory, "m06-synthetic.json");
    const original = JSON.parse(await readFile(path, "utf8"));
    const variants = [
      [...original.references, reference],
      [reference, { ...original.references[1], lastManualEditAt: 1 }],
      [{ ...reference, battleId: 123 }],
      [{ ...reference, objectId: "f".repeat(64) }],
      [{ ...reference, objectId: "invalid" }],
    ];
    for (const references of variants) {
      const bytes = JSON.stringify({ ...original, references });
      await writeFile(path, bytes);
      const reopened = new LocalMetaRepository(directory);
      expect(await readLocalMeta(reopened, "example", 1, true)).toMatchObject({
        status: "unavailable",
      });
      await expect(reopened.restore(reference, 1)).rejects.toThrow();
      await expect(reopened.cleanup(1)).rejects.toThrow();
      await expect(
        reopened.acceptBattleEvent("battle", reference, "finish", 1),
      ).rejects.toThrow();
      expect(await readFile(path, "utf8")).toBe(bytes);
    }
    await writeFile(path, JSON.stringify(original));
    expect(await store.restore(reference, 1)).not.toBeNull();
  });
  it("refuses restoration and delivery of tampered snapshot bytes", async () => {
    const { store, directory } = await setup();
    await updateLocalMeta(job(store, 0));
    const version = (await store.head())?.current as string;
    const reference = await store.retainSpecies(
      {
        battleId: "battle",
        objectId: version,
        lastManualEditAt: 0,
        finishedAt: 0,
      },
      "example",
      0,
    );
    const path = resolve(directory, "m06-synthetic.json");
    const state = JSON.parse(await readFile(path, "utf8"));
    state.objects[reference.objectId] = "[]";
    state.objects[version] = "[]";
    await writeFile(path, JSON.stringify(state));
    expect(await store.restore(reference, 1)).toBeNull();
    expect(await readLocalMeta(store, "example", 1, true)).toMatchObject({
      status: "unavailable",
    });
    await expect(
      store.retainSpecies({ ...reference, objectId: version }, "example", 1),
    ).rejects.toThrow("snapshot");
  });
});

it("replaces A to B to A references and preserves shared objects until cleanup", async () => {
  const { store, directory } = await setup();
  await updateLocalMeta(job(store, 0));
  const a = (await store.head())?.current;
  if (!a) throw new Error("missing version");
  const reference = {
    battleId: "a",
    objectId: a,
    lastManualEditAt: 0,
    finishedAt: null,
  };
  const first = await store.retainSpecies(reference, "example", 0);
  await updateLocalMeta(job(store, DAY, 51));
  const b = (await store.head())?.current;
  if (!b) throw new Error("missing version");
  const second = await store.retainSpecies(
    { ...reference, objectId: b },
    "example",
    DAY,
  );
  const shared = await store.retainSpecies(
    { ...reference, battleId: "b", objectId: b },
    "example",
    DAY,
  );
  await store.retainSpecies(reference, "example", DAY);
  const reopened = new LocalMetaRepository(directory);
  expect(await reopened.findSpeciesReference("a", "example")).toEqual(first);
  expect(await reopened.restore(second, DAY)).toBeNull();
  await reopened.cleanup(DAY);
  expect(await reopened.restore(shared, DAY)).not.toBeNull();
  await reopened.retainSpecies({ ...reference, battleId: "b" }, "example", DAY);
  expect(await reopened.read(second.objectId)).not.toBeNull();
  await reopened.cleanup(DAY);
  expect(await reopened.read(second.objectId)).toBeNull();
});

it("preserves Retry-After when reopening a local repository", async () => {
  const { store, directory } = await setup();
  const options = job(store, 0);
  options.fixture = async () =>
    new Response(null, {
      status: 503,
      headers: { "Retry-After": String((3 * DAY) / 1000) },
    });
  expect(await updateLocalMeta(options)).toEqual({ status: "failed" });
  const reopened = new LocalMetaRepository(directory);
  expect((await reopened.head())?.retryAt).toBe(3 * DAY);
  expect(await updateLocalMeta(job(reopened, DAY))).toEqual({
    status: "not-due",
  });
  expect(await updateLocalMeta(job(reopened, 3 * DAY))).toEqual({
    status: "updated",
  });
});

it("persists Retry-After from receipt after response delay and backoff", async () => {
  const { store, directory } = await setup();
  let now = 1000;
  const runtime = createLocalMetaRuntime({
    ...job(store, now),
    clock: () => now,
    fixture: async () => {
      now += 4000;
      return new Response(null, {
        status: 503,
        headers: { "Retry-After": "30" },
      });
    },
    wait: async (milliseconds) => {
      now += milliseconds;
    },
  });
  expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
    status: "failed",
  });
  const reopened = new LocalMetaRepository(directory);
  expect(await reopened.head()).toMatchObject({
    attemptedAt: 1000,
    retryAt: 103000,
  });
});

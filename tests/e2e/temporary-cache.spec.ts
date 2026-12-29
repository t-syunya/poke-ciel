import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import ts from "typescript";
import { routeDomainModules } from "./helpers/domain-modules";

test("製品画面の一時情報は期限丁度で非表示となり再確認でも復活しない", async ({
  page,
}) => {
  const now = Date.now();
  const battleId = "11111111-1111-4111-8111-111111111111";
  await page.clock.install({ time: now });
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "temporary-view-owner" } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        battleId,
        ownerId: "temporary-view-owner",
        revision: 0,
        lastAcceptedEditAt: now - 8 * 86_400_000,
        finishedAt: now - 7 * 86_400_000 + 10_000,
        deletedAt: null,
        payload: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: battleId,
          moves: [],
          abilityId: null,
          itemId: null,
        },
      },
    }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("確認済み一時情報")).toContainText(battleId);
  // Close before the deadline and roll back only wall time. Reopening must
  // retain elapsed time even though the server fixture still returns a live
  // envelope relative to the rolled-back wall clock.
  await page.getByRole("button", { name: "一時情報を閉じる" }).click();
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await page.clock.setSystemTime(now - 60_000);
  await page.clock.fastForward(10_000);
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("対戦の一時情報")).toContainText(
    "一時情報を確認できませんでした。",
  );
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
});

test("製品画面は接続断で一時情報を隠し再接続だけでは再表示しない", async ({
  page,
  context,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
  let denied = false;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "temporary-view-owner" } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    denied
      ? route.fulfill({ status: 403, json: {} })
      : route.fulfill({
          json: {
            schemaVersion: 1,
            battleId,
            ownerId: "temporary-view-owner",
            revision: 0,
            lastAcceptedEditAt: Date.now() - 1000,
            finishedAt: null,
            deletedAt: null,
            payload: {
              schemaVersion: 1,
              revision: 0,
              pokemonId: battleId,
              moves: [],
              abilityId: null,
              itemId: null,
            },
          },
        }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("確認済み一時情報")).toContainText(battleId);
  await context.setOffline(true);
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  denied = true;
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText(
    "同期には承認済みアカウントでのログインが必要です。",
  );
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
});

test("一時cacheは実IDBで所有者を隔離し再照合失敗では原本を保持する", async ({
  page,
}) => {
  await routeDomainModules(page);
  const local = readFileSync("packages/sync/src/temporary-local.mjs", "utf8")
    .replace('"../../domain/src/index.ts"', '"/__test/domain.js"')
    .replace(
      '"../../domain/src/temporary-limits.ts"',
      '"/__test/domain/temporary-limits.ts"',
    );
  await page.route("**/__test/temporary-rejections.mjs", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: readFileSync("packages/sync/src/temporary-rejections.mjs", "utf8"),
    }),
  );
  await page.route("**/__test/temporary-local.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: local }),
  );
  for (const module of [
    "master/src/browser.mjs",
    "master/src/catalog.mjs",
    "storage/src/snapshots.mjs",
  ]) {
    const body = readFileSync(`packages/${module}`, "utf8").replaceAll(
      '"../../domain/src/index.ts"',
      '"/__test/domain.js"',
    );
    await page.route(`**/${module}`, (route) =>
      route.fulfill({ contentType: "text/javascript", body }),
    );
  }
  for (const name of ["search", "import-json"]) {
    const source = readFileSync(`packages/history/src/${name}.ts`, "utf8")
      .replaceAll('"../../domain/src/battle.ts"', '"/__test/domain/battle.ts"')
      .replaceAll('"../../domain/src/index.ts"', '"/__test/domain.js"');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    await page.route(`**/history/src/${name}.ts`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: outputText }),
    );
  }
  for (const name of ["index", "session"]) {
    const body = readFileSync(`packages/sync/src/${name}.mjs`, "utf8")
      .replaceAll('"../../domain/src/battle.ts"', '"/__test/domain/battle.ts"')
      .replaceAll(
        '"../../domain/src/battle-editor.ts"',
        '"/__test/domain/battle-editor.ts"',
      )
      .replaceAll('"../../domain/src/index.ts"', '"/__test/domain.js"')
      .replaceAll('"./index.mjs"', '"/__test/index.js"')
      .replaceAll('"./temporary-local.mjs"', '"/__test/temporary-local.js"');
    await page.route(`**/__test/${name}.js`, (route) =>
      route.fulfill({ contentType: "text/javascript", body }),
    );
  }
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const result = await page.evaluate(async () => {
    const modulePath = "/__test/temporary-local.js";
    const { openTemporaryLocal } = await import(modulePath);
    const battleId = crypto.randomUUID();
    const owner = crypto.randomUUID();
    const envelope = {
      schemaVersion: 1,
      battleId,
      ownerId: owner,
      revision: 0,
      lastAcceptedEditAt: 1000,
      finishedAt: 2000,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: battleId,
        moves: [],
        abilityId: null,
        itemId: null,
      },
    };
    let authority = envelope;
    let offline = false;
    const options = {
      now: () => 3000,
      request: async () => {
        if (offline) throw new Error("offline");
        return Response.json(authority);
      },
    };
    const store = await openTemporaryLocal(owner, options);
    const other = await openTemporaryLocal(crypto.randomUUID(), options);
    const absent = await other.read(battleId);
    await store.refresh(battleId);
    const first = await store.read(battleId);
    offline = true;
    let rejected = false;
    try {
      await store.read(battleId);
    } catch {
      rejected = true;
    }
    offline = false;
    authority = { ...envelope, revision: 1 };
    const stale = await store.read(battleId);
    // Force transaction abort after a queued write to verify real IDB rollback.
    await new Promise<void>((resolve, reject) => {
      const tx = store.db.transaction(["envelopes"], "readwrite");
      tx.objectStore("envelopes").put(authority);
      tx.onabort = () => resolve();
      tx.oncomplete = () => reject(new Error("unexpected commit"));
      tx.abort();
    });
    authority = envelope;
    const retained = await store.read(battleId);
    store.close();
    other.close();
    const reopened = await openTemporaryLocal(owner, options);
    const persisted = await reopened.read(battleId);
    reopened.close();
    return { absent, first, rejected, stale, retained, persisted, envelope };
  });
  expect(result.absent).toBeNull();
  expect(result.first).toEqual(result.envelope);
  expect(result.rejected).toBe(true);
  expect(result.stale).toBeNull();
  expect(result.retained).toEqual(result.envelope);
  expect(result.persisted).toEqual(result.envelope);
  // Test lifecycle cleanup on real IDB: both deletes must roll back together.
  const retirement = await page.evaluate(async () => {
    const modulePath = "/__test/temporary-local.js";
    const { openTemporaryLocal } = await import(modulePath);
    const results = [];
    for (const operation of ["edit", "finish"]) {
      const owner = crypto.randomUUID();
      const battleId = crypto.randomUUID();
      const envelope = {
        schemaVersion: 1,
        battleId,
        ownerId: owner,
        revision: 2,
        lastAcceptedEditAt: 1000,
        finishedAt: 2000,
        deletedAt: null,
        payload: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: battleId,
          moves: [],
          abilityId: null,
          itemId: null,
        },
      };
      const entry = {
        battleId,
        authority: envelope,
        mutation: {
          schemaVersion: 1,
          operation,
          baseRevision: 2,
          mutationId: crypto.randomUUID(),
          ...(operation === "edit" ? { payload: envelope.payload } : {}),
        },
      };
      let now = 2000 + 604800000 - 1;
      let unavailable = true;
      let requests = 0;
      const options = {
        now: () => now,
        monotonic: () => 0,
        request: async (path: string, init: RequestInit) => {
          if (
            path !== `/api/temporary/${battleId}/retirement` ||
            init.method === "POST"
          )
            throw new Error("unexpected replay");
          requests++;
          return unavailable
            ? new Response(null, { status: 404 })
            : Response.json({
                schemaVersion: 1,
                battleId,
                ownerId: owner,
                revision: 2,
                reason: "expired",
              });
        },
      };
      let store = await openTemporaryLocal(owner, options);
      await new Promise<void>((resolve, reject) => {
        const tx = store.db.transaction(["envelopes", "outbox"], "readwrite");
        tx.objectStore("envelopes").put(envelope);
        tx.objectStore("outbox").put(entry);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      const bytes = () =>
        new Promise((resolve, reject) => {
          const tx = store.db.transaction(["envelopes", "outbox"], "readonly");
          const cached = tx.objectStore("envelopes").get(battleId);
          const pending = tx.objectStore("outbox").get(battleId);
          tx.oncomplete = () =>
            resolve(JSON.stringify([cached.result, pending.result]));
          tx.onabort = () => reject(tx.error);
        });
      const original = await bytes();
      const before = await store.retireExpiredBattle(battleId);
      const requestsBeforeExpiry = requests;
      now++;
      let denied = false;
      try {
        await store.retireExpiredBattle(battleId);
      } catch {
        denied = true;
      }
      const retainedWithoutAuthority = (await bytes()) === original;
      unavailable = false;
      const deleteRow = IDBObjectStore.prototype.delete;
      let aborted = false;
      IDBObjectStore.prototype.delete = function (key) {
        const request = deleteRow.call(this, key);
        if (this.name === "outbox") this.transaction.abort();
        return request;
      };
      try {
        await store.retireExpiredBattle(battleId);
      } catch {
        aborted = true;
      } finally {
        IDBObjectStore.prototype.delete = deleteRow;
      }
      store.close();
      store = await openTemporaryLocal(owner, options);
      const retainedAfterReopen = (await bytes()) === original;
      const retired = await store.retireExpiredBattle(battleId);
      const empty = (await bytes()) === "[null,null]";
      const repeated = await store.retireExpiredBattle(battleId);
      store.close();
      results.push({
        operation,
        before,
        requestsBeforeExpiry,
        denied,
        retainedWithoutAuthority,
        aborted,
        retainedAfterReopen,
        retired,
        empty,
        repeated,
        requests,
      });
    }
    return results;
  });
  expect(retirement).toEqual(
    ["edit", "finish"].map((operation) => ({
      operation,
      before: false,
      requestsBeforeExpiry: 0,
      denied: true,
      retainedWithoutAuthority: true,
      aborted: true,
      retainedAfterReopen: true,
      retired: true,
      empty: true,
      repeated: false,
      requests: 3,
    })),
  );
  const sessionResult = await page.evaluate(async () => {
    const modulePath = "/__test/session.js";
    const { SyncSession } = await import(modulePath);
    const owner = crypto.randomUUID();
    const battleId = crypto.randomUUID();
    const envelope = {
      schemaVersion: 1,
      battleId,
      ownerId: owner,
      revision: 0,
      lastAcceptedEditAt: Date.now(),
      finishedAt: null,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: battleId,
        moves: [],
        abilityId: null,
        itemId: null,
      },
    };
    let status = 200;
    const session = new SyncSession({
      open: async () => ({ entries: async () => [], close() {} }),
      request: async (path: string) =>
        path === "/api/me"
          ? Response.json({ id: owner })
          : status === 200
            ? Response.json(envelope)
            : new Response(null, { status }),
    });
    await session.tick();
    const loaded = await session.loadTemporary(battleId);
    const cache = session.temporary;
    status = 403;
    let rejected = false;
    try {
      await session.loadTemporary(battleId);
    } catch {
      rejected = true;
    }
    return {
      matches: JSON.stringify(loaded) === JSON.stringify(envelope),
      frozen: Object.isFrozen(loaded.payload.moves),
      rejected,
      closed: cache.closed,
      signedOut: session.owner === null && session.store === null,
    };
  });
  expect(sessionResult).toEqual({
    matches: true,
    frozen: true,
    rejected: true,
    closed: true,
    signedOut: true,
  });
  const outbox = await page.evaluate(async () => {
    const modulePath = "/__test/temporary-local.js";
    const { openTemporaryLocal } = await import(modulePath);
    const owner = crypto.randomUUID();
    const battleId = crypto.randomUUID();
    const envelope = {
      schemaVersion: 1,
      ownerId: owner,
      battleId,
      revision: 0,
      lastAcceptedEditAt: 1000,
      finishedAt: null as number | null,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: battleId,
        moves: [],
        abilityId: null,
        itemId: null,
      },
    };
    // Seed the previous actual DB version. Upgrade must retain its bytes.
    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 1);
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore("envelopes", { keyPath: "battleId" });
      };
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => resolve(opening.result);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = legacy.transaction("envelopes", "readwrite");
      tx.objectStore("envelopes").put(envelope);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    legacy.close();
    let authority = envelope;
    let lost = true;
    const wires: string[] = [];
    const options = {
      now: () => 3000,
      request: async (path: string, init: RequestInit) => {
        if (!path.endsWith("/sync")) return Response.json(authority);
        wires.push(String(init.body));
        authority = { ...envelope, revision: 1, finishedAt: 3000 };
        if (lost) throw new Error("response lost");
        return Response.json({ id: battleId, revision: 1 });
      },
    };
    let store = await openTemporaryLocal(owner, options);
    const upgraded = await store.read(battleId);
    await store.enqueue(battleId, "finish", undefined, envelope);
    let lostRejected = false;
    try {
      await store.flush(battleId);
    } catch {
      lostRejected = true;
    }
    store.close();
    store = await openTemporaryLocal(owner, options);
    lost = false;
    const deleteRow = IDBObjectStore.prototype.delete;
    let aborted = false;
    IDBObjectStore.prototype.delete = function (key) {
      const request = deleteRow.call(this, key);
      if (this.name === "outbox") this.transaction.abort();
      return request;
    };
    try {
      await store.flush(battleId);
    } catch {
      aborted = true;
    } finally {
      IDBObjectStore.prototype.delete = deleteRow;
    }
    const retained = await new Promise((resolve, reject) => {
      const tx = store.db.transaction("envelopes", "readonly");
      const reading = tx.objectStore("envelopes").get(battleId);
      tx.oncomplete = () => resolve(reading.result);
      tx.onerror = () => reject(tx.error);
    });
    store.close();
    store = await openTemporaryLocal(owner, options);
    const pendingAfterReopen = await store.pendingCount();
    await store.flush(battleId);
    const final = await store.read(battleId);
    await store.flush(battleId);
    const pendingAfterFlush = await store.pendingCount();
    store.close();
    return {
      pendingAfterReopen,
      pendingAfterFlush,
      upgraded,
      envelope,
      lostRejected,
      aborted,
      retained,
      final,
      wires,
    };
  });
  expect(outbox.upgraded).toEqual(outbox.envelope);
  expect(outbox.pendingAfterReopen).toBe(1);
  expect(outbox.pendingAfterFlush).toBe(0);
  expect(outbox.lostRejected).toBe(true);
  expect(outbox.aborted).toBe(true);
  expect(outbox.retained).toEqual(outbox.envelope);
  expect(outbox.final).toEqual({
    ...outbox.envelope,
    revision: 1,
    finishedAt: 3000,
  });
  expect(outbox.wires).toHaveLength(3);
  expect(new Set(outbox.wires).size).toBe(1);
});

test("2接続が同じ新規要求の送信権を同時に取得できない", async ({ page }) => {
  await page.route("**/__test/temporary-rejections.mjs", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: readFileSync("packages/sync/src/temporary-rejections.mjs", "utf8"),
    }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const granted = await page.evaluate(async () => {
    const modulePath = "/__test/temporary-rejections.mjs";
    const { TemporaryRejections } = await import(modulePath);
    const owner = crypto.randomUUID();
    const first = new TemporaryRejections(owner);
    const second = new TemporaryRejections(owner);
    const battleId = crypto.randomUUID();
    const entryHash = "d".repeat(64);
    try {
      await first.put({ battleId, entryHash, status: "ready" });
      return await Promise.all([
        first.claimCreate(battleId, entryHash, true),
        second.claimCreate(battleId, entryHash, false),
      ]);
    } finally {
      first.close();
      second.close();
    }
  });
  expect(granted.sort()).toEqual([false, true]);
});

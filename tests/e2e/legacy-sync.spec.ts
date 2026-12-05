import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import ts from "typescript";
import legacy from "../fixtures/domain/build-v0.json";

test("旧版の未送信構築は応答不明とIDB abortを越えて同じ要求を再送する", async ({
  page,
}) => {
  const domain = ts.transpileModule(
    readFileSync("packages/domain/src/index.ts", "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    },
  ).outputText;
  const local = readFileSync("packages/sync/src/index.mjs", "utf8").replace(
    '"../../domain/src/index.ts"',
    '"/__test/domain.js"',
  );
  await page.route("**/__test/domain.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: domain }),
  );
  await page.route("**/__test/sync.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: local }),
  );
  await page.goto("/");
  const result = await page.evaluate(async (payload) => {
    const modulePath = "/__test/sync.js";
    const { openLocal, flush } = await import(modulePath);
    const owner = `legacy-pending:${crypto.randomUUID()}`;
    let store = await openLocal(owner);
    const wire = {
      schemaVersion: 1,
      resourceId: payload.id,
      baseRevision: 42,
      mutationId: crypto.randomUUID(),
      leaseToken: crypto.randomUUID(),
      payload,
    };
    const entry = { ...wire, status: "pending", attempts: 0, nextAttemptAt: 0 };
    const raw = () =>
      new Promise<{ state: unknown[]; outbox: unknown[] }>(
        (resolve, reject) => {
          const tx = store.db.transaction(["state", "outbox"], "readonly");
          const state = tx.objectStore("state").getAll();
          const outbox = tx.objectStore("outbox").getAll();
          tx.oncomplete = () =>
            resolve({ state: state.result, outbox: outbox.result });
          tx.onabort = () => reject(tx.error);
        },
      );
    await new Promise<void>((resolve, reject) => {
      const tx = store.db.transaction(["state", "outbox"], "readwrite");
      tx.objectStore("state").put({
        resourceId: payload.id,
        payload,
        status: "pending",
      });
      tx.objectStore("outbox").add(entry);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    const requests: unknown[] = [];
    await flush(
      store,
      async (request: unknown) => {
        requests.push(request);
        throw new Error("response lost");
      },
      () => 0,
    );
    store.close();
    store = await openLocal(owner);
    const beforeAbort = await raw();
    // Abort after both the queue deletion and migrated state write have been
    // queued. Real IDB must retain the exact pre-acknowledgement bytes.
    const transact = store.transact.bind(store);
    store.transact = (
      mode: IDBTransactionMode,
      operation: (...args: unknown[]) => void,
    ) =>
      transact(mode, (tx: IDBTransaction, ...args: unknown[]) => {
        const objectStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, "objectStore", {
          value(name: string) {
            const object = objectStore(name);
            if (name === "state") {
              const put = object.put.bind(object);
              Object.defineProperty(object, "put", {
                value(value: unknown) {
                  const request = put(value);
                  tx.abort();
                  return request;
                },
              });
            }
            return object;
          },
        });
        operation(tx, ...args);
      });
    let aborted = false;
    try {
      await flush(
        store,
        async (request: unknown) => {
          requests.push(request);
          return Response.json({ resourceId: payload.id, revision: 43 });
        },
        () => 1000,
      );
    } catch {
      aborted = true;
    }
    const afterAbort = await raw();
    store.close();
    store = await openLocal(owner);
    await flush(
      store,
      async (request: unknown) => {
        requests.push(request);
        return Response.json({ resourceId: payload.id, revision: 43 });
      },
      () => 1000,
    );
    const saved = await raw();
    store.close();
    return { aborted, beforeAbort, afterAbort, requests, wire, saved };
  }, legacy);
  expect(result.aborted).toBe(true);
  expect(result.afterAbort).toEqual(result.beforeAbort);
  expect(result.requests).toEqual([result.wire, result.wire, result.wire]);
  expect(result.saved.outbox).toEqual([]);
  expect(result.saved.state).toMatchObject([
    {
      status: "synced",
      revision: 43,
      payload: { schemaVersion: 1, revision: 43, id: legacy.id },
    },
  ]);
});

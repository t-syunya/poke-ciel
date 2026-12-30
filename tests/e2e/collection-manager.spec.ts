import { createHash } from "node:crypto";
import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import { encode } from "../../packages/master/src/catalog.mjs";
import build from "../fixtures/domain/build-v1.json";
import catalog from "../fixtures/m04-catalog.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

function abilityCatalog(
  betaAbilities: string[] = ["pressure"],
  withForm = false,
  dataVersion = catalog.dataVersion,
) {
  const extended = structuredClone(catalog);
  extended.dataVersion = dataVersion;
  extended.master.dataVersion = dataVersion;
  extended.master.abilities.push({
    aliases: [],
    id: "roughskin",
    nameEvidence: "synthetic TASK-52 test",
    nameJa: "試験粗皮",
  });
  const alpha = extended.master.species.find((entry) => entry.id === "alpha");
  const beta = extended.master.species.find((entry) => entry.id === "beta");
  if (!alpha || !beta) throw new Error("fixture species missing");
  alpha.abilities = ["roughskin", "pressure"];
  beta.abilities = betaAbilities;
  if (withForm) {
    const form = structuredClone(alpha);
    Object.assign(form, {
      id: "alphaform",
      nameJa: "試験甲・形態",
      baseSpeciesId: "alpha",
      abilities: ["roughskin"],
    });
    extended.master.species.push(form);
  }
  extended.master.abilities.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  extended.master.species.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  extended.sha256 = createHash("sha256")
    .update(encode(extended.master))
    .digest("hex");
  return extended;
}

async function savedCatalogVersion(page: Page, key: string) {
  return page.evaluate(async (storeKey) => {
    const database = (await indexedDB.databases()).find(({ name }) =>
      name?.startsWith("poke-ciel-catalog-v1:"),
    );
    if (!database?.name) return null;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name ?? "");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const value = await new Promise<{ dataVersion?: string } | undefined>(
        (resolve, reject) => {
          const request = db
            .transaction("catalog", "readonly")
            .objectStore("catalog")
            .get(storeKey);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        },
      );
      return value?.dataVersion ?? null;
    } finally {
      db.close();
    }
  }, key);
}

async function observeCatalogResponses(page: Page) {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch;
    const state = window as Window & { catalogResponses?: number };
    state.catalogResponses = 0;
    window.fetch = async (input, init) => {
      const response = await nativeFetch.call(window, input, init);
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        location.href,
      );
      if (
        !response.ok ||
        !url.pathname.startsWith("/api/catalog") ||
        !response.body
      )
        return response;
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const part = await reader.read();
          if (!part.done) {
            controller.enqueue(part.value);
            return;
          }
          controller.close();
          setTimeout(() => {
            state.catalogResponses = (state.catalogResponses ?? 0) + 1;
          }, 0);
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
      return new Response(body, {
        status: response.status,
        headers: response.headers,
      });
    };
  });
}

function savedIndividualDraft(abilityId = "pressure") {
  const id = "10000000-0000-4000-8000-000000000052";
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id,
    kind: "individual",
    build: {
      ...build,
      id,
      revision: 0,
      speciesId: "alpha",
      abilityId,
      itemId: build.itemId as string | null,
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "原本",
    boxId: null,
  };
  return { resourceId: id, revision: 0, payload: resource };
}

async function openCollectionManager(page: Page) {
  await page.goto("/");
  await switchWorkspace(page, "個体・パーティ管理");
  return page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
}

async function openSavedIndividual(
  page: Page,
  catalogHandler: (route: Route) => Promise<void> | void,
  draft = savedIndividualDraft(),
) {
  await mockOwner(page, "m04-ability-fallback");
  await page.route("**/api/catalog**", catalogHandler);
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: { items: [draft], nextCursor: null },
    }),
  );
  await page.route(`**/api/resources/${draft.resourceId}`, (route) =>
    route.fulfill({ json: draft }),
  );
  const view = await openCollectionManager(page);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  return view;
}

type Saved = ReturnType<typeof savedIndividualDraft>["payload"];

type UiScope = Page | Locator;

function detailDialog(view: Locator) {
  return view.getByRole("dialog", {
    name: "個体の詳細入力",
    exact: true,
  });
}

async function localCollectionStates(
  page: Page,
  owner: string,
  kind: "individual" | "box",
) {
  return page.evaluate(
    async ({ owner, kind }) => {
      const name = `poke-ciel-v1:${owner}`;
      if (
        !(await indexedDB.databases()).some(
          (database) => database.name === name,
        )
      )
        return [];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<
          Array<{
            resourceId: string;
            status: string;
            payload: { id: string; kind: string; memo?: string; name?: string };
          }>
        >((resolve, reject) => {
          const transaction = db.transaction("state", "readonly");
          const request = transaction.objectStore("state").getAll();
          transaction.oncomplete = () =>
            resolve(
              request.result.filter((row) => row?.payload?.kind === kind),
            );
          transaction.onerror = transaction.onabort = () =>
            reject(transaction.error);
        });
      } finally {
        db.close();
      }
    },
    { owner, kind },
  );
}

function localIndividualStates(page: Page, owner: string) {
  return localCollectionStates(page, owner, "individual");
}

function enabledField(scope: UiScope, label: string) {
  return scope
    .getByLabel(label, { exact: true })
    .and(
      scope.locator(
        "input:enabled:visible, select:enabled:visible, textarea:enabled:visible",
      ),
    );
}

async function choose(
  page: Page,
  label: string,
  query: string,
  option = query,
) {
  await enabledField(page, `${label}を検索`).fill(query);
  await page
    .getByRole("listbox")
    .getByRole("option", { name: option, exact: true })
    .click();
}

async function expectInputValues(
  scope: UiScope,
  values: Record<string, string>,
) {
  for (const [label, value] of Object.entries(values))
    await expect(enabledField(scope, label)).toHaveValue(value);
}

async function expectFits(page: Page, view: Locator, width: number) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width);
  expect(
    await view.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
}

async function expectFieldFits(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("field bounding box unavailable");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

async function installLocalWriteFailure(page: Page) {
  await page.evaluate(() => {
    const originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      storeNames: string | string[],
      mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ) {
      if (
        mode === "readwrite" &&
        sessionStorage.getItem("task65-fail-local-writes")
      )
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      const transaction = originalTransaction.call(
        this,
        storeNames,
        mode,
        options,
      );
      if (
        mode !== "readwrite" ||
        sessionStorage.getItem("task65-hold-local-write") !== "1"
      )
        return transaction;
      const control = window as Window & {
        task65RejectLocalWrite?: (() => void) | null;
      };
      control.task65RejectLocalWrite = null;
      let rejectWrite: ((event: Event) => void) | undefined;
      return new Proxy(transaction, {
        get(target, property) {
          if (property === "objectStore")
            return (name: string) => {
              const store = target.objectStore(name);
              return new Proxy(store, {
                get(storeTarget, storeProperty) {
                  if (storeProperty === "add" || storeProperty === "put")
                    return (value: unknown) => {
                      const row = value as {
                        payload?: { id?: string; kind?: string };
                      };
                      if (
                        name === "state" &&
                        row.payload?.kind === "individual"
                      )
                        sessionStorage.setItem(
                          "task65-failed-draft-id",
                          row.payload.id ?? "",
                        );
                      return {} as IDBRequest;
                    };
                  const value = Reflect.get(
                    storeTarget,
                    storeProperty,
                    storeTarget,
                  );
                  return typeof value === "function"
                    ? value.bind(storeTarget)
                    : value;
                },
              });
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
        set(target, property, value) {
          if (property === "oncomplete") return true;
          if (property === "onerror" || property === "onabort") {
            rejectWrite = value as (event: Event) => void;
            control.task65RejectLocalWrite = () => {
              control.task65RejectLocalWrite = null;
              rejectWrite?.(new Event("error"));
            };
            return true;
          }
          return Reflect.set(target, property, value, target);
        },
      }) as IDBTransaction;
    } as typeof IDBDatabase.prototype.transaction;
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      const row = value as {
        payload?: { id?: string; kind?: string };
      };
      const request = originalPut.call(this, value, key);
      if (
        this.name === "state" &&
        row.payload?.kind === "individual" &&
        sessionStorage.getItem("task65-fail-local-writes")
      ) {
        sessionStorage.setItem("task65-failed-draft-id", row.payload.id ?? "");
        this.transaction.abort();
      }
      return request;
    } as typeof IDBObjectStore.prototype.put;
  });
  return {
    setFailure: (failed: boolean) =>
      page.evaluate((failed) => {
        sessionStorage.setItem("task65-fail-local-writes", failed ? "1" : "");
        if (failed) sessionStorage.removeItem("task65-failed-draft-id");
      }, failed),
    setHold: (held: boolean) =>
      page.evaluate((held) => {
        sessionStorage.setItem("task65-hold-local-write", held ? "1" : "");
      }, held),
  };
}

test("新規ボックスを作成しゴミ箱状態を再読込後も保持して復元する", async ({
  page,
}) => {
  let saved: Record<string, unknown> | null = null;
  let revision = 0;
  let deleted = false;
  let createRequests = 0;
  let connected = true;
  const lease = "10000000-0000-4000-8000-000000000002";
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: "m04-trash-ui" } }) : route.abort(),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items:
          saved && !deleted
            ? [
                {
                  resourceId: saved.id,
                  revision,
                  payload: { ...saved, revision },
                },
              ]
            : [],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/resources", (route) => {
    createRequests++;
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+$/, (route) =>
    route.fulfill({
      status: deleted ? 410 : 200,
      json: {
        resourceId: saved?.id,
        revision,
        payload: { ...saved, revision },
      },
    }),
  );
  await page.route("**/api/resources/*/lease", (route) =>
    route.fulfill({ json: { token: lease } }),
  );
  for (const operation of ["trash", "restore"])
    await page.route(`**/api/resources/*/${operation}`, (route) => {
      const body = route.request().postDataJSON();
      expect(body.baseRevision).toBe(revision);
      expect(body.leaseToken).toBe(lease);
      deleted = operation === "trash";
      revision++;
      return route.fulfill({ json: { resourceId: saved?.id, revision } });
    });
  const view = await openCollectionManager(page);
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "保存済みのボックスはありません。" }),
  ).toHaveText("保存済みのボックスはありません。");
  await expect(
    view.getByRole("button", { name: "編集", exact: true }),
  ).toHaveCount(0);
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "この端末に保存したボックスはありません。" }),
  ).toHaveText("この端末に保存したボックスはありません。");
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  const name = view.getByLabel("名前", { exact: true });
  await name.fill("");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "ボックス名を入力してください。" }),
  ).toHaveText("ボックス名を入力してください。");
  expect(createRequests).toBe(0);
  expect(await localCollectionStates(page, "m04-trash-ui", "box")).toEqual([]);
  await expect(name).toHaveValue("");
  await expect(view).toContainText(
    "新規登録の下書きです。保存するまで端末・クラウドに登録されません。",
  );
  await name.fill("新しい箱");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect.poll(() => createRequests).toBe(1);
  await expect(view).toContainText("端末に保存しました");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  connected = false;
  await view
    .getByRole("button", {
      name: "保存済みの内容をゴミ箱へ移動（編集中の変更は破棄）",
      exact: true,
    })
    .click();
  await expect(view).toContainText("ゴミ箱への移動を端末に保存しました");
  expect(deleted).toBe(false);
  connected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => deleted).toBe(true);
  await switchWorkspace(page, "データ管理");
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: ゴミ箱");
  await view.locator("details summary").click();
  connected = false;
  await view
    .getByRole("button", { name: "ゴミ箱から復元", exact: true })
    .click();
  await expect(view).toContainText("復元を端末に保存しました");
  expect(deleted).toBe(true);
  connected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => deleted).toBe(false);
  expect(revision).toBe(2);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view).toContainText("新しい箱");
});

test("新規登録をオフラインで端末保存し、再読込・応答消失後も同じ個体だけを登録する", async ({
  page,
}) => {
  const owner = "m04-create-retry-ui";
  let connected = true;
  let saved: Record<string, unknown> | null = null;
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: owner } }) : route.abort(),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources", (route) => {
    const input = route.request().postDataJSON();
    posts.push(input);
    if (!saved) {
      saved = input;
      return route.abort();
    }
    return route.fulfill({ status: 409, json: { error: "already_exists" } });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+$/, (route) =>
    route.fulfill({
      json: { resourceId: saved?.id, revision: 0, payload: saved },
    }),
  );
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await expect(
    view.getByRole("textbox", { name: "メモ", exact: true }),
  ).toBeHidden();
  await expect(
    view.getByRole("button", { name: "端末に保存して同期", exact: true }),
  ).toBeHidden();
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await speciesSearch.fill("試験甲");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  const species = dialog.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  await expect(species).toHaveValue("alpha");
  await expect(species.locator("option:checked")).toHaveText("試験甲");
  await dialog.getByLabel("メモ", { exact: true }).fill("オフラインの新規個体");
  connected = false;
  await dialog
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(view).toContainText("端末に保存しました");
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  expect(posts).toHaveLength(0);
  await view
    .getByRole("button", {
      name: "未保存の変更を破棄して閉じる",
      exact: true,
    })
    .click();
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  const pending = (await localCollectionStates(page, owner, "individual"))[0];
  if (!pending) throw new Error("pending local individual missing");
  const pendingSummary = view.locator("details summary");
  await expect(pendingSummary).toContainText("試験甲");
  await expect(pendingSummary).toContainText("同期状態: 未同期");
  await expect(pendingSummary).not.toContainText("alpha");
  await expect(pendingSummary).not.toContainText(pending.resourceId);
  connected = true;
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  await expect.poll(() => posts.length, { timeout: 15000 }).toBe(2);
  await switchWorkspace(page, "データ管理");
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await switchWorkspace(page, "個体・パーティ管理");
  expect(posts[1]).toEqual(posts[0]);
  expect(saved).toMatchObject({
    kind: "individual",
    revision: 0,
    memo: "オフラインの新規個体",
    boxId: null,
    build: { speciesId: "alpha", revision: 0 },
  });
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  const syncedSummary = view.locator("details summary");
  await expect(syncedSummary).toContainText("試験甲");
  await expect(syncedSummary).toContainText("同期状態: 同期済み");
  await expect(syncedSummary).not.toContainText("alpha");
  await expect(syncedSummary).not.toContainText(pending.resourceId);
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view.locator("details summary")).toContainText(
    "同期状態: 同期済み",
  );
  expect(posts).toHaveLength(2);
});

test("端末一覧はカタログの日本語名と保存停止状態を表示し、名称欠損・取得失敗時は名称不明にする", async ({
  page,
}) => {
  const owner = "m04-local-blocked-name";
  const missingNameCatalog = abilityCatalog();
  missingNameCatalog.master.species = missingNameCatalog.master.species.filter(
    ({ id }) => id !== "alpha",
  );
  for (const rule of missingNameCatalog.master.rulesets)
    rule.species = rule.species.filter((id) => id !== "alpha");
  missingNameCatalog.sha256 = createHash("sha256")
    .update(encode(missingNameCatalog.master))
    .digest("hex");
  let catalogState: "ready" | "missing-name" | "failed" = "ready";
  let holdCatalog = false;
  let releaseCatalog = () => {};
  const heldCatalog = new Promise<void>((resolve) => {
    releaseCatalog = resolve;
  });
  let savedId = "";
  let savedPayload: Record<string, unknown> | undefined;
  await mockOwner(page, owner);
  await page.route("**/api/catalog**", async (route) => {
    if (holdCatalog) await heldCatalog;
    if (catalogState === "failed")
      return route.fulfill({ status: 500, json: {} });
    return route.fulfill({
      json:
        catalogState === "missing-name" ? missingNameCatalog : abilityCatalog(),
    });
  });
  await page.route("**/api/resources", (route) => {
    savedPayload = route.request().postDataJSON();
    savedId = savedPayload?.id as string;
    return route.fulfill({ status: 400, json: {} });
  });
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items: savedPayload
          ? [{ resourceId: savedId, revision: 0, payload: savedPayload }]
          : [],
        nextCursor: null,
      },
    }),
  );
  const view = await openCollectionManager(page);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await choose(page, "種族・フォルム", "試験甲");
  const dialog = detailDialog(view);
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedId).not.toBe("");
  await expect
    .poll(async () => (await localIndividualStates(page, owner))[0]?.status)
    .toBe("blocked");
  await view
    .getByRole("button", {
      name: "未保存の変更を破棄して閉じる",
      exact: true,
    })
    .click();

  const local = view.getByRole("button", {
    name: "端末の保存内容を表示（オフライン可）",
  });
  const summary = view.locator("details summary");
  for (const [state, expectedName] of [
    ["ready", "試験甲"],
    ["missing-name", "名称不明"],
    ["failed", "名称不明"],
  ] as const) {
    catalogState = state;
    await local.click();
    await expect(summary).toContainText(expectedName);
    await expect(summary).toContainText("同期状態: 保存停止");
    await expect(summary).not.toContainText(savedId);
    await expect(summary).not.toContainText("alpha");
  }

  catalogState = "ready";
  holdCatalog = true;
  await local.click();
  await expect(local).toBeEnabled();
  await expect(summary).toContainText("名称不明");
  await expect(summary).not.toContainText(savedId);
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await expect(
    view.getByRole("button", { name: "一覧を取得", exact: true }),
  ).toBeEnabled();
  await expect(view.getByText("名称不明", { exact: true })).toBeVisible();
  releaseCatalog();
  await expect(summary).toContainText("試験甲");
  await expect(view.getByText("試験甲", { exact: true })).toBeVisible();
});

test("新規個体は種族・フォルムの確定前に詳細入力を表示せず、再確定後も入力を保持する", async ({
  page,
}) => {
  await mockOwner(page, "m04-two-stage-create");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();

  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  const species = dialog.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  const memo = dialog.getByRole("textbox", { name: "メモ", exact: true });
  await expect(speciesSearch).toBeVisible();
  await expect(dialog).toBeHidden();
  for (const field of [
    species,
    view.getByRole("combobox", {
      name: "種族・フォルム",
      exact: true,
    }),
    memo,
    view.getByLabel("ルール", { exact: true }),
    view.getByRole("button", { name: "端末に保存して同期", exact: true }),
  ]) {
    await expect(field).toBeHidden();
  }

  await speciesSearch.fill("試験甲");
  const candidate = view
    .getByRole("listbox", {
      name: "種族・フォルムの候補",
      exact: true,
    })
    .getByRole("option", { name: "試験甲", exact: true });
  await expect(candidate).toBeVisible();
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(species).toBeVisible();
  await expect(species).toHaveValue("alpha");
  await expect(species.locator("option:checked")).toHaveText("試験甲");
  await expect(memo).toBeVisible();
  for (const detail of [
    view.getByLabel("レベル", { exact: true }),
    view.getByLabel("ルール", { exact: true }),
    view.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    }),
    view.getByRole("button", { name: "取消", exact: true }),
  ]) {
    await expect(detail).toHaveCount(1);
  }
  await expect(dialog.getByLabel("レベル", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("ルール", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeVisible();

  await memo.fill("再確定後も保持するメモ");
  await dialog.getByLabel("ルール", { exact: true }).selectOption("synthetic");
  await species.selectOption("");
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeVisible();
  await expect(species).toBeHidden();
  await expect(memo).toBeHidden();

  await speciesSearch.fill("試験甲");
  await view
    .getByRole("listbox", {
      name: "種族・フォルムの候補",
      exact: true,
    })
    .getByRole("option", { name: "試験甲", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await expect(species).toHaveValue("alpha");
  await expect(memo).toHaveValue("再確定後も保持するメモ");
  await expect(dialog.getByLabel("ルール", { exact: true })).toHaveValue(
    "synthetic",
  );
});

test("新規個体の詳細ダイアログは取消とEscapeで下書きを保持し、保存成功後に次の空の下書きで検索欄へフォーカスを戻す", async ({
  page,
}) => {
  const posts: Saved[] = [];
  const owner = "m04-detail-dialog";
  await mockOwner(page, owner);
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources", (route) => {
    const payload = route.request().postDataJSON() as Saved;
    posts.push(payload);
    return route.fulfill({
      status: 201,
      json: { resourceId: payload.id, revision: 0 },
    });
  });
  const view = await openCollectionManager(page);
  const create = view.getByRole("button", {
    name: "新規作成",
    exact: true,
  });
  await create.click();
  const dialog = detailDialog(view);
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await expect(speciesSearch).toBeVisible();
  await expect(dialog).toBeHidden();
  for (const inlineOnly of [
    view.getByRole("combobox", {
      name: "種族・フォルム",
      exact: true,
    }),
    view.getByLabel("レベル", { exact: true }),
    view.getByLabel("メモ", { exact: true }),
    view.getByLabel("ルール", { exact: true }),
    view.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    }),
    view.getByRole("button", { name: "取消", exact: true }),
  ]) {
    await expect(inlineOnly).toHaveCount(0);
  }

  await choose(page, "種族・フォルム", "試験甲");
  await expect(dialog).toBeVisible();
  for (const detail of [
    dialog.getByLabel("レベル", { exact: true }),
    dialog.getByLabel("ルール", { exact: true }),
    dialog.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    }),
    dialog.getByRole("button", { name: "取消", exact: true }),
  ]) {
    await expect(detail).toBeVisible();
  }
  for (const locator of [
    view.getByLabel("レベル", { exact: true }),
    view.getByLabel("ルール", { exact: true }),
    view.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    }),
    view.getByRole("button", { name: "取消", exact: true }),
  ]) {
    await expect(locator).toHaveCount(1);
  }

  const memo = dialog.getByRole("textbox", { name: "メモ", exact: true });
  const hp = enabledField(dialog, "HP 配分");
  const ruleset = dialog.getByLabel("ルール", { exact: true });
  await dialog
    .getByRole("combobox", { name: "特性", exact: true })
    .selectOption("roughskin");
  await hp.fill("4");
  await memo.fill("取消とEscapeで保持する下書き");
  await ruleset.selectOption("synthetic");

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  expect(posts).toHaveLength(0);
  expect(await localIndividualStates(page, owner)).toHaveLength(0);

  await choose(page, "種族・フォルム", "試験甲");
  await expect(dialog).toBeVisible();
  await expect(memo).toHaveValue("取消とEscapeで保持する下書き");
  await expect(hp).toHaveValue("4");
  await expect(
    dialog.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("roughskin");
  await expect(ruleset).toHaveValue("synthetic");
  await memo.focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  expect(posts).toHaveLength(0);
  expect(await localIndividualStates(page, owner)).toHaveLength(0);

  await choose(page, "種族・フォルム", "試験甲");
  await expect(dialog).toBeVisible();
  await expect(memo).toHaveValue("取消とEscapeで保持する下書き");
  await expect(hp).toHaveValue("4");
  await expect(ruleset).toHaveValue("synthetic");
  await dialog
    .getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    })
    .click();
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeVisible();
  await expect(speciesSearch).toBeFocused();
  await expect(speciesSearch).toHaveValue("");
  await expect(view).toContainText("端末に保存しました");
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    kind: "individual",
    memo: "取消とEscapeで保持する下書き",
    build: { speciesId: "alpha", abilityId: "roughskin" },
  });
  const firstStates = await localIndividualStates(page, owner);
  expect(firstStates).toHaveLength(1);
  expect(firstStates[0]?.payload).toMatchObject({
    id: posts[0]?.id,
    memo: "取消とEscapeで保持する下書き",
  });

  await choose(page, "種族・フォルム", "試験乙");
  await expect(dialog).toBeVisible();
  await expect(view).not.toContainText("端末に保存しました");
  await expect(dialog.getByLabel("ルール", { exact: true })).toHaveValue("");
  await expect(
    dialog.getByRole("textbox", { name: "メモ", exact: true }),
  ).toHaveValue("");
  await expect(enabledField(dialog, "HP 配分")).toHaveValue("0");
  await expect(
    dialog.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("");
  expect(posts).toHaveLength(1);
  expect(await localIndividualStates(page, owner)).toHaveLength(1);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  await expect(view).not.toContainText("端末に保存しました");
  expect(posts).toHaveLength(1);
  expect(await localIndividualStates(page, owner)).toHaveLength(1);

  await choose(page, "種族・フォルム", "試験乙");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  await expect(view).not.toContainText("端末に保存しました");
  expect(posts).toHaveLength(1);
  expect(await localIndividualStates(page, owner)).toHaveLength(1);

  await choose(page, "種族・フォルム", "試験乙");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "メモ", exact: true })
    .fill("2件目の新規個体");
  await dialog
    .getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    })
    .click();
  await expect(dialog).toBeHidden();
  await expect(speciesSearch).toBeFocused();
  await expect(speciesSearch).toHaveValue("");
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]?.id).not.toBe(posts[0]?.id);
  expect(posts[1]).toMatchObject({
    kind: "individual",
    memo: "2件目の新規個体",
    build: { speciesId: "beta" },
  });
  const allStates = await localIndividualStates(page, owner);
  expect(allStates.map(({ payload }) => payload.id).sort()).toEqual(
    [posts[0]?.id, posts[1]?.id].sort(),
  );

  await choose(page, "種族・フォルム", "試験甲");
  await expect(dialog).toBeVisible();
  const nextRuleset = dialog.getByLabel("ルール", { exact: true });
  await expect(nextRuleset).toHaveValue("");
  await nextRuleset.selectOption("synthetic");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await view
    .getByRole("button", {
      name: "未保存の変更を破棄して閉じる",
      exact: true,
    })
    .click();
  await create.click();
  await choose(page, "種族・フォルム", "試験甲");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("ルール", { exact: true })).toHaveValue("");
});

test("新規個体は検索用カタログ取得に失敗しても詳細を表示せず、再試行後に種族を確定できる", async ({
  page,
}) => {
  let available = false;
  await mockOwner(page, "m04-create-catalog-retry");
  await page.route("**/api/catalog**", (route) =>
    available
      ? route.fulfill({ json: abilityCatalog() })
      : route.fulfill({ status: 503, json: {} }),
  );
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();

  const retry = view.getByRole("button", {
    name: "カタログ取得を再試行",
    exact: true,
  });
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  const species = dialog.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  const memo = dialog.getByRole("textbox", { name: "メモ", exact: true });
  const save = dialog.getByRole("button", {
    name: "端末に保存して同期",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(view).toContainText(
    "指定カタログを取得・検証できません。入力内容は保持しています。接続・ログインを確認して再試行してください。",
  );
  await expect(view).toContainText(
    "新規登録で種族を選ぶにはカタログの取得が必要です。",
  );
  await expect(view).not.toContainText("持ち物と技はIDで手入力できます");
  await expect(dialog).toBeHidden();
  for (const field of [speciesSearch, species, memo, save])
    await expect(field).toBeHidden();

  available = true;
  await retry.click();
  await expect(speciesSearch).toBeVisible();
  await expect(dialog).toBeHidden();
  for (const field of [species, memo, save]) await expect(field).toBeHidden();

  await speciesSearch.fill("試験甲");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(species).toBeVisible();
  await expect(species).toHaveValue("alpha");
  await expect(memo).toBeVisible();
  await expect(save).toBeVisible();
});

test("新規個体の詳細ダイアログ内で保存版を使った入力時検査を通知する", async ({
  page,
}) => {
  let offline = false;
  let catalogRequests = 0;
  await mockOwner(page, "m04-create-stale-review");
  await page.route("**/api/catalog**", (route) => {
    catalogRequests++;
    return offline
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: abilityCatalog() });
  });
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await speciesSearch.fill("試験甲");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  offline = true;
  const requestsBeforeReview = catalogRequests;
  await dialog.getByLabel("ルール", { exact: true }).selectOption("synthetic");
  await expect
    .poll(() => catalogRequests)
    .toBeGreaterThan(requestsBeforeReview);
  await expect(
    dialog.getByText("端末の保存版を使用して指定ルールを検査しています。", {
      exact: true,
    }),
  ).toBeVisible();
});

test("個体の性格を日本語で検索し、不明への変更を保存する", async ({ page }) => {
  const boxId = "10000000-0000-4000-8000-000000000004";
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      natureId: "futurenature",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "性格編集",
    boxId,
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  let sent: Record<string, unknown> | undefined;
  await mockOwner(page, "m04-nature-ui");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({ json: { items: [item], nextCursor: null } }),
  );
  await page.route(`**/api/resources/${resource.id}`, (route) =>
    route.fulfill({ json: item }),
  );
  await page.route(`**/api/resources/${resource.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "revision_conflict" } });
  });
  const view = await openCollectionManager(page);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(view.getByLabel(/所属/)).toHaveCount(0);
  await expect(view.locator(`input[value="${boxId}"]`)).toHaveCount(0);
  const choice = view.getByRole("combobox", { name: "性格", exact: true });
  await expect(choice).toHaveValue("futurenature");
  await view.getByLabel("性格を検索", { exact: true }).fill("ｲｼﾞｯﾊﾟﾘ");
  await choice.selectOption("adamant");
  await view.getByLabel("性格を検索", { exact: true }).fill("該当なし");
  await expect(choice).toHaveValue("adamant");
  await choice.selectOption("");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await expect
    .poll(() => sent)
    .toMatchObject({
      resourceId: resource.id,
      payload: { ...resource, build: { ...resource.build, natureId: null } },
    });
  expect(resource.build.natureId).toBe("futurenature");
});

const firstBox = "10000000-0000-4000-8000-000000000004";
const secondBox = "10000000-0000-4000-8000-000000000005";

async function openMoveList(
  page: Page,
  {
    owner,
    resource,
    box,
    boxes,
    listItems,
    detailItem,
    onSync,
  }: {
    owner: string;
    resource: { id: string };
    box: { id: string; revision: number; name: string };
    boxes?: { id: string; revision: number; name: string }[];
    listItems: () => {
      resourceId: string;
      revision: number;
      payload?: unknown;
    }[];
    detailItem: (resourceId: string) => {
      resourceId: string;
      revision: number;
      payload?: unknown;
    };
    onSync: (body: unknown) => void;
  },
) {
  await mockOwner(page, owner);
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    return route.fulfill({
      json: {
        items:
          kind === "box"
            ? (boxes ?? [box]).map((entry) => ({
                resourceId: entry.id,
                revision: entry.revision,
                payload: entry,
              }))
            : listItems(),
        nextCursor: null,
      },
    });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+$/, (route) =>
    route.fulfill({
      json: detailItem(route.request().url().split("/").pop() ?? ""),
    }),
  );
  await page.route(`**/api/resources/${resource.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    onSync(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "revision_conflict" } });
  });
  await page.goto("/");
  await switchWorkspace(page, "個体・パーティ管理");
  return page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
}

for (const [label, from, to] of [
  ["設定", null, secondBox],
  ["移動", firstBox, secondBox],
  ["解除", firstBox, null],
] as const) {
  test(`個体一覧から所属を${label}して他の内容を保持する`, async ({ page }) => {
    const resource = {
      kind: "individual",
      schemaVersion: 1,
      revision: 0,
      id: build.id,
      build: {
        ...build,
        speciesId: "alpha",
        statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      },
      memo: "原本",
      boxId: from,
    };
    const box = {
      kind: "box",
      schemaVersion: 1,
      revision: 0,
      id: secondBox,
      name: "移動先B",
    };
    const item = { resourceId: resource.id, revision: 0, payload: resource };
    let sent: unknown;
    const view = await openMoveList(page, {
      owner: "m04-move",
      resource,
      box,
      listItems: () => [item],
      detailItem: () => item,
      onSync: (body) => {
        sent = body;
      },
    });
    await view.getByRole("button", { name: "一覧を取得" }).click();
    await expect(view.getByText("試験甲", { exact: true })).toBeVisible();
    await expect(view).not.toContainText(resource.id);
    await expect(view).not.toContainText("alpha");
    if (to) {
      await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
      const destination = view.getByRole("button", {
        name: "移動先Bへ移動",
        exact: true,
      });
      await expect(destination).toBeVisible();
      await expect(view).not.toContainText(secondBox);
      await destination.click();
    } else await view.getByRole("button", { name: "未所属に戻す" }).click();
    await expect(view).toContainText("所属変更を端末に保存しました");
    await expect
      .poll(() => sent)
      .toMatchObject({
        resourceId: resource.id,
        payload: { ...resource, boxId: to },
      });
  });
}

test("移動先のボックスが空なら移動できるボックスがない旨を表示する", async ({
  page,
}) => {
  const resource = {
    kind: "individual",
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    build: {
      ...build,
      speciesId: "alpha",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "原本",
    boxId: null,
  };
  const box = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: secondBox,
    name: "移動先B",
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  const view = await openMoveList(page, {
    owner: "m04-move-empty-boxes",
    resource,
    box,
    boxes: [],
    listItems: () => [item],
    detailItem: () => item,
    onSync: () => {},
  });
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await expect(
    view.getByText("移動できるボックスがありません。", { exact: true }),
  ).toBeVisible();
  await expect(view.getByRole("button", { name: /へ移動$/ })).toHaveCount(0);
});

test("配分不明の個体は一覧から所属を変更せず端末保存もしない", async ({
  page,
}) => {
  const resource = {
    kind: "individual",
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    build: { ...build, statPoints: null },
    memo: "原本",
    boxId: null,
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  const box = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: secondBox,
    name: "移動先B",
  };
  let sent: unknown;
  const view = await openMoveList(page, {
    owner: "m04-move-stat-points",
    resource,
    box,
    listItems: () => [item],
    detailItem: () => item,
    onSync: (body) => {
      sent = body;
    },
  });
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await view.getByRole("button", { name: /移動先B/ }).click();
  await expect(view.getByRole("alert")).toContainText(
    "努力値配分を確定してください。配分不明のまま保存できません。複製する場合は元の個体を編集して配分を確定してください。",
  );
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("この端末に保存したデータはありません。");
  expect(sent).toBeUndefined();
  expect(resource).toMatchObject({
    revision: 0,
    boxId: null,
    build: { statPoints: null },
  });
});

test("同種個体と同名ボックスを区別し、一覧からコピーした個体IDをパーティ枠へ渡せる", async ({
  page,
}) => {
  const individualIds = [
    "10000000-0000-4000-8000-000000000091",
    "10000000-0000-4000-8000-000000000092",
  ];
  const boxIds = [
    "10000000-0000-4000-8000-000000000093",
    "10000000-0000-4000-8000-000000000094",
  ];
  const individuals = individualIds.map((id) => ({
    schemaVersion: 1,
    revision: 0,
    id,
    kind: "individual",
    build: {
      ...build,
      id,
      speciesId: "alpha",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "",
    boxId: null,
  }));
  const boxes = boxIds.map((id) => ({
    schemaVersion: 1,
    revision: 0,
    id,
    kind: "box",
    name: "移動先B",
  }));
  if (!individuals[1] || !boxes[0] || !individualIds[1]) {
    throw new Error("同名の個体または移動先のテストデータが不足しています");
  }
  let moved: unknown;
  let created: Record<string, unknown> | undefined;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const view = await openMoveList(page, {
    owner: "m04-list-identity",
    resource: individuals[1],
    box: boxes[0],
    boxes,
    listItems: () =>
      individuals.map((payload) => ({
        resourceId: payload.id,
        revision: payload.revision,
        payload,
      })),
    detailItem: (resourceId) => {
      const payload = individuals.find((entry) => entry.id === resourceId);
      if (!payload) throw new Error("individual fixture missing");
      return { resourceId, revision: payload.revision, payload };
    },
    onSync: (body) => {
      moved = body;
    },
  });
  await page.route("**/api/resources", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: created?.id, revision: 0 },
    });
  });
  const kind = view.getByRole("combobox", { name: "種類", exact: true });

  await kind.selectOption("box");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view.getByText("移動先B（1）", { exact: true })).toBeVisible();
  await expect(view.getByText("移動先B（2）", { exact: true })).toBeVisible();
  for (const id of boxIds) await expect(view).not.toContainText(id);

  await kind.selectOption("individual");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view.getByText("試験甲（1）", { exact: true })).toBeVisible();
  await expect(view.getByText("試験甲（2）", { exact: true })).toBeVisible();
  for (const id of individualIds) await expect(view).not.toContainText(id);
  const secondRow = view
    .locator("div")
    .filter({ hasText: "試験甲（2）" })
    .last();
  await secondRow
    .getByRole("button", { name: "個体IDをコピー", exact: true })
    .click();
  await expect(view).toContainText("個体IDをコピーしました");
  await expect(view).not.toContainText(individualIds[1]);
  const copiedId = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedId).toBe(individualIds[1]);
  await page.evaluate(() => {
    Object.defineProperty(Clipboard.prototype, "writeText", {
      configurable: true,
      value: () => Promise.reject(new Error("denied")),
    });
  });
  await secondRow
    .getByRole("button", { name: "個体IDをコピー", exact: true })
    .click();
  await expect(view.getByRole("alert")).toContainText(
    "個体IDをコピーできませんでした",
  );

  await secondRow.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await expect(
    view.getByText("移動する個体: 試験甲（2）", { exact: true }),
  ).toBeVisible();
  await view
    .getByRole("button", { name: "移動先B（2）へ移動", exact: true })
    .click();
  await expect
    .poll(() => moved)
    .toMatchObject({
      resourceId: individualIds[1],
      payload: { boxId: boxIds[1] },
    });

  await kind.selectOption("party");
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await choose(page, "ルール", "synthetic", "名称不明");
  await enabledField(page, "名前").fill("コピーした個体の構築");
  await enabledField(page, "枠1 個体ID（空欄で空枠）").fill(copiedId);
  await view
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect
    .poll(() => created)
    .toMatchObject({
      kind: "party",
      slots: [individualIds[1], null, null, null, null, null],
    });
});

test("配分不明の個体は保存せず入力を保持し、配分確定後の再試行で保存できる", async ({
  page,
}) => {
  const draft = savedIndividualDraft("roughskin");
  draft.payload.build.speciesId = "beta";
  draft.payload.build.statPoints = null as never;
  let synced: { payload: Saved } | undefined;
  await page.route(`**/api/resources/${draft.resourceId}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000093" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    synced = route.request().postDataJSON();
    return route.fulfill({
      json: { resourceId: draft.resourceId, revision: 1 },
    });
  });
  const view = await openSavedIndividual(
    page,
    (route) => route.fulfill({ json: abilityCatalog(["pressure"]) }),
    draft,
  );
  const ability = view.getByRole("combobox", { name: "特性", exact: true });
  const memo = view.getByRole("textbox", { name: "メモ", exact: true });
  const ruleset = view.getByLabel("ルール", { exact: true });
  const save = view.getByRole("button", {
    name: "端末に保存して同期",
    exact: true,
  });
  await ruleset.selectOption("synthetic");
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  await memo.fill("配分確定前の入力");
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");

  await save.click();
  await expect(view.getByRole("alert")).toContainText(
    "配分不明のまま保存できません",
  );
  await expect(save).toBeVisible();
  await expect(ability).toHaveValue("roughskin");
  await expect(ruleset).toHaveValue("synthetic");
  await expect(memo).toHaveValue("配分確定前の入力");
  expect(synced).toBeUndefined();

  await view
    .getByRole("button", { name: "全能力0で配分を確定", exact: true })
    .click();
  await save.click();
  await expect(
    view.locator("output").filter({ hasText: "端末に保存しました" }),
  ).toContainText("特性が利用できません");
  await expect
    .poll(() => synced)
    .toMatchObject({
      payload: {
        id: draft.resourceId,
        memo: "配分確定前の入力",
        build: {
          abilityId: "roughskin",
          statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        },
      },
    });
});

test("個体・パーティの一覧取得失敗はalertで通知し、ボックスはoutputを維持する", async ({
  page,
}) => {
  await mockOwner(page, "m04-kind-error-role");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  const view = await openCollectionManager(page);
  const list = view.getByRole("button", { name: "一覧を取得", exact: true });
  const kind = view.getByRole("combobox", { name: "種類", exact: true });
  await list.click();
  await expect(view.getByRole("alert")).toContainText(
    "操作できませんでした。編集中の内容は保持しています。",
  );
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await expect(view.getByRole("alert")).toHaveCount(0);
  await view
    .getByRole("button", {
      name: "未保存の変更を破棄して閉じる",
      exact: true,
    })
    .click();
  await kind.selectOption("box");
  await list.click();
  await expect(view.getByRole("alert")).toHaveCount(0);
  await expect(
    view.locator("output").filter({ hasText: "操作できませんでした。" }),
  ).toBeVisible();
  for (const next of ["individual", "party"]) {
    await kind.selectOption(next);
    await list.click();
    await expect(view.getByRole("alert")).toContainText(
      "操作できませんでした。編集中の内容は保持しています。",
    );
    await expect(
      view.locator("output").filter({ hasText: "操作できませんでした。" }),
    ).toHaveCount(0);
  }
});

test("名称欠損のボックス・パーティ一覧応答は内部IDを表示せず日本語診断で拒否する", async ({
  page,
}) => {
  const item = savedIndividualDraft();
  const malformedBox = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: firstBox,
  };
  const partyId = "10000000-0000-4000-8000-000000000087";
  const malformedParty = {
    kind: "party",
    schemaVersion: 1,
    revision: 0,
    id: partyId,
    name: "   ",
    rulesetId: "synthetic",
    dataVersion: catalog.dataVersion,
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  };
  const party = { ...malformedParty, name: "正常なパーティ" };
  let boxRequests = 0;
  let partyRequests = 0;
  let partyReady = false;
  await mockOwner(page, "m04-box-name-required");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    if (kind === "box") {
      boxRequests++;
      return route.fulfill({
        json: {
          items: [
            { resourceId: malformedBox.id, revision: 0, payload: malformedBox },
          ],
          nextCursor: null,
        },
      });
    }
    if (kind === "individual")
      return route.fulfill({ json: { items: [item], nextCursor: null } });
    if (kind === "party") {
      partyRequests++;
      return route.fulfill({
        json: {
          items: [
            {
              resourceId: partyId,
              revision: 0,
              payload: partyReady ? party : malformedParty,
            },
          ],
          nextCursor: null,
        },
      });
    }
    return route.fulfill({ status: 400, json: {} });
  });
  const view = await openCollectionManager(page);
  const kind = view.getByRole("combobox", { name: "種類", exact: true });
  await kind.selectOption("box");
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await expect(
    view.locator("output").filter({ hasText: "操作できませんでした。" }),
  ).toBeVisible();
  await expect(view).not.toContainText(firstBox);
  await expect(view).not.toContainText("名称不明");
  await expect(
    view.getByRole("button", { name: "編集", exact: true }),
  ).toHaveCount(0);

  await kind.selectOption("individual");
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await expect(view.getByText("試験甲", { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await expect(view.getByRole("alert")).toContainText("操作できませんでした。");
  await expect(view).not.toContainText(firstBox);
  await expect(view).not.toContainText("名称不明");
  await expect(view.getByRole("button", { name: /へ移動$/ })).toHaveCount(0);
  expect(boxRequests).toBe(2);

  await kind.selectOption("party");
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await expect(view.getByRole("alert")).toContainText(
    "操作できませんでした。編集中の内容は保持しています。",
  );
  await expect(view).not.toContainText(partyId);
  await expect(view).not.toContainText("名称不明");
  await expect(
    view.getByRole("button", { name: "編集", exact: true }),
  ).toHaveCount(0);

  partyReady = true;
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await expect(view.getByRole("alert")).toHaveCount(0);
  await expect(view.getByText(party.name, { exact: true })).toBeVisible();
  await expect(view).not.toContainText(partyId);
  expect(partyRequests).toBe(2);
});

for (const [label, width, height] of [
  ["広幅", 1440, 1000],
  ["狭幅", 390, 844],
] as const) {
  test(`パーティの登録・編集は${label}で保存失敗後も入力を保持し、再試行できる`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const partyId = "10000000-0000-4000-8000-000000000081";
    const existingMemberId = "10000000-0000-4000-8000-000000000082";
    const newMemberId = "10000000-0000-4000-8000-000000000083";
    const secondMemberId = "10000000-0000-4000-8000-000000000084";
    const editedMemberId = "10000000-0000-4000-8000-000000000085";
    const longPrefix = "長いパーティ名".repeat(14);
    const existingName = `${longPrefix}甲`;
    const newName = `${longPrefix}新`;
    const editedName = `${longPrefix}編`;
    const keptName = `${longPrefix}保持`;
    const existingParty = {
      schemaVersion: 1,
      revision: 0,
      id: partyId,
      kind: "party",
      name: existingName,
      rulesetId: "unknownexistingrule",
      dataVersion: "m04-synthetic",
      engineVersion: "m02-v2",
      slots: [existingMemberId, null, null, null, null, null],
    };
    let item = { resourceId: partyId, revision: 0, payload: existingParty };
    const created: Record<string, unknown>[] = [];
    const edits: {
      baseRevision: number;
      payload: typeof existingParty;
    }[] = [];
    await mockOwner(page, `m04-party-save-${width}`);
    await page.route("**/api/catalog**", (route) =>
      route.fulfill({ json: abilityCatalog() }),
    );
    await page.route("**/api/resources?*", (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get("kind")).toBe("party");
      return route.fulfill({ json: { items: [item], nextCursor: null } });
    });
    await page.route(`**/api/resources/${partyId}`, (route) =>
      route.fulfill({ json: item }),
    );
    await page.route("**/api/resources", (route) => {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      created.push(payload);
      return route.fulfill({
        status: 201,
        json: { resourceId: payload.id, revision: 0 },
      });
    });
    await page.route("**/api/resources/*/lease", (route) =>
      route.fulfill({
        json: { token: "10000000-0000-4000-8000-000000000086" },
      }),
    );
    await page.route("**/api/sync", (route) => {
      const edit = route.request().postDataJSON() as (typeof edits)[number];
      edits.push(edit);
      expect(edit.baseRevision).toBe(item.revision);
      const revision = item.revision + 1;
      item = {
        resourceId: partyId,
        revision,
        payload: { ...edit.payload, revision },
      };
      return route.fulfill({ json: { resourceId: partyId, revision } });
    });
    const view = await openCollectionManager(page);
    await view
      .getByRole("combobox", { name: "種類", exact: true })
      .selectOption("party");
    const list = view.getByRole("button", {
      name: "一覧を取得",
      exact: true,
    });
    const save = view.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    });

    await view.getByRole("button", { name: "新規作成", exact: true }).click();
    const { setFailure } = await installLocalWriteFailure(page);
    await choose(page, "ルール", "synthetic", "名称不明");
    const rule = view.getByRole("combobox", { name: "ルール", exact: true });
    await expect(rule).toHaveValue("synthetic");
    const newNameField = enabledField(view, "名前");
    await newNameField.fill(newName);
    await expect(newNameField).toHaveValue(newName);
    await expectFieldFits(newNameField, width);
    await enabledField(page, "枠1 個体ID（空欄で空枠）").fill(newMemberId);
    await enabledField(page, "枠2 個体ID（空欄で空枠）").fill(secondMemberId);
    await enabledField(page, "枠1 個体ID（空欄で空枠）").fill("not-a-uuid");
    await save.click();
    await expect(view.getByRole("alert")).toContainText(
      "編集中の内容は保持しています",
    );
    expect(created).toHaveLength(0);
    await expectInputValues(page, {
      名前: newName,
      ルール: "synthetic",
      "枠1 個体ID（空欄で空枠）": "not-a-uuid",
      "枠2 個体ID（空欄で空枠）": secondMemberId,
    });
    await enabledField(page, "枠1 個体ID（空欄で空枠）").fill(newMemberId);
    await expectFits(page, view, width);

    await setFailure(true);
    await save.click();
    await expect(view.getByRole("alert")).toContainText(
      "編集中の内容は保持しています",
    );
    expect(created).toHaveLength(0);
    await expectInputValues(page, {
      名前: newName,
      ルール: "synthetic",
      "枠1 個体ID（空欄で空枠）": newMemberId,
      "枠2 個体ID（空欄で空枠）": secondMemberId,
    });
    await expectFits(page, view, width);

    await setFailure(false);
    await save.click();
    await expect.poll(() => created.length).toBe(1);
    expect(created[0]).toMatchObject({
      kind: "party",
      name: newName,
      rulesetId: "synthetic",
      slots: [newMemberId, secondMemberId, null, null, null, null],
    });
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expect(
      view.locator("output").filter({ hasText: "端末に保存しました" }),
    ).toBeVisible();

    await list.click();
    const listedName = view.getByText(existingName);
    await expect(listedName).toBeVisible();
    await expect(listedName).toHaveCSS("overflow-wrap", "anywhere");
    await expectFits(page, view, width);
    await view.getByRole("button", { name: "編集", exact: true }).click();
    await expect(rule).toHaveValue("unknownexistingrule");
    await expect(rule.locator("option:checked")).toHaveText(
      "名称不明（選択対象外）",
    );
    await expect(
      view.locator("p").filter({ hasText: "ルール:" }),
    ).toContainText("ルール: 名称不明（選択対象外）");
    await enabledField(page, "名前").fill("   ");
    await save.click();
    await expect(view.getByRole("alert")).toContainText(
      "編集中の内容は保持しています",
    );
    expect(edits).toHaveLength(0);
    await expectInputValues(page, {
      名前: "   ",
      ルール: "unknownexistingrule",
      "枠1 個体ID（空欄で空枠）": existingMemberId,
    });
    await enabledField(page, "名前").fill(keptName);
    await save.click();
    await expect.poll(() => edits.length).toBe(1);
    expect(edits[0]).toMatchObject({
      baseRevision: 0,
      payload: {
        id: partyId,
        name: keptName,
        rulesetId: "unknownexistingrule",
        slots: [existingMemberId, null, null, null, null, null],
      },
    });
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expect(
      view.locator("output").filter({ hasText: "端末に保存しました" }),
    ).toBeVisible();

    await list.click();
    await expect(view.getByText(keptName)).toBeVisible();
    await view.getByRole("button", { name: "編集", exact: true }).click();
    await expectInputValues(page, {
      名前: keptName,
      ルール: "unknownexistingrule",
      "枠1 個体ID（空欄で空枠）": existingMemberId,
    });
    await choose(page, "ルール", "synthetic", "名称不明");
    await expect(rule).toHaveValue("synthetic");
    await expect(rule.locator("option:checked")).toHaveText("名称不明");
    await expect(
      view.locator("p").filter({ hasText: "ルール:" }),
    ).toContainText("ルール: 名称不明 / データ版:");
    const editedNameField = enabledField(view, "名前");
    await editedNameField.fill(editedName);
    await expect(editedNameField).toHaveValue(editedName);
    await expectFieldFits(editedNameField, width);
    await enabledField(page, "枠1 個体ID（空欄で空枠）").fill(editedMemberId);
    await enabledField(page, "枠2 個体ID（空欄で空枠）").fill(secondMemberId);
    await expectFits(page, view, width);

    await setFailure(true);
    await save.click();
    await expect(view.getByRole("alert")).toContainText(
      "編集中の内容は保持しています",
    );
    expect(edits).toHaveLength(1);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`task-71-${label === "広幅" ? "wide" : "narrow"}.png`),
      fullPage: true,
    });
    await expectInputValues(page, {
      名前: editedName,
      ルール: "synthetic",
      "枠1 個体ID（空欄で空枠）": editedMemberId,
      "枠2 個体ID（空欄で空枠）": secondMemberId,
    });
    await expectFits(page, view, width);

    await setFailure(false);
    await save.click();
    await expect.poll(() => edits.length).toBe(2);
    expect(edits[1]).toMatchObject({
      baseRevision: 1,
      payload: {
        id: partyId,
        name: editedName,
        rulesetId: "synthetic",
        slots: [editedMemberId, secondMemberId, null, null, null, null],
      },
    });
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expect(
      view.locator("output").filter({ hasText: "端末に保存しました" }),
    ).toBeVisible();

    await list.click();
    await expect(view.getByText(editedName)).toBeVisible();
    await view.getByRole("button", { name: "編集", exact: true }).click();
    await expectInputValues(page, {
      名前: editedName,
      ルール: "synthetic",
      "枠1 個体ID（空欄で空枠）": editedMemberId,
      "枠2 個体ID（空欄で空枠）": secondMemberId,
    });
  });
}

test("一覧取得後に更新された個体は保存せず、再取得後だけ所属を変更する", async ({
  page,
}) => {
  const resource = {
    kind: "individual",
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    build: {
      ...build,
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "原本",
    boxId: null,
  };
  const updated = {
    ...resource,
    revision: 1,
    boxId: firstBox,
    build: { ...resource.build, revision: 1 },
  };
  const initialItem = {
    resourceId: resource.id,
    revision: 0,
    payload: resource,
  };
  const updatedItem = {
    resourceId: updated.id,
    revision: 1,
    payload: updated,
  };
  const box = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: secondBox,
    name: "移動先B",
  };
  let listReads = 0;
  let sent: unknown;
  const view = await openMoveList(page, {
    owner: "m04-move-revision",
    resource,
    box,
    listItems: () => {
      listReads++;
      return [listReads === 1 ? initialItem : updatedItem];
    },
    detailItem: () => updatedItem,
    onSync: (body) => {
      sent = body;
    },
  });
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await view.getByRole("button", { name: /移動先B/ }).click();
  await expect(view).toContainText(
    "個体が更新されています。一覧を再取得してください。",
  );
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("この端末に保存したデータはありません。");
  expect(sent).toBeUndefined();
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "ボックスを選ぶ" }).click();
  await view.getByRole("button", { name: /移動先B/ }).click();
  await expect(view).toContainText("所属変更を端末に保存しました");
  await expect
    .poll(() => sent)
    .toMatchObject({
      resourceId: resource.id,
      baseRevision: 1,
      payload: { ...updated, boxId: secondBox },
    });
});

test("パーティのカタログ取得失敗では入力を保持し、再試行後に合法性と開始時コピーを確認する", async ({
  page,
}) => {
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      abilityId: "pressure",
      natureId: "hardy",
      moves: ["tackle"],
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    boxId: null,
    memo: "原本",
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    name: "構築",
    id: "10000000-0000-4000-8000-000000000003",
    dataVersion: catalog.dataVersion,
    rulesetId: "unknownexistingrule",
    engineVersion: "m02-v2",
    slots: [individual.id, null, null, null, null, null],
  };
  await mockOwner(page, "m04-review-ui");
  let catalogAvailable = false;
  await page.route("**/api/catalog**", (route) =>
    catalogAvailable
      ? route.fulfill({ json: catalog })
      : route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items: [{ resourceId: party.id, revision: 0, payload: party }],
        nextCursor: null,
      },
    }),
  );
  await page.route(`**/api/resources/${party.id}`, (route) =>
    route.fulfill({
      json: { resourceId: party.id, revision: 0, payload: party },
    }),
  );
  await page.route(`**/api/resources/${individual.id}`, (route) =>
    route.fulfill({
      json: { resourceId: individual.id, revision: 0, payload: individual },
    }),
  );
  const view = await openCollectionManager(page);
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("party");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(view.getByRole("alert")).toContainText("保持しています");
  const unavailableRule = view.getByLabel("ルール", { exact: true });
  await expect(unavailableRule).toHaveValue("名称不明");
  await expect(unavailableRule).not.toBeEditable();
  await expect(view.locator('input[value="unknownexistingrule"]')).toHaveCount(
    0,
  );
  catalogAvailable = true;
  await view
    .getByRole("button", { name: "カタログ取得を再試行", exact: true })
    .click();
  const rule = view.getByRole("combobox", { name: "ルール", exact: true });
  await expect(rule).toHaveValue("unknownexistingrule");
  await expect(rule.locator("option:checked")).toHaveText(
    "名称不明（選択対象外）",
  );
  await expect(view).not.toContainText("unknownexistingrule");
  await rule.selectOption("synthetic");
  await expect(view.getByLabel("ルールを検索", { exact: true })).toBeVisible();
  await view
    .getByLabel("ルールを検索", { exact: true })
    .fill("存在しないルール");
  await expect(
    view.getByRole("combobox", { name: "ルール", exact: true }),
  ).toHaveValue("synthetic");
  await expect(view).toContainText("検索結果はありません");
  const review = view.getByRole("region", { name: "保存前の合法性検査" });
  const verify = review.getByRole("button", {
    name: "合法性を検査して開始時コピーを作る",
  });
  await view
    .getByRole("combobox", { name: "ルール", exact: true })
    .selectOption("");
  await verify.click();
  await expect(review).toContainText("ルール未指定（合法性制約なし）");
  await expect(review.locator("pre")).toHaveCount(0);
  await view.getByLabel("ルールを検索", { exact: true }).fill("");
  await view.getByLabel("ルールを検索", { exact: true }).blur();
  await view
    .getByRole("combobox", { name: "ルール", exact: true })
    .selectOption("synthetic");
  await verify.click();
  await expect(review.locator("pre")).toContainText(catalog.dataVersion);
  await expect(review.locator("pre")).toContainText('"partyId"');
  await expect(review.locator("pre")).toContainText(individual.id);
  await verify.click();
  await expect(review.locator("pre")).toContainText(catalog.dataVersion);
  await view
    .getByLabel("枠2 個体ID（空欄で空枠）", { exact: true })
    .fill(individual.id);
  await expect(review.locator("pre")).toHaveCount(0);
  await verify.click();
  await expect(review).toContainText("非合法");
  await expect(review).toContainText("同じ個体が重複しています");
  await expect(review).not.toContainText("Duplicate individual");
  await expect(review).toContainText(
    "ルール違反だけでは保存・同期を制限しません",
  );
  await expect(review.locator("pre")).toHaveCount(0);
  await view.getByLabel("枠2 個体ID（空欄で空枠）", { exact: true }).fill("");
  let copied: typeof individual | null = null;
  await page.route("**/api/resources", (route) => {
    copied = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: copied?.id, revision: 0 },
    });
  });
  await expect(
    view.getByRole("button", { name: "枠2の個体を複製して差し替える" }),
  ).toBeDisabled();
  await view
    .getByRole("button", { name: "枠1の個体を複製して差し替える" })
    .click();
  await expect(view).toContainText("複製した個体を端末に保存しました");
  const copiedId = await view
    .getByLabel("枠1 個体ID（空欄で空枠）", { exact: true })
    .inputValue();
  expect(copiedId).not.toBe(individual.id);
  await expect
    .poll(() => copied)
    .toMatchObject({
      ...individual,
      id: copiedId,
      build: { ...individual.build, id: copiedId },
    });
  expect(party.slots[0]).toBe(individual.id);
  await view
    .getByLabel("枠1 個体ID（空欄で空枠）", { exact: true })
    .fill(individual.id);
  await page.route(`**/api/resources/${individual.id}`, (route) =>
    route.fulfill({ status: 404, json: { error: "Engine unavailable" } }),
  );
  await verify.click();
  await expect(review.getByRole("alert")).toHaveText(
    "検査できません。版・ルール・参照個体・接続を確認してください。開始時コピーは作成していません。",
  );
  await expect(review).not.toContainText("resource unavailable");
  await expect(review).not.toContainText("Engine unavailable");
  await expect(review).not.toContainText(individual.id);
  await expect(review).not.toContainText(party.id);
  await expect(review.locator("pre")).toHaveCount(0);
  await expectInputValues(page, {
    名前: "構築",
    ルール: "synthetic",
    "枠1 個体ID（空欄で空枠）": individual.id,
  });
  await page.route(`**/api/resources/${individual.id}`, (route) =>
    route.fulfill({
      json: { resourceId: individual.id, revision: 0, payload: individual },
    }),
  );
  await verify.click();
  await expect(review.locator("pre")).toContainText(catalog.dataVersion);
  await expect(review.locator("pre")).toContainText(party.id);
  await expect(review.getByRole("alert")).toHaveCount(0);
  await expect(view).toContainText("合法性は別途検査してください。");
  await view
    .getByRole("combobox", { name: "ルール", exact: true })
    .selectOption("");
  await expect(
    view.getByRole("combobox", { name: "ルール", exact: true }),
  ).toHaveValue("");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  const local = view.locator("details");
  await expect(local).toContainText("ルール: 未選択");
  await local.locator("summary").click();
  await expect(local.getByLabel("ルール", { exact: true })).toHaveValue(
    "未選択",
  );
});

test("保存済みボックスの編集を端末保存し、リース競合の比較・再送・ログアウトを扱う", async ({
  page,
}) => {
  const resource = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: "10000000-0000-4000-8000-000000000001",
    name: "試験ボックス",
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  let leaseAvailable = false;
  let sent: Record<string, unknown> | undefined;
  await mockOwner(page, "m04-collection-ui");
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources?*", (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("kind")).toBe("box");
    return route.fulfill({
      json: url.searchParams.has("cursor")
        ? { items: [], nextCursor: null }
        : { items: [item], nextCursor: "v1.next+/=" },
    });
  });
  await page.route(`**/api/resources/${resource.id}`, (route) =>
    route.fulfill({ json: item }),
  );
  await page.route(`**/api/resources/${resource.id}/lease`, (route) =>
    leaseAvailable
      ? route.fulfill({
          json: { token: "10000000-0000-4000-8000-000000000002" },
        })
      : route.fulfill({ status: 409, json: { error: "lease_conflict" } }),
  );
  await page.route("**/api/sync", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "revision_conflict" } });
  });
  const view = await openCollectionManager(page);
  await expect(view).toBeVisible();
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view).toContainText("試験ボックス");
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "このページにボックスはありません。" }),
  ).toHaveText("このページにボックスはありません。");
  await expect(view.getByRole("button", { name: "次のページ" })).toHaveCount(0);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await view.getByLabel("名前", { exact: true }).fill("編集を保持");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await switchWorkspace(page, "データ管理");
  await expect(page.getByText(/競合 1 件/)).toBeVisible();
  expect(sent).toBeUndefined();
  leaseAvailable = true;
  await page.getByRole("button", { name: "最新版と比較", exact: true }).click();
  await page
    .getByRole("button", {
      name: "修正した内容を比較した版へ再送",
      exact: true,
    })
    .click();
  await expect
    .poll(() => sent)
    .toMatchObject({
      resourceId: resource.id,
      baseRevision: 0,
      payload: { ...resource, name: "編集を保持" },
    });
  await expect(page.getByText(/競合 1 件/)).toBeVisible();
  await switchWorkspace(page, "個体・パーティ管理");
  await page.context().setOffline(true);
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  const local = view.locator("details");
  await expect(local).toContainText("同期状態: 競合");
  await local.locator("summary").click();
  await expect(local.getByLabel("名前", { exact: true })).toHaveValue(
    "編集を保持",
  );
  await expect(local.getByLabel("名前", { exact: true })).toBeDisabled();
  await page.context().setOffline(false);
  await page.route("**/api/auth/sign-out", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(view).toHaveCount(0);
});

test("同期済みボックスをオフライン編集して再読込し、保存したトークンと同じ要求で再送する", async ({
  page,
}) => {
  const owner = "m04-offline-edit-ui";
  let saved: Record<string, unknown> | null = null;
  let acknowledge = false;
  let connected = true;
  const sends: string[] = [];
  const token = "10000000-0000-4000-8000-000000000002";
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: owner } }) : route.abort(),
  );
  await page.route("**/api/resources", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });
  await page.route("**/api/resources/*/lease", (route) =>
    route.fulfill({ json: { token } }),
  );
  await page.route("**/api/sync", (route) => {
    sends.push(route.request().postData() ?? "");
    const request = route.request().postDataJSON();
    expect(request.leaseToken).toBe(token);
    expect(request.schemaVersion).toBe(1);
    expect(request.payload.name).toBe("オフラインで変更");
    return acknowledge
      ? route.fulfill({ json: { resourceId: saved?.id, revision: 1 } })
      : route.abort();
  });
  const view = await openCollectionManager(page);
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: 同期済み");
  await view.locator("details summary").click();
  connected = false;
  await page.context().setOffline(true);
  await view
    .getByRole("button", { name: "端末の保存版を編集（オフライン可）" })
    .click();
  const editedName = view
    .getByRole("textbox", { name: "名前", exact: true })
    .and(view.locator("input:enabled"));
  await editedName.fill("   ");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "ボックス名を入力してください。" }),
  ).toHaveText("ボックス名を入力してください。");
  await expect(editedName).toHaveValue("   ");
  expect(sends).toHaveLength(0);
  expect(
    (await localCollectionStates(page, owner, "box"))[0]?.payload.name,
  ).toBe("新しいボックス");
  await editedName.fill("オフラインで変更");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  expect(
    (await localCollectionStates(page, owner, "box"))[0]?.payload.name,
  ).toBe("オフラインで変更");
  expect(sends).toHaveLength(0);
  connected = true;
  await page.context().setOffline(false);
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  await expect.poll(() => sends.length, { timeout: 15000 }).toBeGreaterThan(0);
  // Restart once the capability has been persisted and the reply was lost.
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  acknowledge = true;
  await switchWorkspace(page, "データ管理");
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  expect(sends.length).toBeGreaterThan(1);
  expect(new Set(sends).size).toBe(1);
});

for (const rule of ["", "synthetic"]) {
  test(`種族変更後も特性を保持し、${rule ? "指定ルールの技・持ち物候補と選択済みの値を保持できる" : "ルール未指定の全技・持ち物候補と選択済みの値を保持できる"}`, async ({
    page,
  }) => saveCatalogSelection(page, rule));
}

async function saveCatalogSelection(page: Page, rule: string) {
  const extended = abilityCatalog(["pressure"]);
  const item = extended.master.items[0];
  const move = extended.master.moves[0];
  if (!item || !move) throw new Error("fixture entries missing");
  extended.master.items.push({
    ...item,
    id: "outsideitem",
    nameJa: "試験外道具",
  });
  extended.master.moves.push({
    ...move,
    id: "outsidemove",
    nameJa: "試験外技",
  });
  extended.master.items.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  extended.master.moves.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  extended.sha256 = createHash("sha256")
    .update(encode(extended.master))
    .digest("hex");

  let saved: { id: string; build: Record<string, unknown> } | undefined;
  let catalogRequests = 0;
  await mockOwner(page, "m04-ability-candidates");
  await page.route("**/api/catalog**", (route) => {
    catalogRequests++;
    return route.fulfill({ json: extended });
  });
  await page.route("**/api/resources", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });

  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await expect(speciesSearch).toBeVisible();
  await expect(dialog).toBeHidden();
  await speciesSearch.fill("試験甲");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();

  const species = dialog.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  const abilityChoice = dialog.getByRole("combobox", {
    name: "特性",
    exact: true,
  });
  const itemChoice = dialog.getByRole("combobox", {
    name: "持ち物",
    exact: true,
  });
  const moveChoice = dialog.getByRole("combobox", {
    name: "技1",
    exact: true,
  });
  const otherMoveChoice = dialog.getByRole("combobox", {
    name: "技2",
    exact: true,
  });
  const memo = dialog.getByRole("textbox", { name: "メモ", exact: true });
  await expect(abilityChoice.locator("option")).toHaveText([
    "未選択",
    "試験特性",
    "試験粗皮",
  ]);
  await expect(itemChoice.locator("option")).toHaveText([
    "未選択",
    "試験道具",
    "試験外道具",
  ]);
  await expect(moveChoice.locator("option")).toHaveText([
    "空枠",
    "試験技二",
    "試験外技",
    "試験技一",
  ]);
  await expect(otherMoveChoice.locator("option")).toHaveText([
    "空枠",
    "試験技二",
    "試験外技",
    "試験技一",
  ]);
  await abilityChoice.selectOption("roughskin");
  await itemChoice.selectOption("outsideitem");
  await moveChoice.selectOption("outsidemove");
  await expect(moveChoice.locator("option:checked")).toHaveText("試験外技");
  await memo.fill("未保存の入力");
  await species.selectOption("beta");
  await expect(abilityChoice).toHaveValue("roughskin");
  await expect(abilityChoice.locator("option")).toHaveText([
    "未選択",
    "試験特性",
    "試験粗皮",
  ]);
  await expect(itemChoice).toHaveValue("outsideitem");
  await expect(moveChoice).toHaveValue("outsidemove");
  await expect(memo).toHaveValue("未保存の入力");

  await expect(
    dialog.getByRole("region", {
      name: "保存前の合法性検査",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", {
      name: "個体の合法性を検査",
      exact: true,
    }),
  ).toHaveCount(0);
  const ruleset = dialog.getByLabel("ルール", { exact: true });
  for (const field of [abilityChoice, itemChoice, moveChoice]) {
    await expect(field).toHaveAccessibleDescription("");
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
  }
  if (rule) {
    await ruleset.selectOption(rule);
    await expect(abilityChoice.locator("option")).toHaveText([
      "未選択",
      "試験粗皮（選択対象外）",
      "試験特性",
    ]);
    await expect(abilityChoice).toHaveValue("roughskin");
    await expect(abilityChoice.locator("option:checked")).toHaveText(
      "試験粗皮（選択対象外）",
    );
    await expect(otherMoveChoice.locator("option")).toHaveText([
      "空枠",
      "試験技二",
      "試験技一",
    ]);
    await expect(itemChoice.locator("option")).toHaveText([
      "未選択",
      "試験外道具（選択対象外）",
      "試験道具",
    ]);
    await expect(moveChoice).toHaveValue("outsidemove");
    await expect(moveChoice.locator("option:checked")).toHaveText(
      "試験外技（選択対象外）",
    );
    await expect(itemChoice.locator("option:checked")).toHaveText(
      "試験外道具（選択対象外）",
    );
    for (const [field, reason] of [
      [abilityChoice, "特性が利用できません"],
      [itemChoice, "持ち物が利用できません"],
      [moveChoice, "技が利用できません"],
    ] as const) {
      await expect(field).toHaveAccessibleDescription(reason);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(dialog.getByText(reason, { exact: true })).toBeVisible();
    }
    await ruleset.selectOption("");
    for (const field of [abilityChoice, itemChoice, moveChoice]) {
      await expect(field).toHaveAccessibleDescription("");
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
    }
    await ruleset.selectOption(rule);
    await expect(abilityChoice).toHaveAccessibleDescription(
      "特性が利用できません",
    );
    await memo.fill("検査後に編集");
    await expect(abilityChoice).toHaveAccessibleDescription(
      "特性が利用できません",
    );
    await memo.fill("未保存の入力");
    await expect(abilityChoice).toHaveAccessibleDescription(
      "特性が利用できません",
    );
  } else {
    await expect(abilityChoice.locator("option")).toHaveText([
      "未選択",
      "試験特性",
      "試験粗皮",
    ]);
    await expect(otherMoveChoice.locator("option")).toHaveText([
      "空枠",
      "試験技二",
      "試験外技",
      "試験技一",
    ]);
    await expect(itemChoice.locator("option")).toHaveText([
      "未選択",
      "試験道具",
      "試験外道具",
    ]);
    await expect(moveChoice.locator("option:checked")).toHaveText("試験外技");
    await expect(itemChoice.locator("option:checked")).toHaveText("試験外道具");
  }
  await expect(abilityChoice).toHaveValue("roughskin");
  await expect(itemChoice).toHaveValue("outsideitem");
  await expect(moveChoice).toHaveValue("outsidemove");
  await expect(memo).toHaveValue("未保存の入力");

  const requestsBeforeSave = catalogRequests;
  await dialog
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  const savedMessage = view
    .locator("output")
    .filter({ hasText: "端末に保存しました" });
  await expect(savedMessage).toBeVisible();
  if (rule) {
    await expect(savedMessage).toContainText("特性が利用できません");
    await expect(savedMessage).toContainText("持ち物が利用できません");
    await expect(savedMessage).toContainText("技が利用できません");
    await expect
      .poll(() => catalogRequests)
      .toBeGreaterThan(requestsBeforeSave);
  } else {
    await expect(savedMessage).not.toContainText("特性が利用できません");
    expect(catalogRequests).toBe(requestsBeforeSave);
  }
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => saved?.build)
    .toMatchObject({
      speciesId: "beta",
      abilityId: "roughskin",
      itemId: "outsideitem",
      moves: ["outsidemove"],
    });
}

test("保存済み個体編集で指定ルールとフォルム変更に応じて特性・持ち物候補を更新し、選択値を保持する", async ({
  page,
}) => {
  const extended = abilityCatalog(["pressure"], true);
  const baseItem = extended.master.items[0];
  const alpha = extended.master.species.find((entry) => entry.id === "alpha") as
    | { requiredItems: string[] }
    | undefined;
  const form = extended.master.species.find(
    (entry) => entry.id === "alphaform",
  ) as { requiredItems: string[] } | undefined;
  const rule = extended.master.rulesets.find(
    (entry) => entry.id === "synthetic",
  );
  if (!baseItem || !alpha || !form || !rule)
    throw new Error("fixture entries missing");
  extended.master.items.push(
    {
      ...baseItem,
      id: "outsideitem",
      nameJa: "試験外道具",
    },
    {
      ...baseItem,
      id: "ruleitem",
      nameJa: "試験規則道具",
    },
  );
  extended.master.items.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  alpha.requiredItems = ["choiceband"];
  form.requiredItems = ["ruleitem", "outsideitem"];
  rule.items = ["choiceband", "ruleitem"];
  rule.species = ["alpha", "alphaform"];
  extended.sha256 = createHash("sha256")
    .update(encode(extended.master))
    .digest("hex");

  const draft = savedIndividualDraft();
  draft.payload.build.speciesId = "alpha";
  draft.payload.build.itemId = "outsideitem";
  const view = await openSavedIndividual(
    page,
    (route) => route.fulfill({ json: extended }),
    draft,
  );
  const ruleset = view.getByLabel("ルール", { exact: true });
  const ability = view.getByRole("combobox", { name: "特性", exact: true });
  const item = view.getByRole("combobox", { name: "持ち物", exact: true });
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験特性",
    "試験粗皮",
  ]);
  await expect(ability).toHaveValue("pressure");
  await expect(item.locator("option")).toHaveText([
    "未選択",
    "試験道具",
    "試験外道具",
    "試験規則道具",
  ]);
  await expect(item.locator("option:checked")).toHaveText("試験外道具");

  await ruleset.selectOption("synthetic");
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験特性",
    "試験粗皮",
  ]);
  await expect(item.locator("option")).toHaveText([
    "未選択",
    "試験外道具（選択対象外）",
    "試験道具（必須）",
  ]);
  await expect(item).toHaveValue("outsideitem");
  await expect(item.locator("option:checked")).toHaveText(
    "試験外道具（選択対象外）",
  );

  await choose(page, "種族・フォルム", "試験甲・形態");
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験特性（選択対象外）",
    "試験粗皮",
  ]);
  await expect(ability).toHaveValue("pressure");
  await expect(ability.locator("option:checked")).toHaveText(
    "試験特性（選択対象外）",
  );
  await expect(item.locator("option")).toHaveText([
    "未選択",
    "試験外道具（必須・選択対象外）",
    "試験規則道具（必須）",
  ]);
  await expect(item).toHaveValue("outsideitem");
  await expect(item.locator("option:checked")).toHaveText(
    "試験外道具（必須・選択対象外）",
  );

  await ruleset.selectOption("");
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験粗皮",
    "試験特性",
  ]);
  await expect(ability).toHaveValue("pressure");
  await expect(ability.locator("option:checked")).toHaveText("試験特性");
  await expect(item.locator("option")).toHaveText([
    "未選択",
    "試験道具",
    "試験外道具",
    "試験規則道具",
  ]);
  await expect(item).toHaveValue("outsideitem");
  await expect(item.locator("option:checked")).toHaveText("試験外道具");
});

test("保存済み個体編集で指定ルールとフォルム変更に応じて技候補を更新し、選択値とメモを保持する", async ({
  page,
}) => {
  const extended = abilityCatalog(["pressure"], true);
  const alpha = extended.master.species.find((entry) => entry.id === "alpha");
  const form = extended.master.species.find(
    (entry) => entry.id === "alphaform",
  );
  const rule = extended.master.rulesets.find(
    (entry) => entry.id === "synthetic",
  );
  if (!alpha || !form || !rule) throw new Error("fixture entries missing");
  alpha.moves = ["tackle"];
  alpha.learnset = ["tackle"];
  form.moves = ["bodyslam"];
  form.learnset = ["bodyslam"];
  rule.species = ["alpha", "alphaform"];
  extended.sha256 = createHash("sha256")
    .update(encode(extended.master))
    .digest("hex");

  const draft = savedIndividualDraft();
  draft.payload.build.speciesId = "alpha";
  draft.payload.build.moves = ["tackle"];
  const view = await openSavedIndividual(
    page,
    (route) => route.fulfill({ json: extended }),
    draft,
  );
  const ruleset = view.getByLabel("ルール", { exact: true });
  const move = view.getByRole("combobox", { name: "技1", exact: true });
  const memo = view.getByRole("textbox", { name: "メモ", exact: true });
  await expect(move.locator("option")).toHaveText([
    "空枠",
    "試験技二",
    "試験技一",
  ]);
  await ruleset.selectOption("synthetic");
  await expect(move.locator("option")).toHaveText(["空枠", "試験技一"]);
  await memo.fill("未保存メモ");
  await choose(page, "種族・フォルム", "試験甲・形態");
  await expect(move.locator("option")).toHaveText([
    "空枠",
    "試験技一（選択対象外）",
    "試験技二",
  ]);
  await expect(move).toHaveValue("tackle");
  await expect(memo).toHaveValue("未保存メモ");
  await ruleset.selectOption("");
  await expect(move.locator("option")).toHaveText([
    "空枠",
    "試験技二",
    "試験技一",
  ]);
  await expect(move.locator("option:checked")).toHaveText("試験技一");
  await expect(memo).toHaveValue("未保存メモ");
});

test("読込中は種族と特性を名称不明で固定し、取得後も未保存のメモを保持する", async ({
  page,
}) => {
  let releaseCatalog = () => {};
  const held = new Promise<void>((resolve) => {
    releaseCatalog = resolve;
  });
  const view = await openSavedIndividual(page, async (route) => {
    await held;
    await route.fulfill({ json: abilityCatalog(["roughskin"]) });
  });
  const species = view.getByLabel("種族・フォルム", { exact: true });
  await expect(species).toHaveValue("名称不明");
  await expect(species).not.toBeEditable();
  await expect(view.getByLabel("特性", { exact: true })).not.toBeEditable();
  await view
    .getByRole("textbox", { name: "メモ", exact: true })
    .fill("未保存の変更");
  await expect(view.getByLabel("特性", { exact: true })).toHaveValue(
    "名称不明",
  );
  releaseCatalog();
  await expect(
    view.getByLabel("種族・フォルムを検索", { exact: true }),
  ).toBeVisible();
  await expect(
    view.getByRole("textbox", { name: "メモ", exact: true }),
  ).toHaveValue("未保存の変更");
  await expect(
    view.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toHaveValue("alpha");
  await expect(
    view.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("pressure");
  await expect(
    view
      .getByRole("combobox", { name: "特性", exact: true })
      .locator("option:checked"),
  ).toHaveText("試験特性");
});

test("個体のルール検査は保留中の変更を最新入力で再検査し、取得に失敗しても下書きを保持する", async ({
  page,
}) => {
  const draft = savedIndividualDraft("roughskin");
  draft.payload.build.speciesId = "beta";
  draft.payload.build.moves = ["tackle"];
  const oldCatalog = abilityCatalog(["pressure"], false, "m04-old");
  const currentCatalog = abilityCatalog(["roughskin"], false, "m04-new");
  let mode: "ready" | "hold" | "fail" | "offline" = "ready";
  let catalogRequests = 0;
  let failedRequests = 0;
  let synced: Record<string, unknown> | undefined;
  let holdStartedResolve = () => {};
  let releaseHold = () => {};
  const holdStarted = new Promise<void>((resolve) => {
    holdStartedResolve = resolve;
  });
  const held = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  await page.route(`**/api/resources/${draft.resourceId}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000093" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    synced = route.request().postDataJSON();
    return route.fulfill({
      json: { resourceId: draft.resourceId, revision: 1 },
    });
  });
  await observeCatalogResponses(page);
  const view = await openSavedIndividual(
    page,
    async (route) => {
      catalogRequests++;
      if (mode === "fail") {
        await route.fulfill({ json: {} });
        failedRequests++;
        return;
      }
      if (mode === "offline") {
        await route.fulfill({ status: 503, json: {} });
        return;
      }
      if (mode === "hold") {
        holdStartedResolve();
        await held;
        await route.fulfill({ json: oldCatalog });
        return;
      }
      await route.fulfill({ json: currentCatalog });
    },
    draft,
  );
  const ability = view.getByRole("combobox", { name: "特性", exact: true });
  const memo = view.getByRole("textbox", { name: "メモ", exact: true });
  const ruleset = view.getByLabel("ルール", { exact: true });
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験粗皮",
    "試験特性",
  ]);
  await expect(
    view.getByRole("region", {
      name: "保存前の合法性検査",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    view.getByRole("button", {
      name: "個体の合法性を検査",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(ability).toHaveAccessibleDescription("");
  mode = "hold";
  await ability.selectOption("pressure");
  await ruleset.selectOption("synthetic");
  await holdStarted;
  await ability.selectOption("roughskin");
  await memo.fill("検査中の編集");
  await expect(ability).toHaveAccessibleDescription("");
  releaseHold();
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  await expect(memo).toHaveValue("検査中の編集");

  await view
    .getByRole("button", { name: "未保存の変更を破棄して閉じる", exact: true })
    .click();
  mode = "ready";
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(ability.locator("option")).toHaveText([
    "未選択",
    "試験粗皮",
    "試験特性",
  ]);
  await expect.poll(() => savedCatalogVersion(page, "latest")).toBe("m04-new");
  await ability.selectOption("pressure");

  const failedBefore = failedRequests;
  const responsesBeforeFailure = await page.evaluate(
    () =>
      (window as Window & { catalogResponses?: number }).catalogResponses ?? 0,
  );
  mode = "fail";
  await ruleset.selectOption("synthetic");
  await expect.poll(() => failedRequests).toBe(failedBefore + 1);
  await expect(ability).toHaveAccessibleDescription("");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { catalogResponses?: number }).catalogResponses ??
          0,
      ),
    )
    .toBeGreaterThan(responsesBeforeFailure);
  await memo.fill("再検査失敗後も保持");
  await expect(ability).toHaveAccessibleDescription("");
  await expect(ability).not.toHaveAttribute("aria-invalid", "true");
  await expect(memo).toHaveValue("再検査失敗後も保持");

  mode = "ready";
  const requestsBeforeRetry = catalogRequests;
  const level = view.getByLabel("レベル", { exact: true });
  await level.fill("49");
  await expect.poll(() => catalogRequests).toBeGreaterThan(requestsBeforeRetry);
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  await level.fill("50");
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  const requestsBeforeMemo = catalogRequests;
  await memo.fill("再検査後も保持");
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  await expect.poll(() => catalogRequests).toBe(requestsBeforeMemo);

  mode = "offline";
  const requestsBeforeSave = catalogRequests;
  await view
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  const savedMessage = view
    .locator("output")
    .filter({ hasText: "端末に保存しました" });
  await expect(savedMessage).toContainText("特性が利用できません");
  await expect(savedMessage).toContainText(
    "端末の保存版を使用して指定ルールを検査しました。",
  );
  await expect.poll(() => catalogRequests).toBeGreaterThan(requestsBeforeSave);
  await expect
    .poll(() => synced)
    .toMatchObject({
      payload: {
        id: draft.resourceId,
        memo: "再検査後も保持",
        build: { abilityId: "pressure" },
      },
    });
});

test("個体の保存時検査が失敗したら保存せず入力を保持し、復旧後に同じ下書きで再試行できる", async ({
  page,
}) => {
  const draft = savedIndividualDraft("roughskin");
  draft.payload.build.speciesId = "beta";
  draft.payload.build.moves = ["tackle"];
  let mode: "ready" | "fail" = "ready";
  let catalogRequests = 0;
  let synced: Record<string, unknown> | undefined;
  await page.route(`**/api/resources/${draft.resourceId}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000094" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    synced = route.request().postDataJSON();
    return route.fulfill({
      json: { resourceId: draft.resourceId, revision: 1 },
    });
  });
  const view = await openSavedIndividual(
    page,
    (route) => {
      catalogRequests++;
      return mode === "fail"
        ? route.fulfill({ json: {} })
        : route.fulfill({ json: abilityCatalog(["pressure"]) });
    },
    draft,
  );
  const ability = view.getByRole("combobox", { name: "特性", exact: true });
  const ruleset = view.getByLabel("ルール", { exact: true });
  const memo = view.getByRole("textbox", { name: "メモ", exact: true });
  const save = view.getByRole("button", {
    name: "端末に保存して同期",
    exact: true,
  });
  await ruleset.selectOption("synthetic");
  await expect(ability).toHaveAccessibleDescription("特性が利用できません");
  await memo.fill("保存時検査失敗後も保持");
  const requestsBeforeSave = catalogRequests;
  mode = "fail";
  await save.click();
  await expect(view.getByRole("alert")).toContainText(
    "編集中の内容は保持しています",
  );
  await expect.poll(() => catalogRequests).toBeGreaterThan(requestsBeforeSave);
  expect(synced).toBeUndefined();
  await expect(ruleset).toHaveValue("synthetic");
  await expect(ability).toHaveValue("roughskin");
  await expect(memo).toHaveValue("保存時検査失敗後も保持");

  mode = "ready";
  await save.click();
  const savedMessage = view
    .locator("output")
    .filter({ hasText: "端末に保存しました" });
  await expect(savedMessage).toContainText("特性が利用できません");
  await expect
    .poll(() => synced)
    .toMatchObject({
      payload: {
        id: draft.resourceId,
        memo: "保存時検査失敗後も保持",
        build: { abilityId: "roughskin" },
      },
    });
});

test("新規個体の保存時検査が失敗しても下書きとルールを保持し、復旧後に再試行できる", async ({
  page,
}) => {
  let mode: "ready" | "fail" = "ready";
  let posts = 0;
  let saved:
    | { id: string; memo: string; build: { abilityId: string } }
    | undefined;
  await mockOwner(page, "m04-create-save-review-failure");
  await page.route("**/api/catalog**", (route) =>
    mode === "fail"
      ? route.fulfill({ json: {} })
      : route.fulfill({ json: abilityCatalog(["pressure"]) }),
  );
  await page.route("**/api/resources", (route) => {
    posts++;
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await speciesSearch.fill("試験乙");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "特性", exact: true })
    .selectOption("roughskin");
  const ruleset = dialog.getByLabel("ルール", { exact: true });
  const memo = dialog.getByRole("textbox", { name: "メモ", exact: true });
  await ruleset.selectOption("synthetic");
  await memo.fill("新規保存時検査失敗後も保持");
  await expect(
    dialog.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveAccessibleDescription("特性が利用できません");
  const save = dialog.getByRole("button", {
    name: "端末に保存して同期",
    exact: true,
  });
  mode = "fail";
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "編集中の内容は保持しています",
  );
  expect(posts).toBe(0);
  await expect(dialog).toBeVisible();
  await expect(ruleset).toHaveValue("synthetic");
  await expect(memo).toHaveValue("新規保存時検査失敗後も保持");

  mode = "ready";
  await save.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => saved)
    .toMatchObject({
      memo: "新規保存時検査失敗後も保持",
      build: { abilityId: "roughskin" },
    });
  await expect(
    view.locator("output").filter({ hasText: "端末に保存しました" }),
  ).toContainText("特性が利用できません");
});

test("未対応の指定ルールは違反と誤表示せず、確認できない旨を日本語の警告で表示して保存する", async ({
  page,
}) => {
  const draft = savedIndividualDraft();
  let saving = false;
  const unsupportedCatalog = abilityCatalog(["pressure"], false, "m04-new");
  const rule = unsupportedCatalog.master.rulesets.find(
    ({ id }) => id === "synthetic",
  );
  if (!rule) throw new Error("fixture ruleset missing");
  // 未検証カタログは受理されないため、保存時に選択済みのルールがなくなる状況を作る。
  rule.id = "replacement";
  unsupportedCatalog.sha256 = createHash("sha256")
    .update(encode(unsupportedCatalog.master))
    .digest("hex");
  let synced: Record<string, unknown> | undefined;
  await page.route(`**/api/resources/${draft.resourceId}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000095" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    synced = route.request().postDataJSON();
    return route.fulfill({
      json: { resourceId: draft.resourceId, revision: 1 },
    });
  });
  const view = await openSavedIndividual(
    page,
    (route) =>
      route.fulfill({ json: saving ? unsupportedCatalog : abilityCatalog() }),
    draft,
  );
  await view.getByLabel("ルール", { exact: true }).selectOption("synthetic");
  saving = true;
  await view
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  const savedMessage = view
    .locator("output")
    .filter({ hasText: "端末に保存しました" });
  await expect(savedMessage).toContainText(
    "指定ルールを確認できませんでした（未対応のルールです）",
  );
  await expect(savedMessage).not.toContainText(
    "Unknown or unsupported ruleset",
  );
  await expect(savedMessage).not.toContainText("指定ルールに違反しています");
  await expect.poll(() => synced).toBeDefined();
});

test("個体の入力時と保存時に保存版カタログを使った場合だけ通知する", async ({
  page,
}) => {
  const draft = savedIndividualDraft();
  let offline = false;
  let catalogRequests = 0;
  let synced: Record<string, unknown> | undefined;
  await page.route(`**/api/resources/${draft.resourceId}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000096" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    synced = route.request().postDataJSON();
    return route.fulfill({
      json: { resourceId: draft.resourceId, revision: 1 },
    });
  });
  const view = await openSavedIndividual(
    page,
    (route) => {
      catalogRequests++;
      return offline
        ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: abilityCatalog() });
    },
    draft,
  );
  await expect(view).toContainText(
    "検索できます。指定ルールは入力時と保存時に自動検査します。",
  );
  offline = true;
  await page.reload();
  await switchWorkspace(page, "個体・パーティ管理");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(view).toContainText(
    "端末の保存版で検索しています。指定ルールは入力時と保存時に自動検査します。",
  );
  const requestsBeforeReview = catalogRequests;
  await view.getByLabel("ルール", { exact: true }).selectOption("synthetic");
  await expect
    .poll(() => catalogRequests)
    .toBeGreaterThan(requestsBeforeReview);
  await expect(view).toContainText(
    "端末の保存版を使用して指定ルールを検査しています。",
  );
  await view
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(
    view.locator("output").filter({ hasText: "端末に保存しました" }),
  ).toContainText("端末の保存版を使用して指定ルールを検査しました。");
  await expect.poll(() => synced).toBeDefined();
});

test("作成競合の修正画面では個体の自動ルール検査を案内しない", async ({
  page,
}) => {
  let posts = 0;
  await mockOwner(page, "m04-create-conflict-guidance");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources", (route) => {
    posts++;
    return posts === 1
      ? route.abort()
      : route.fulfill({ status: 409, json: { error: "already_exists" } });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+(?:\/state)?$/, (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  const view = await openCollectionManager(page);
  const dialog = detailDialog(view);
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  const speciesSearch = view.getByLabel("種族・フォルムを検索", {
    exact: true,
  });
  await speciesSearch.fill("試験甲");
  await speciesSearch.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("メモ", { exact: true }).fill("作成競合の下書き");
  await dialog
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(view).toContainText("端末に保存しました");

  // 再読み込み前に初回送信を確認し、5秒間隔の再送が終わるまで待つ。
  await expect.poll(() => posts).toBe(1);
  await page.reload();
  await switchWorkspace(page, "データ管理");
  await expect(page.getByLabel("保存と同期")).toContainText("競合 1 件", {
    timeout: 15000,
  });
  await page.getByRole("button", { name: "最新版と比較", exact: true }).click();
  const conflict = page.getByRole("group", {
    name: "新規作成の修正",
    exact: true,
  });
  await expect(
    conflict.getByText("検索できます。", { exact: true }),
  ).toBeVisible();
  await expect(conflict).not.toContainText(
    "指定ルールは入力時と保存時に自動検査します。",
  );
});

test("カタログ取得失敗と未知IDでは入力を置換せず、日本語名で復元して内部IDを露出しない", async ({
  page,
}) => {
  let available = false;
  const draft = savedIndividualDraft("futureability");
  draft.payload.build.moves = ["tackle"];
  const view = await openSavedIndividual(
    page,
    (route) =>
      available
        ? route.fulfill({ json: abilityCatalog() })
        : route.fulfill({ status: 503, json: {} }),
    draft,
  );
  const species = view.getByLabel("種族・フォルム", { exact: true });
  const ability = view.getByLabel("特性", { exact: true });
  const item = view.getByLabel("持ち物", { exact: true });
  const move1 = view.getByLabel("技1", { exact: true });
  const move2 = view.getByLabel("技2", { exact: true });
  await expect(view.getByRole("alert")).toContainText("保持しています");
  await expect(view).toContainText(
    "種族・フォルム・特性・持ち物・技はカタログを取得するまで変更できず、保存済みの値と未保存の入力を保持します。新規登録で種族を選ぶにはカタログの取得が必要です。",
  );
  await expect(view.getByText("名称不明", { exact: true })).toHaveCount(1);
  const retry = view.getByRole("button", { name: /カタログ取得を再試行/ });
  await expect(retry).toBeVisible();
  for (const field of [species, ability, item, move1, move2]) {
    await expect(field).not.toBeEditable();
  }
  await expect(species).toHaveValue("名称不明");
  await expect(ability).toHaveValue("名称不明");
  await expect(item).toHaveValue("未選択");
  await expect(move1).toHaveValue("名称不明");
  await expect(move2).toHaveValue("空枠");
  for (const rawId of [draft.resourceId, "alpha", "futureability", "tackle"])
    await expect(view).not.toContainText(rawId);
  const memo = view.getByRole("textbox", { name: "メモ", exact: true });
  await memo.fill("未保存の変更");
  await expect(move1).toHaveValue("名称不明");
  available = true;
  await retry.click();
  await expect(view.getByLabel(/種族・フォルムを検索/)).toBeVisible();
  await expect(memo).toHaveValue("未保存の変更");
  const speciesChoice = view.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  const abilityChoice = view.getByRole("combobox", {
    name: "特性",
    exact: true,
  });
  const itemChoice = view.getByRole("combobox", {
    name: "持ち物",
    exact: true,
  });
  const move1Choice = view.getByRole("combobox", {
    name: "技1",
    exact: true,
  });
  const move2Choice = view.getByRole("combobox", {
    name: "技2",
    exact: true,
  });
  await expect(speciesChoice).toHaveValue("alpha");
  await expect(speciesChoice.locator("option:checked")).toHaveText("試験甲");
  await expect(abilityChoice).toHaveValue("futureability");
  await expect(abilityChoice.locator("option:checked")).toHaveText("名称不明");
  await expect(itemChoice).toHaveValue("");
  await expect(itemChoice.locator("option:checked")).toHaveText("未選択");
  await expect(move1Choice).toHaveValue("tackle");
  await expect(move1Choice.locator("option:checked")).toHaveText("試験技一");
  await expect(move2Choice).toHaveValue("");
  await expect(move2Choice.locator("option:checked")).toHaveText("空枠");
  await expect(
    speciesChoice.locator("option", { hasText: "alpha" }),
  ).toHaveCount(0);
  await expect(
    abilityChoice.locator("option", { hasText: "futureability" }),
  ).toHaveCount(0);
  await expect(
    itemChoice.locator("option", { hasText: "choiceband" }),
  ).toHaveCount(0);
  await expect(
    move1Choice.locator("option", { hasText: "tackle" }),
  ).toHaveCount(0);
});

test("種族を検索・変更してもカタログ外の特性を名称不明のまま保持する", async ({
  page,
}) => {
  const draft = savedIndividualDraft("futureability");
  const view = await openSavedIndividual(
    page,
    (route) => route.fulfill({ json: abilityCatalog() }),
    draft,
  );
  await expect(
    view.locator("span").filter({ hasText: /^試験甲$/ }),
  ).toHaveCount(1);
  await expect(view).not.toContainText(draft.resourceId);
  await expect(view).not.toContainText("alpha");
  await expect(
    view.getByLabel("種族・フォルムを検索", { exact: true }),
  ).toBeVisible();
  await view.getByLabel("種族・フォルムを検索", { exact: true }).fill("試験甲");
  await view.getByLabel("種族・フォルムを検索", { exact: true }).press("Enter");
  await view.getByLabel("種族・フォルムを検索", { exact: true }).fill("");
  await expect(
    view.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("futureability");
  await view
    .getByRole("combobox", { name: "種族・フォルム", exact: true })
    .selectOption("beta");
  await expect(
    view.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("futureability");
  await expect(
    view
      .getByRole("combobox", { name: "特性", exact: true })
      .locator("option:checked"),
  ).toHaveText("名称不明");
});

const longMemo = `長文メモ${"あ".repeat(800)}${"A".repeat(80)}`;

async function openIndividual(
  page: Page,
  state: { saved: Saved | undefined; posts?: Saved[] },
) {
  await mockOwner(page, "m04-task65");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources", (route) => {
    const payload = route.request().postDataJSON() as Saved;
    state.saved = payload;
    state.posts?.push(payload);
    return route.fulfill({
      status: 201,
      json: { resourceId: payload.id, revision: 0 },
    });
  });
  await page.route("**/api/resources/*/lease", (route) =>
    route.fulfill({
      json: { token: "20000000-0000-4000-8000-000000000065" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    const payload = route.request().postDataJSON().payload as Saved;
    state.saved = payload;
    return route.fulfill({ json: { resourceId: payload.id, revision: 1 } });
  });
  await page.goto("/");
  await switchWorkspace(page, "個体・パーティ管理");
  return page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
}

for (const [label, width, height] of [
  ["広幅", 1440, 1000],
  ["狭幅", 390, 844],
] as const) {
  test(`TASK-115 管理画面の日本語候補登録・編集は${label}で横へ溢れず、保存失敗時も入力を保持する`, async ({
    page,
  }) => {
    const state: { saved: Saved | undefined; posts: Saved[] } = {
      saved: undefined,
      posts: [],
    };
    await page.setViewportSize({ width, height });
    const view = await openIndividual(page, state);
    await view.getByRole("button", { name: "新規作成", exact: true }).click();
    const { setFailure, setHold } = await installLocalWriteFailure(page);
    const dialog = detailDialog(view);
    await choose(page, "種族・フォルム", "試験甲");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("特性を検索", { exact: true }).fill("粗皮");
    await dialog
      .getByRole("listbox", { name: "特性の候補", exact: true })
      .getByRole("option", { name: "試験粗皮", exact: true })
      .click();
    const hp = enabledField(page, "HP 配分");
    const memo = enabledField(page, "メモ");
    const save = view.getByRole("button", {
      name: "端末に保存して同期",
      exact: true,
    });
    await hp.fill("4");
    await memo.fill(longMemo);
    await expectFits(page, view, width);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`task-65-${label === "広幅" ? "wide" : "narrow"}.png`),
      fullPage: true,
    });
    await setHold(true);
    await save.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            typeof (window as Window & { task65RejectLocalWrite?: () => void })
              .task65RejectLocalWrite,
        ),
      )
      .toBe("function");
    const cancel = dialog.getByRole("button", { name: "取消", exact: true });
    await expect(save).toBeDisabled();
    await expect(cancel).toBeDisabled();
    await expect(dialog).toHaveAttribute("closedby", "none");
    for (let attempt = 0; attempt < 3; attempt++)
      await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(cancel).toBeDisabled();
    await setHold(false);
    await page.evaluate(() => {
      const control = window as Window & {
        task65RejectLocalWrite?: (() => void) | null;
      };
      const reject = control.task65RejectLocalWrite;
      control.task65RejectLocalWrite = null;
      reject?.();
    });
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("編集中の内容は保持しています");
    await expect(alert).toBeFocused();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("closedby", "closerequest");
    expect(state.saved).toBeUndefined();
    expect(state.posts).toHaveLength(0);
    const failedDraftId = await page.evaluate(() =>
      sessionStorage.getItem("task65-failed-draft-id"),
    );
    expect(failedDraftId).toBeTruthy();
    await expectInputValues(page, {
      "種族・フォルム": "alpha",
      特性: "roughskin",
      "HP 配分": "4",
      メモ: longMemo,
    });
    await expectFits(page, view, width);
    await page.screenshot({
      path: test
        .info()
        .outputPath(
          `task-65-create-error-${label === "広幅" ? "wide" : "narrow"}.png`,
        ),
      fullPage: true,
    });
    await setFailure(false);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(enabledField(page, "種族・フォルムを検索")).toBeFocused();
    await expect.poll(() => state.posts.length).toBe(1);
    expect(state.posts[0]?.id).toBe(failedDraftId);
    expect(state.posts[0]?.build.speciesId).toBe("alpha");
    await expect.poll(() => state.saved?.build.speciesId).toBe("alpha");
    await expect.poll(() => state.saved?.build.abilityId).toBe("roughskin");
    await expect.poll(() => state.saved?.build.statPoints.hp).toBe(4);
    await expect.poll(() => state.saved?.memo).toBe(longMemo);
    const createdId = state.saved?.id;
    await view
      .getByRole("button", {
        name: "未保存の変更を破棄して閉じる",
        exact: true,
      })
      .click();
    await switchWorkspace(page, "データ管理");
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    expect(state.posts).toHaveLength(1);
    await switchWorkspace(page, "個体・パーティ管理");
    await view.getByRole("button", { name: /端末の保存内容/ }).click();
    await view.locator("details summary").click();
    await expect(view.locator("details[open]")).not.toContainText(
      "持ち物と技はIDで手入力できます。",
    );
    await expect(view.locator("details[open]")).toContainText(
      "形式検査は合法性の保証ではありません。",
    );
    await view.getByRole("button", { name: /端末の保存版を編集/ }).click();
    await expect(enabledField(page, "種族・フォルムを検索")).toBeVisible();
    await view.locator("details[open] > summary").click();
    await choose(page, "種族・フォルム", "試験乙");
    await choose(page, "特性", "試験特性");
    await hp.fill("7");
    await memo.fill(`${longMemo}A`);
    state.saved = undefined;
    await setFailure(true);
    await save.click();
    await expect(view.getByRole("alert")).toContainText(
      "編集中の内容は保持しています",
    );
    expect(state.saved).toBeUndefined();
    await expectInputValues(page, {
      "種族・フォルム": "beta",
      特性: "pressure",
      "HP 配分": "7",
      メモ: `${longMemo}A`,
    });
    await expectFits(page, view, width);
    await page.screenshot({
      path: test
        .info()
        .outputPath(
          `task-65-edit-error-${label === "広幅" ? "wide" : "narrow"}.png`,
        ),
      fullPage: true,
    });
    await page.screenshot({
      path: test
        .info()
        .outputPath(
          `task-115-management-${label === "広幅" ? "wide" : "narrow"}.png`,
        ),
      fullPage: true,
    });
    await setFailure(false);
    await save.click();
    await expect.poll(() => state.saved?.id).toBe(createdId);
    await expect.poll(() => state.saved?.build.speciesId).toBe("beta");
    await expect.poll(() => state.saved?.build.abilityId).toBe("pressure");
    await expect.poll(() => state.saved?.build.statPoints.hp).toBe(7);
    await expect.poll(() => state.saved?.memo).toBe(`${longMemo}A`);
  });
}

for (const boxes of [false, true]) {
  test(`${boxes ? "移動先" : "個体一覧"}の先頭再取得に失敗したら旧項目とページ送りを消す`, async ({
    page,
  }) => {
    const item = savedIndividualDraft();
    const box = {
      kind: "box",
      schemaVersion: 1,
      revision: 0,
      id: secondBox,
      name: "移動先B",
    };
    const view = await openMoveList(page, {
      owner: "m04-restart",
      resource: item.payload,
      box,
      listItems: () => [item],
      detailItem: () => item,
      onSync: () => {
        throw new Error("一覧取得中に保存しない");
      },
    });
    const requests: (string | null)[] = [];
    await page.route("**/api/resources?*", (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get("kind") !== (boxes ? "box" : "individual"))
        return route.fallback();
      requests.push(query.get("cursor"));
      if (requests.length > 1)
        return route.fulfill({
          status: query.has("cursor") ? 400 : 503,
          json: {},
        });
      return route.fulfill({
        json: {
          items: boxes
            ? [{ resourceId: box.id, revision: 0, payload: box }]
            : [item],
          nextCursor: boxes ? "v1.rejected" : "legacy",
        },
      });
    });
    await view.getByRole("button", { name: "一覧を取得" }).click();
    const choose = view.getByRole("button", { name: "ボックスを選ぶ" });
    if (boxes) await choose.click();
    const old = boxes ? view.getByRole("button", { name: /移動先B/ }) : choose;
    const next = view.getByRole("button", {
      name: boxes ? "次のボックスを表示" : "次のページ",
    });
    await expect(old).toBeVisible();
    await next.click();
    await expect(view.getByText(/操作できませんでした/)).toBeVisible();
    expect(requests).toEqual(
      boxes ? [null, "v1.rejected", null] : [null, null],
    );
    await expect(old).toHaveCount(0);
    await expect(next).toHaveCount(0);
  });
}

test("ボックスの次ページがカーソル失効後に空なら保存済みボックスがないと表示する", async ({
  page,
}) => {
  const box = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: firstBox,
    name: "試験ボックス",
  };
  const item = { resourceId: box.id, revision: 0, payload: box };
  const requests: (string | null)[] = [];
  await mockOwner(page, "m04-restart-empty-boxes");
  await page.route("**/api/resources?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("kind")).toBe("box");
    requests.push(query.get("cursor"));
    if (query.has("cursor")) return route.fulfill({ status: 400, json: {} });
    return route.fulfill({
      json:
        requests.length === 1
          ? { items: [item], nextCursor: "v1.rejected" }
          : { items: [], nextCursor: null },
    });
  });
  const view = await openCollectionManager(page);
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(
    view
      .locator("output")
      .filter({ hasText: "保存済みのボックスはありません。" }),
  ).toHaveText("保存済みのボックスはありません。");
  await expect(
    view.getByRole("button", { name: "編集", exact: true }),
  ).toHaveCount(0);
  expect(requests).toEqual([null, "v1.rejected", null]);
});

for (const restarted of [false, true]) {
  test(`一覧の${restarted ? "カーソル失効後に再取得したページ" : "先頭ページ"}が空でも次ページのボックスを表示する`, async ({
    page,
  }) => {
    const initialBox = {
      kind: "box",
      schemaVersion: 1,
      revision: 0,
      id: firstBox,
      name: "先頭のボックス",
    };
    const nextBox = {
      kind: "box",
      schemaVersion: 1,
      revision: 0,
      id: secondBox,
      name: "後続のボックス",
    };
    const initialItem = {
      resourceId: initialBox.id,
      revision: 0,
      payload: initialBox,
    };
    const nextItem = {
      resourceId: nextBox.id,
      revision: 0,
      payload: nextBox,
    };
    const requests: (string | null)[] = [];
    let initialRequests = 0;
    await mockOwner(page, `m04-empty-box-page-${restarted}`);
    await page.route("**/api/resources?*", (route) => {
      const query = new URL(route.request().url()).searchParams;
      expect(query.get("kind")).toBe("box");
      const cursor = query.get("cursor");
      requests.push(cursor);
      if (cursor === "v1.expired")
        return route.fulfill({ status: 400, json: {} });
      if (cursor === null) {
        initialRequests++;
        return route.fulfill({
          json:
            restarted && initialRequests === 1
              ? { items: [initialItem], nextCursor: "v1.expired" }
              : { items: [], nextCursor: "v1.empty-page" },
        });
      }
      if (cursor === "v1.empty-page")
        return route.fulfill({
          json: { items: [nextItem], nextCursor: null },
        });
      return route.fulfill({ status: 400, json: {} });
    });
    const view = await openCollectionManager(page);
    await view
      .getByRole("combobox", { name: "種類", exact: true })
      .selectOption("box");
    await view.getByRole("button", { name: "一覧を取得" }).click();
    if (restarted) {
      await expect(
        view.getByText("先頭のボックス", { exact: true }),
      ).toBeVisible();
      await view.getByRole("button", { name: "次のページ" }).click();
    }
    await expect(
      view
        .locator("output")
        .filter({ hasText: "このページにボックスはありません。" }),
    ).toHaveText("このページにボックスはありません。");
    await expect(
      view
        .locator("output")
        .filter({ hasText: "保存済みのボックスはありません。" }),
    ).toHaveCount(0);
    const next = view.getByRole("button", { name: "次のページ" });
    await expect(next).toBeVisible();
    await next.click();
    await expect(
      view.getByText("後続のボックス", { exact: true }),
    ).toBeVisible();
    await expect(next).toHaveCount(0);
    expect(requests).toEqual(
      restarted
        ? [null, "v1.expired", null, "v1.empty-page"]
        : [null, "v1.empty-page"],
    );
  });
}

test("移動先は空ページと後続ページを区別し、先頭の再取得が空なら全体が空と表示する", async ({
  page,
}) => {
  const item = savedIndividualDraft();
  const firstMoveBox = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: firstBox,
    name: "先頭の移動先",
  };
  const nextMoveBox = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: secondBox,
    name: "後続の移動先",
  };
  const boxItem = (payload: typeof firstMoveBox) => ({
    resourceId: payload.id,
    revision: payload.revision,
    payload,
  });
  let phase: "initial-empty" | "subsequent-empty" | "restart-empty" =
    "initial-empty";
  let restartInitialRequests = 0;
  const boxRequests: (string | null)[] = [];
  await mockOwner(page, "m04-move-box-page-boundaries");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: abilityCatalog() }),
  );
  await page.route("**/api/resources?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("kind") === "individual")
      return route.fulfill({
        json: { items: [item], nextCursor: null },
      });
    expect(query.get("kind")).toBe("box");
    const cursor = query.get("cursor");
    boxRequests.push(cursor);
    if (phase === "initial-empty") {
      if (cursor === null)
        return route.fulfill({
          json: { items: [], nextCursor: "v1.empty-page" },
        });
      if (cursor === "v1.empty-page")
        return route.fulfill({
          json: { items: [boxItem(nextMoveBox)], nextCursor: null },
        });
    }
    if (phase === "subsequent-empty") {
      if (cursor === null)
        return route.fulfill({
          json: { items: [boxItem(firstMoveBox)], nextCursor: "v1.deleted" },
        });
      if (cursor === "v1.deleted")
        return route.fulfill({
          json: { items: [], nextCursor: null },
        });
    }
    if (phase === "restart-empty") {
      if (cursor === "v1.expired")
        return route.fulfill({ status: 400, json: {} });
      restartInitialRequests++;
      return route.fulfill({
        json:
          restartInitialRequests === 1
            ? { items: [boxItem(firstMoveBox)], nextCursor: "v1.expired" }
            : { items: [], nextCursor: null },
      });
    }
    return route.fulfill({ status: 400, json: {} });
  });
  const view = await openCollectionManager(page);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  const choose = view.getByRole("button", { name: "ボックスを選ぶ" });
  await choose.click();
  await expect(
    view.getByText("このページに移動できるボックスはありません。", {
      exact: true,
    }),
  ).toBeVisible();
  await view.getByRole("button", { name: "次のボックスを表示" }).click();
  await expect(
    view.getByRole("button", { name: "後続の移動先へ移動", exact: true }),
  ).toBeVisible();

  phase = "subsequent-empty";
  await choose.click();
  await expect(
    view.getByRole("button", { name: "先頭の移動先へ移動", exact: true }),
  ).toBeVisible();
  await view.getByRole("button", { name: "次のボックスを表示" }).click();
  await expect(
    view.getByText("このページに移動できるボックスはありません。", {
      exact: true,
    }),
  ).toBeVisible();

  phase = "restart-empty";
  await choose.click();
  await expect(
    view.getByRole("button", { name: "先頭の移動先へ移動", exact: true }),
  ).toBeVisible();
  await view.getByRole("button", { name: "次のボックスを表示" }).click();
  await expect(
    view.getByText("移動できるボックスがありません。", { exact: true }),
  ).toBeVisible();
  expect(boxRequests).toEqual([
    null,
    "v1.empty-page",
    null,
    "v1.deleted",
    null,
    "v1.expired",
    null,
  ]);
});

test("個体一覧の次ページが空でもページ空メッセージを表示しない", async ({
  page,
}) => {
  const individual = savedIndividualDraft();
  await mockOwner(page, "m04-individual-empty-next-page");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route("**/api/resources?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("kind")).toBe("individual");
    return route.fulfill({
      json: query.has("cursor")
        ? { items: [], nextCursor: null }
        : { items: [individual], nextCursor: "v1.next" },
    });
  });
  const view = await openCollectionManager(page);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(view.getByRole("button", { name: "次のページ" })).toHaveCount(0);
  await expect(
    view
      .locator("output")
      .filter({ hasText: "このページに保存済みデータはありません。" }),
  ).toHaveCount(0);
});

test("パーティ一覧は先頭空・空ページ・後続空・カーソル失効時の再取得空・端末保存空を区別して表示する", async ({
  page,
}) => {
  const party = {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: "10000000-0000-4000-8000-000000000004",
    name: "空ページ確認用パーティ",
    dataVersion: catalog.dataVersion,
    rulesetId: "synthetic",
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  };
  const item = { resourceId: party.id, revision: 0, payload: party };
  let phase: "initial" | "empty-first" | "subsequent" | "restarted" = "initial";
  let restartedInitialRequests = 0;
  const requests: (string | null)[] = [];
  await mockOwner(page, "m04-party-empty-pages");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route("**/api/resources?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("kind")).toBe("party");
    const cursor = query.get("cursor");
    requests.push(cursor);
    if (phase === "initial")
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (phase === "empty-first") {
      if (cursor === null)
        return route.fulfill({
          json: { items: [], nextCursor: "v1.empty-page" },
        });
      if (cursor === "v1.empty-page")
        return route.fulfill({ json: { items: [item], nextCursor: null } });
    }
    if (phase === "subsequent") {
      if (cursor === null)
        return route.fulfill({
          json: { items: [item], nextCursor: "v1.empty" },
        });
      if (cursor === "v1.empty")
        return route.fulfill({ json: { items: [], nextCursor: null } });
    }
    if (phase === "restarted") {
      if (cursor === "v1.expired")
        return route.fulfill({ status: 400, json: {} });
      if (cursor === null) {
        restartedInitialRequests++;
        return route.fulfill({
          json:
            restartedInitialRequests === 1
              ? { items: [item], nextCursor: "v1.expired" }
              : { items: [], nextCursor: null },
        });
      }
    }
    return route.fulfill({ status: 400, json: {} });
  });
  const view = await openCollectionManager(page);
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("party");
  const list = view.getByRole("button", { name: "一覧を取得" });
  const output = view.locator("output");
  const savedEmpty = output.filter({
    hasText: "保存済みのパーティはありません。",
  });
  const pageEmpty = output.filter({
    hasText: "このページにパーティはありません。",
  });

  await list.click();
  await expect(savedEmpty).toHaveText("保存済みのパーティはありません。");
  await expect(pageEmpty).toHaveCount(0);

  phase = "empty-first";
  await list.click();
  await expect(pageEmpty).toHaveText("このページにパーティはありません。");
  await expect(savedEmpty).toHaveCount(0);
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(view.getByText(party.name, { exact: true })).toBeVisible();

  phase = "subsequent";
  await list.click();
  await expect(view.getByText(party.name, { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(pageEmpty).toHaveText("このページにパーティはありません。");
  await expect(savedEmpty).toHaveCount(0);
  await expect(view.getByRole("button", { name: "次のページ" })).toHaveCount(0);

  phase = "restarted";
  await list.click();
  await expect(view.getByText(party.name, { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(savedEmpty).toHaveText("保存済みのパーティはありません。");
  await expect(pageEmpty).toHaveCount(0);

  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(
    output.filter({ hasText: "この端末に保存したパーティはありません。" }),
  ).toHaveText("この端末に保存したパーティはありません。");
  expect(requests).toEqual([
    null,
    null,
    "v1.empty-page",
    null,
    "v1.empty",
    null,
    "v1.expired",
    null,
  ]);
});

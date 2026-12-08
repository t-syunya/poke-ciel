import { expect, test } from "@playwright/test";

for (const kind of ["expired", "incompatible"]) {
  test(`${kind}保留要求の明示破棄は選択変更と実IDBのabort後も原本を保持する`, async ({
    page,
  }) => {
    const owner = `discard-${kind}`;
    const battleId = "44444444-4444-4444-8444-444444444444";
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    let posts = 0;
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: owner } }),
    );
    await page.route("**/api/temporary/**", (route) => {
      if (route.request().method() === "POST") posts++;
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    const entry =
      kind === "expired"
        ? {
            battleId,
            ownerId: owner,
            queuedAt: 0,
            mutation: { operation: "create", payload: { private: true } },
          }
        : { battleId, schemaVersion: 999, private: "incompatible payload" };
    const cache = { battleId, marker: "acknowledged cache must survive" };
    await page.evaluate(
      async ({ owner, entry, cache }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
          opening.onupgradeneeded = () => {
            opening.result.createObjectStore("envelopes", {
              keyPath: "battleId",
            });
            opening.result.createObjectStore("outbox", { keyPath: "battleId" });
          };
          opening.onsuccess = () => resolve(opening.result);
          opening.onerror = () => reject(opening.error);
        });
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(["envelopes", "outbox"], "readwrite");
          tx.objectStore("envelopes").put(cache);
          tx.objectStore("outbox").put(entry);
          tx.oncomplete = () => resolve();
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
        db.close();
      },
      { owner, entry, cache },
    );
    const stored = () =>
      page.evaluate(async (owner) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
          opening.onsuccess = () => resolve(opening.result);
          opening.onerror = () => reject(opening.error);
        });
        try {
          return await new Promise<{ cache: unknown[]; outbox: unknown[] }>(
            (resolve, reject) => {
              const tx = db.transaction(["envelopes", "outbox"], "readonly");
              const cache = tx.objectStore("envelopes").getAll();
              const outbox = tx.objectStore("outbox").getAll();
              tx.oncomplete = () =>
                resolve({ cache: cache.result, outbox: outbox.result });
              tx.onabort = tx.onerror = () => reject(tx.error);
            },
          );
        } finally {
          db.close();
        }
      }, owner);
    await page.getByLabel("破棄する保留要求の対戦ID").fill(battleId);
    const prepare = page.getByRole("button", {
      name: "保留要求の破棄を確認",
      exact: true,
    });
    const discard = page.getByRole("button", {
      name: "確認した保留要求をこの端末から破棄",
      exact: true,
    });
    await prepare.click();
    await expect(discard).toBeVisible();
    await expect(
      page.getByText(/応答不明の要求はサーバーで受理済み/),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "破棄をやめる", exact: true })
      .click();
    expect(await stored()).toEqual({ cache: [cache], outbox: [entry] });
    await prepare.click();
    await expect(discard).toBeVisible();
    await page.getByLabel("破棄する保留要求の対戦ID").fill("別の対戦");
    await expect(discard).toHaveCount(0);
    await page.getByLabel("破棄する保留要求の対戦ID").fill(battleId);
    await prepare.click();
    await expect(discard).toBeVisible();
    await page.evaluate(() => {
      const originalDelete = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        const request = originalDelete.call(this, key);
        if (this.name === "outbox") {
          IDBObjectStore.prototype.delete = originalDelete;
          this.transaction.abort();
        }
        return request;
      };
    });
    await discard.click();
    await expect(page.getByLabel("保留要求の破棄結果")).toContainText(
      "破棄を完了できませんでした",
    );
    expect(await stored()).toEqual({ cache: [cache], outbox: [entry] });
    await prepare.click();
    await expect(discard).toBeVisible();
    await discard.click();
    await expect(page.getByLabel("保留要求の破棄結果")).toContainText(
      "この端末の保留要求を破棄しました",
    );
    expect(await stored()).toEqual({ cache: [cache], outbox: [] });
    await page.reload();
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    expect(await stored()).toEqual({ cache: [cache], outbox: [] });
    expect(posts).toBe(0);
  });
}

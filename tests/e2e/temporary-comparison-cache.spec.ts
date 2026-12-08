import { expect, test } from "@playwright/test";

for (const change of ["tombstone", "unknown", "newer"] as const) {
  test(`競合比較中の別接続の${change}は古いGETによる表示再開を拒否する`, async ({
    page,
  }) => {
    const battleId = "33333333-3333-4333-8333-333333333333";
    const ownerId = `comparison-cache-${change}`;
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    const current = {
      schemaVersion: 1,
      battleId,
      ownerId,
      revision: 0,
      lastAcceptedEditAt: now,
      finishedAt: null,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: battleId,
        moves: ["tackle"],
        abilityId: null,
        itemId: null,
      },
    };
    const replacement =
      change === "unknown"
        ? { battleId, schemaVersion: 99 }
        : {
            ...current,
            revision: 1,
            ...(change === "tombstone"
              ? { deletedAt: now, payload: null }
              : {}),
          };
    const requests: string[] = [];
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: ownerId } }),
    );
    await page.route(`**/api/temporary/${battleId}/sync`, (route) => {
      requests.push(route.request().postData() ?? "");
      return route.fulfill({
        status: 409,
        json: { code: "temporary_conflict" },
      });
    });
    await page.route(`**/api/temporary/${battleId}`, async (route) => {
      // A second real IDB connection changes durable authority while the
      // comparison's successful GET is delayed. Do not bypass the product UI.
      await page.evaluate(
        async ({ ownerId, replacement }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const opening = indexedDB.open(
              `poke-ciel-temporary-v1:${ownerId}`,
              2,
            );
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = () => reject(opening.error);
          });
          try {
            await new Promise<void>((resolve, reject) => {
              const tx = db.transaction("envelopes", "readwrite");
              tx.objectStore("envelopes").put(replacement);
              tx.oncomplete = () => resolve();
              tx.onerror = tx.onabort = () => reject(tx.error);
            });
          } finally {
            db.close();
          }
        },
        { ownerId, replacement },
      );
      await route.fulfill({ json: current });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    await page
      .getByLabel("新規一時情報の個体ID", { exact: true })
      .fill(battleId);
    await page.getByRole("button", { name: "一時情報を新規作成" }).click();
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
    expect(requests).toHaveLength(1);
    await page
      .getByRole("button", { name: "保存済み要求の競合を確認" })
      .click();
    await expect.poll(() => requests.length).toBe(2);
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    await expect(page.getByLabel("一時情報の競合比較")).toHaveCount(0);
    await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
    await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
    const saved = await page.evaluate(async (ownerId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(`poke-ciel-temporary-v1:${ownerId}`, 2);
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
    }, ownerId);
    expect(saved.cache).toEqual([replacement]);
    expect(saved.outbox).toHaveLength(1);
    expect(requests[1]).toBe(requests[0]);
    expect(saved.outbox[0]).toMatchObject({
      mutation: JSON.parse(requests[0] ?? ""),
    });
  });
}

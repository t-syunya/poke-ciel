import { expect, test } from "@playwright/test";

for (const reason of ["expired", "deleted"] as const) {
  test(`${reason}作成競合は終了状態の明示採用で実IDBの保留要求を撤回する`, async ({
    page,
  }) => {
    const ownerId = `retirement-${reason}`;
    const battleId = "55555555-5555-4555-8555-555555555555";
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    let posts = 0;
    let revision = 0;
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: ownerId } }),
    );
    await page.route(`**/api/temporary/${battleId}`, (route) =>
      route.fulfill({ status: 404, json: {} }),
    );
    await page.route(`**/api/temporary/${battleId}/sync`, (route) => {
      posts++;
      return route.fulfill({
        status: 409,
        json: { code: "temporary_conflict" },
      });
    });
    await page.route(`**/api/temporary/${battleId}/retirement`, (route) =>
      route.fulfill({
        json: { schemaVersion: 1, battleId, ownerId, revision, reason },
      }),
    );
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
    await page
      .getByRole("button", { name: "一時情報を新規作成", exact: true })
      .click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "一時情報を確認できませんでした" }),
    ).toContainText("一時情報を確認できませんでした");
    const stored = () =>
      page.evaluate(async (owner) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise<unknown[]>((resolve, reject) => {
            const tx = db.transaction("outbox", "readonly");
            const request = tx.objectStore("outbox").getAll();
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = tx.onerror = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      }, ownerId);
    const original = await stored();
    expect(original).toHaveLength(1);
    await page.getByLabel("破棄する保留要求の対戦ID").fill(battleId);
    await page
      .getByRole("button", { name: "作成競合の期限・墓標を確認" })
      .click();
    await expect(
      page.getByText(
        "確認した終了状態を採用し、この端末の保存済み一時情報も取り除きます。",
      ),
    ).toBeVisible();
    expect(await stored()).toEqual(original);
    revision++;
    await page
      .getByRole("button", { name: "確認した保留要求をこの端末から破棄" })
      .click();
    await expect(page.getByLabel("保留要求の破棄結果")).toContainText(
      "破棄を完了できませんでした",
    );
    expect(await stored()).toEqual(original);
    await page
      .getByRole("button", { name: "作成競合の期限・墓標を確認" })
      .click();
    await page
      .getByRole("button", { name: "確認した保留要求をこの端末から破棄" })
      .click();
    await expect(page.getByLabel("保留要求の破棄結果")).toHaveText(
      "この端末の保留要求を破棄しました。",
    );
    expect(await stored()).toEqual([]);
    expect(posts).toBe(3);
    await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  });
}

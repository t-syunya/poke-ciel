import { expect, test } from "@playwright/test";

for (const status of [409, 410]) {
  test(`${status}で拒否された一時要求は再読込後も自動再送せず明示再試行で同じ要求を送る`, async ({
    page,
  }) => {
    const owner = `replay-policy-${status}`;
    const battleId = "55555555-5555-4555-8555-555555555555";
    const now = Date.now();
    const bodies: string[] = [];
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: owner } }),
    );
    await page.route(`**/api/temporary/${battleId}/sync`, (route) => {
      bodies.push(route.request().postData() ?? "");
      return route.fulfill({ status, json: { code: "temporary_conflict" } });
    });
    await page.route(`**/api/temporary/${battleId}`, (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          battleId,
          ownerId: owner,
          revision: 0,
          lastAcceptedEditAt: now,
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
    await page.clock.runFor(6000);
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    expect(bodies).toHaveLength(1);
    await page.reload();
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
    await page.clock.runFor(15000);
    expect(bodies).toHaveLength(1);
    const policy = await page.evaluate(async (owner) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(
          `poke-ciel-temporary-rejections-v1:${owner}`,
          1,
        );
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      try {
        return await new Promise<unknown[]>((resolve, reject) => {
          const tx = db.transaction("rejections", "readonly");
          const records = tx.objectStore("rejections").getAll();
          tx.oncomplete = () => resolve(records.result);
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, owner);
    expect(policy).toEqual([
      { battleId, status, entryHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    await page
      .getByRole("button", { name: "一時情報を確認", exact: true })
      .click();
    await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
    await page.getByRole("button", { name: "保存済みの要求を再送" }).click();
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    await page.clock.runFor(15000);
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
    expect(bodies).toHaveLength(2);
  });
}

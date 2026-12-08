import { expect, test } from "@playwright/test";

test("認証確認の503では編集を保持し、再確認後に再開して所有者変更で破棄する", async ({
  page,
}) => {
  const id = "33333333-3333-4333-8333-333333333333";
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  let owner = "temporary-auth-owner";
  let unavailable = false;
  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: unavailable ? 503 : 200,
      json: { id: owner },
    }),
  );
  await page.route(`**/api/temporary/${id}`, (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        battleId: id,
        ownerId: owner,
        revision: 0,
        lastAcceptedEditAt: now,
        finishedAt: null,
        deletedAt: null,
        payload: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: id,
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
    .fill(id);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  const moves = page.getByLabel("判明した技ID（空白または改行区切り）");
  await moves.fill("protect");
  unavailable = true;
  await page.clock.runFor(5000);
  await expect(page.getByLabel("対戦の一時情報", { exact: true })).toBeHidden();
  await expect(moves).toHaveValue("protect");
  unavailable = false;
  await page.clock.runFor(5000);
  await expect(moves).toBeVisible();
  await expect(moves).toBeDisabled();
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(moves).toBeEnabled();
  await expect(moves).toHaveValue("protect");
  owner = "other-owner";
  await page.clock.runFor(5000);
  await expect(moves).toHaveCount(0);
});
